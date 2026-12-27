// Frequência diária: uma por turma e dia, compartilhada pela coordenação,
// com faltas por aula, proteção de duplicata e conflito por revisão.
import { listarJustificativasAntecipadas } from "@/application/justificativas-antecipadas";
import { mesmasJustificativasAntecipadas } from "@/domain/justificativas-antecipadas";
import { avaliarComposicaoHistorica } from "@/domain/listas-historicas";
import { z } from "zod";
import { Prisma } from "../../generated/prisma/client";
import { registrarIntencaoEscolar } from "@/application/outbox-escolar";
import { banco } from "@/infra/banco";
import { ambiente } from "@/infra/ambiente";
import { comTransacao, type Transacao } from "@/infra/transacoes";
import { ErroHttp, ehConflitoDeSerializacao, ehDuplicidade } from "@/infra/erros";
import {
  diaDaSemanaIso,
  diaLocal,
  ehDiaValido,
  ehDomingo,
  ehMesValido,
  horariosDaChamada,
  type FaltaAluno,
  type Frequencia,
  type ResumoAcumulado,
  type ResultadoSalvamento,
} from "@/domain/frequencia";
import type { Identidade } from "@/domain/usuarios";
import { exigirDiaLetivo, exigirPeriodoLetivo } from "@/application/calendario-letivo";
import { paraHorario, vigenciaNaData } from "@/application/horario-do-banco";

const faltaEntrada = z.object({
  alunoId: z.string().uuid("Aluno inválido."),
  // Sem a lista de aulas, a falta cobre todas as aulas do dia.
  horarios: z
    .array(z.string().uuid("Aula inválida."))
    .max(20, "Lista de aulas grande demais.")
    .optional(),
  justificativa: z.string().trim().max(10, "Justificativa inválida.").nullish(),
  observacao: z
    .string()
    .trim()
    .max(200, "A observação deve ter no máximo 200 caracteres.")
    .nullish(),
});

export const esquemaSalvarFrequencia = z
  .object({
    dia: z.string().refine(ehDiaValido, "Data inválida."),
    turmaId: z.string().uuid("Turma inválida."),
    // Lista simples de alunos significa falta em todas as aulas do dia.
    faltas: z.union([
      z.array(z.string().uuid()).max(500, "Lista de faltas grande demais."),
      z.array(faltaEntrada).max(500, "Lista de faltas grande demais."),
    ]),
    revisao: z.number().int().min(0, "Revisão inválida.").max(999999),
    sabadoLetivo: z.boolean().optional(),
    // Precondição dos clientes com revisão, não uma fonte de matrícula.
    listaRevisada: z.array(z.uuid("Aluno inválido na lista revisada.")).optional(),
    justificativasAntecipadas: z
      .array(z.object({ id: z.uuid(), revisao: z.number().int().min(1) }).strict())
      .max(500)
      .optional(),
    // A chamada retroativa sem composição comprovada exige confirmação
    // explícita. O motivo fica no registro de auditoria da mesma transação.
    confirmarHistorico: z.boolean().optional(),
    motivo: z
      .string()
      .trim()
      .refine((motivo) => motivo.length === 0 || motivo.length >= 3, {
        message: "O motivo deve ter pelo menos 3 caracteres.",
      })
      .max(200, "O motivo deve ter no máximo 200 caracteres.")
      .optional(),
  })
  .superRefine((dados, contexto) => {
    if (!dados.confirmarHistorico && dados.motivo !== undefined) {
      contexto.addIssue({
        code: "custom",
        path: ["motivo"],
        message: "O motivo só vale com a confirmação histórica.",
      });
    }
  });

interface LinhaFrequencia {
  dia: Date;
  turmaId: string;
  revisao: number;
  atualizadoEm: Date;
  criadoPor: { nome: string } | null;
  atualizadoPor: { nome: string } | null;
  faltas: {
    alunoId: string;
    horarioId: string;
    justificativa: string | null;
    observacao: string | null;
  }[];
  alunos: {
    alunoId: string;
    registradoSeduc: boolean;
    registradoSeducEm: Date | null;
    registradoSeducPorNome: string | null;
    revisaoSeduc: number;
  }[];
  aulas: { horarioId: string }[];
}

/** Linha crua de falta vinda do banco, antes do agrupamento por aluno. */
export interface FaltaCrua {
  alunoId: string;
  horarioId: string;
  justificativa: string | null;
  observacao: string | null;
}

/**
 * Agrupa as faltas por aluno. A justificativa só vale quando todas as faltas
 * do aluno no dia têm o mesmo código; qualquer falta sem justificativa deixa
 * o aluno como falta simples.
 */
export function agruparFaltas(faltas: readonly FaltaCrua[]): FaltaAluno[] {
  interface Grupo {
    horarios: string[];
    justificativas: Set<string>;
    semJustificativa: boolean;
    observacao: string | null;
  }
  const porAluno = new Map<string, Grupo>();
  for (const falta of faltas) {
    const grupo = porAluno.get(falta.alunoId) ?? {
      horarios: [],
      justificativas: new Set<string>(),
      semJustificativa: false,
      observacao: null,
    };
    grupo.horarios.push(falta.horarioId);
    if (falta.justificativa) {
      grupo.justificativas.add(falta.justificativa);
      grupo.observacao ??= falta.observacao ?? null;
    } else {
      grupo.semJustificativa = true;
    }
    porAluno.set(falta.alunoId, grupo);
  }
  return [...porAluno.entries()].map(([alunoId, grupo]) => {
    const unica = !grupo.semJustificativa && grupo.justificativas.size === 1;
    const justificativa = unica ? ([...grupo.justificativas][0] ?? null) : null;
    if (!justificativa) return { alunoId, horarios: grupo.horarios };
    return {
      alunoId,
      horarios: grupo.horarios,
      justificativa,
      observacao: grupo.observacao,
    };
  });
}

function paraFrequencia(linha: LinhaFrequencia): Frequencia {
  return {
    dia: linha.dia.toISOString().slice(0, 10),
    turmaId: linha.turmaId,
    revisao: linha.revisao,
    atualizadoEm: linha.atualizadoEm.toISOString(),
    atualizadoPorNome: linha.atualizadoPor?.nome ?? linha.criadoPor?.nome ?? null,
    alunos: linha.alunos.map((item) => item.alunoId),
    aulas: linha.aulas.map((item) => item.horarioId),
    confirmacoesSeduc: linha.alunos.map((item) => ({
      alunoId: item.alunoId,
      registradoSeduc: item.registradoSeduc,
      registradoSeducEm: item.registradoSeducEm?.toISOString() ?? null,
      registradoSeducPorNome: item.registradoSeducPorNome,
      revisaoSeduc: item.revisaoSeduc,
    })),
    faltas: agruparFaltas(linha.faltas),
  };
}

const COMPLEMENTO = {
  include: {
    faltas: {
      select: { alunoId: true, horarioId: true, justificativa: true, observacao: true },
    },
    alunos: {
      select: {
        alunoId: true,
        registradoSeduc: true,
        registradoSeducEm: true,
        registradoSeducPorNome: true,
        revisaoSeduc: true,
      },
    },
    aulas: { select: { horarioId: true } },
    criadoPor: { select: { nome: true } },
    atualizadoPor: { select: { nome: true } },
  },
} as const;

/** Frequência de um dia e turma, ou null quando inexistente. */
export async function carregarFrequencia(turmaId: string, dia: string): Promise<Frequencia | null> {
  const linha = await banco().frequencia.findUnique({
    where: { turmaId_dia: { turmaId, dia: new Date(`${dia}T12:00:00Z`) } },
    ...COMPLEMENTO,
  });
  return linha ? paraFrequencia(linha) : null;
}

async function composicaoHistoricaIncerta(
  tx: Parameters<Transacao<unknown>>[0],
  turma: { id: string; criadoEm: Date },
  dia: string,
): Promise<boolean> {
  const turmaId = turma.id;
  const candidatos = await tx.aluno.findMany({
    where: { OR: [{ turmaId }, { turmaOriginalId: turmaId }] },
    select: {
      id: true,
      turmaId: true,
      turmaOriginalId: true,
      ativo: true,
      criadoEm: true,
      desistenteEm: true,
    },
  });
  return !avaliarComposicaoHistorica(
    { id: turma.id, criadoEm: diaLocal(turma.criadoEm, ambiente.fuso) },
    candidatos.map((aluno) => ({
      ...aluno,
      criadoEm: diaLocal(aluno.criadoEm, ambiente.fuso),
      desistenteEm: aluno.desistenteEm?.toISOString().slice(0, 10) ?? null,
    })),
    dia,
  ).compativel;
}

/** Consulta só a necessidade de confirmação; o POST repete a decisão. */
export async function requerConfirmacaoHistorica(turmaId: string, dia: string): Promise<boolean> {
  return comTransacao(async (tx) => {
    const turma = await tx.turma.findUnique({
      where: { id: turmaId },
      select: { id: true, criadoEm: true },
    });
    if (!turma) throw new ErroHttp("Turma não encontrada.", 404);
    if (dia >= diaLocal(new Date(), ambiente.fuso)) return false;
    const existente = await tx.frequencia.findUnique({
      where: { turmaId_dia: { turmaId, dia: new Date(`${dia}T12:00:00Z`) } },
      select: { id: true },
    });
    return !existente && (await composicaoHistoricaIncerta(tx, turma, dia));
  });
}

/** Todas as frequências de um mês, com filtros opcionais de turma e autoria. */
export async function listarFrequenciasDoMes(
  mes: string,
  filtros: { turmaId?: string; registradoPor?: string } = {},
): Promise<Frequencia[]> {
  const [anoTexto = "0", numeroTexto = "0"] = mes.split("-");
  const inicio = new Date(Date.UTC(Number(anoTexto), Number(numeroTexto) - 1, 1));
  const fim = new Date(Date.UTC(Number(anoTexto), Number(numeroTexto), 1));
  const linhas = await banco().frequencia.findMany({
    where: {
      dia: { gte: inicio, lt: fim },
      ...(filtros.turmaId ? { turmaId: filtros.turmaId } : {}),
      ...(filtros.registradoPor
        ? {
            OR: [
              { criadoPorId: filtros.registradoPor },
              { atualizadoPorId: filtros.registradoPor },
            ],
          }
        : {}),
    },
    orderBy: [{ dia: "asc" }, { turma: { nome: "asc" } }],
    ...COMPLEMENTO,
  });
  return linhas.map(paraFrequencia);
}

/** Todas as frequências de um período inclusivo, com filtro opcional de turma. */
export async function listarFrequenciasDoPeriodo(
  de: string,
  ate: string,
  filtros: { turmaId?: string } = {},
): Promise<Frequencia[]> {
  const linhas = await banco().frequencia.findMany({
    where: {
      dia: { gte: new Date(`${de}T12:00:00Z`), lte: new Date(`${ate}T12:00:00Z`) },
      ...(filtros.turmaId ? { turmaId: filtros.turmaId } : {}),
    },
    orderBy: [{ dia: "asc" }, { turma: { nome: "asc" } }],
    ...COMPLEMENTO,
  });
  return linhas.map(paraFrequencia);
}

/**
 * Acumulado por aluno até o dia informado, com início opcional do período:
 * dias distintos com falta simples, com falta justificada e com registro.
 * Um dia parcial no modo por aula conta como falta simples.
 */
type ClienteResumo = Prisma.TransactionClient | ReturnType<typeof banco>;

/**
 * Acumulado por aluno até o dia informado, com início opcional do período:
 * dias distintos com falta simples, com falta justificada e com registro.
 * Um dia parcial no modo por aula conta como falta simples.
 */
async function resumoAcumuladoCom(
  cliente: ClienteResumo,
  ate: string,
  de?: string,
  alunoIds?: readonly string[],
): Promise<ResumoAcumulado> {
  if (alunoIds && alunoIds.length === 0) {
    return { primeiroDia: null, diasLetivos: 0, porAluno: [] };
  }
  const where: Prisma.FrequenciaWhereInput = {
    dia: {
      lte: new Date(`${ate}T12:00:00Z`),
      ...(de ? { gte: new Date(`${de}T12:00:00Z`) } : {}),
    },
    ...(alunoIds ? { faltas: { some: { alunoId: { in: [...alunoIds] } } } } : {}),
  };
  const linhas = await cliente.frequencia.findMany({
    where,
    select: {
      dia: true,
      faltas: {
        ...(alunoIds ? { where: { alunoId: { in: [...alunoIds] } } } : {}),
        select: { alunoId: true, justificativa: true },
      },
    },
    orderBy: { dia: "asc" },
  });
  const porAluno = new Map<string, { dias: Set<string>; faltas: number; justificadas: number }>();
  const diasLetivos = new Set<string>();
  for (const linha of linhas) {
    const dia = linha.dia.toISOString().slice(0, 10);
    diasLetivos.add(dia);
    const porDia = new Map<string, { total: number; justificadas: number }>();
    for (const falta of linha.faltas) {
      const registro = porDia.get(falta.alunoId) ?? { total: 0, justificadas: 0 };
      registro.total += 1;
      if (falta.justificativa) registro.justificadas += 1;
      porDia.set(falta.alunoId, registro);
    }
    for (const [alunoId, registro] of porDia) {
      const acumulado = porAluno.get(alunoId) ?? {
        dias: new Set<string>(),
        faltas: 0,
        justificadas: 0,
      };
      acumulado.dias.add(dia);
      if (registro.justificadas === registro.total) acumulado.justificadas += 1;
      else acumulado.faltas += 1;
      porAluno.set(alunoId, acumulado);
    }
  }
  const dias = [...diasLetivos].sort();
  return {
    primeiroDia: dias[0] ?? null,
    diasLetivos: dias.length,
    porAluno: [...porAluno.entries()].map(([alunoId, valor]) => ({
      alunoId,
      faltas: valor.faltas,
      faltasJustificadas: valor.justificadas,
      diasComRegistro: valor.dias.size,
    })),
  };
}

/** Acumulado de toda a escola, ou de um período, para a tela. */
export async function resumoAcumulado(ate: string, de?: string): Promise<ResumoAcumulado> {
  return resumoAcumuladoCom(banco(), ate, de);
}

/** Acumulado histórico restrito aos alunos de um retrato, dentro da transação. */
export async function resumoAcumuladoDosAlunos(
  tx: Prisma.TransactionClient,
  alunoIds: readonly string[],
  ate: string,
): Promise<ResumoAcumulado> {
  return resumoAcumuladoCom(tx, ate, undefined, alunoIds);
}

// A leitura da grade e o registro da chamada participam da mesma transação
// para que uma publicação concorrente não troque as aulas entre essas etapas.
async function prepararChamada(
  tx: Prisma.TransactionClient,
  entrada: z.infer<typeof esquemaSalvarFrequencia>,
) {
  const { dia, turmaId } = entrada;
  const turma = await tx.turma.findUnique({
    where: { id: turmaId },
    include: {
      horarios: { where: vigenciaNaData(new Date(`${dia}T12:00:00Z`)), orderBy: { ordem: "asc" } },
    },
  });
  if (!turma) throw new ErroHttp("Turma não encontrada.", 404);

  const aulasDoDia = horariosDaChamada(turma.horarios.map(paraHorario), dia, entrada.sabadoLetivo);
  if (aulasDoDia.length === 0) {
    throw new ErroHttp(
      "Não há aulas programadas para este dia nesta turma. Ajuste a grade na Gestão.",
      400,
    );
  }
  const idsDeAulaAtiva = aulasDoDia.map((aula) => aula.id);

  const faltasBrutas = entrada.faltas;
  interface Ausencia {
    horarios: Set<string>;
    justificativa: string | null;
    observacao: string | null;
  }
  const porAluno = new Map<string, Ausencia>();
  if (typeof faltasBrutas[0] === "string") {
    for (const alunoId of faltasBrutas as string[]) {
      porAluno.set(alunoId, {
        horarios: new Set(idsDeAulaAtiva),
        justificativa: null,
        observacao: null,
      });
    }
  } else {
    for (const falta of faltasBrutas as {
      alunoId: string;
      horarios?: string[];
      justificativa?: string | null;
      observacao?: string | null;
    }[]) {
      const ausencia = porAluno.get(falta.alunoId) ?? {
        horarios: new Set<string>(),
        justificativa: null,
        observacao: null,
      };
      if (falta.horarios && falta.horarios.length > 0) {
        for (const horarioId of falta.horarios) ausencia.horarios.add(horarioId);
      } else {
        for (const horarioId of idsDeAulaAtiva) ausencia.horarios.add(horarioId);
      }
      ausencia.justificativa = falta.justificativa ?? null;
      ausencia.observacao = falta.justificativa ? (falta.observacao ?? null) : null;
      porAluno.set(falta.alunoId, ausencia);
    }
  }
  // Aluno sem nenhuma aula marcada não gera falta.
  const ausencias = [...porAluno.entries()]
    .filter(([, ausencia]) => ausencia.horarios.size > 0)
    .map(([alunoId, ausencia]) => ({
      alunoId,
      horarios: [...ausencia.horarios],
      justificativa: ausencia.justificativa,
      observacao: ausencia.observacao,
    }));

  // O catálogo de justificativas vem do banco e pode ser editado na Gestão.
  const codigosDeJustificativa = [
    ...new Set(
      ausencias
        .map((ausencia) => ausencia.justificativa)
        .filter((codigo): codigo is string => Boolean(codigo)),
    ),
  ];
  if (codigosDeJustificativa.length > 0) {
    const existentes = await tx.justificativa.findMany({
      where: { codigo: { in: codigosDeJustificativa } },
      select: { codigo: true },
    });
    const conhecidos = new Set(existentes.map((item) => item.codigo));
    const desconhecido = codigosDeJustificativa.find((codigo) => !conhecidos.has(codigo));
    if (desconhecido) {
      throw new ErroHttp(
        `A justificativa ${desconhecido} não está no catálogo. Atualize a página e confira.`,
        400,
      );
    }
  }

  return { turma, idsDeAulaAtiva, ausencias };
}

/**
 * Salva a frequência de um dia e turma, compartilhada pela coordenação.
 * revisao 0 cria a primeira versão; duplicata devolve conflito.
 * revisao N atualiza apenas se a versão vigente for N: edições de outra
 * pessoa no intervalo são recusadas sem sobrescrita.
 * As aulas precisam pertencer à turma e acontecer no dia informado, e a
 * lista de alunos é revalidada dentro da própria transação.
 */
export async function salvarFrequencia(
  identidade: Identidade,
  entrada: unknown,
): Promise<ResultadoSalvamento> {
  const dados = esquemaSalvarFrequencia.safeParse(entrada);
  if (!dados.success) {
    throw new ErroHttp(dados.error.issues[0]?.message ?? "Dados inválidos.", 400);
  }
  const { dia, turmaId, revisao } = dados.data;
  const confirmarHistorico = dados.data.confirmarHistorico === true;

  if (ehDomingo(dia)) {
    throw new ErroHttp("Domingo não tem aula nem chamada.", 400);
  }
  if (dados.data.sabadoLetivo && diaDaSemanaIso(dia) !== 6) {
    throw new ErroHttp("A liberação de sábado letivo só é válida aos sábados.", 400);
  }

  // O dia corrente vem do fuso da escola, nunca do relógio do cliente.
  const hoje = diaLocal(new Date(), ambiente.fuso);
  if (dia > hoje) {
    throw new ErroHttp("Não é possível registrar frequência em dia futuro.", 400);
  }

  const diaUtc = new Date(`${dia}T12:00:00Z`);
  const filtroFrequencia = { turmaId, dia: diaUtc } as const;

  try {
    return await comTransacao(async (tx) => {
      const { turma, idsDeAulaAtiva, ausencias } = await prepararChamada(tx, dados.data);
      await exigirDiaLetivo(dia, tx);
      const existente = await tx.frequencia.findUnique({
        where: { turmaId_dia: filtroFrequencia },
        ...COMPLEMENTO,
      });
      if (!existente) await exigirPeriodoLetivo(dia, tx);
      const alunosDaTurma = await tx.aluno.findMany({
        where: { turmaId, ativo: true },
        select: { id: true },
      });

      // A chamada existente manda: sua lista gravada é o retrato da data.
      // Sem retrato, só uma composição atual compatível dispensa confirmação.
      if (!existente && dia < hoje) {
        if (revisao === 0 && dados.data.listaRevisada) {
          const revisada = new Set(dados.data.listaRevisada);
          if (
            revisada.size !== dados.data.listaRevisada.length ||
            revisada.size !== alunosDaTurma.length ||
            alunosDaTurma.some(({ id }) => !revisada.has(id))
          ) {
            throw new ErroHttp(
              "A lista desta chamada histórica mudou. Atualize a página e confira as marcações antes de salvar de novo.",
              409,
              "LISTA_HISTORICA_ALTERADA",
            );
          }
        }
        if ((await composicaoHistoricaIncerta(tx, turma, dia)) && !confirmarHistorico) {
          throw new ErroHttp(
            "Não foi possível comprovar a composição desta turma na data. Confirme o lançamento histórico.",
            409,
            "CONFIRMACAO_HISTORICA_NECESSARIA",
          );
        }
      }

      // Aulas ativas do dia mais as que já tinham falta registrada: uma aula
      // desativada depois do registro continua aceita na edição.
      const idsPermitidos = new Set([
        ...idsDeAulaAtiva,
        ...(existente?.faltas.map((falta) => falta.horarioId) ?? []),
      ]);
      const aulaInvalida = ausencias.some((ausencia) =>
        ausencia.horarios.some((horarioId) => !idsPermitidos.has(horarioId)),
      );
      if (aulaInvalida) {
        throw new ErroHttp(
          "Há aulas que não pertencem a esta turma ou não acontecem neste dia. Recarregue e confira.",
          400,
        );
      }

      // A lista de alunos não pode ter mudado entre a leitura da tela e o
      // salvamento, mas quem já tinha falta registrada continua aceito mesmo
      // que tenha sido desativado depois.
      const comFaltaRegistrada = new Set(existente?.faltas.map((falta) => falta.alunoId) ?? []);
      const situacoes = await tx.aluno.findMany({
        where: {
          id: {
            in: [
              ...new Set([
                ...ausencias.map((ausencia) => ausencia.alunoId),
                ...(existente?.faltas.map((falta) => falta.alunoId) ?? []),
              ]),
            ],
          },
        },
        select: { id: true, desistenteEm: true },
      });
      const desistentes = new Set(
        situacoes
          .filter((aluno) => aluno.desistenteEm && aluno.desistenteEm <= diaUtc)
          .map((aluno) => aluno.id),
      );
      if (
        ausencias.some(
          (ausencia) =>
            desistentes.has(ausencia.alunoId) && !comFaltaRegistrada.has(ausencia.alunoId),
        )
      ) {
        throw new ErroHttp("Aluno desistente não pode receber nova falta neste dia.", 400);
      }
      const ausenciasEditaveis = ausencias.filter((ausencia) => !desistentes.has(ausencia.alunoId));
      const faltasPreservadas =
        existente?.faltas.filter((falta) => desistentes.has(falta.alunoId)) ?? [];
      const faltasParaGravar = [
        ...faltasPreservadas.map((falta) => ({
          alunoId: falta.alunoId,
          horarioId: falta.horarioId,
          justificativa: falta.justificativa,
          observacao: falta.observacao,
        })),
        ...ausenciasEditaveis.flatMap((ausencia) =>
          ausencia.horarios.map((horarioId) => ({
            alunoId: ausencia.alunoId,
            horarioId,
            justificativa: ausencia.justificativa,
            observacao: ausencia.observacao,
          })),
        ),
      ];
      const listaGravada = existente?.alunos.map((item) => item.alunoId) ?? [];
      const idsValidos = new Set([
        ...alunosDaTurma.map((aluno) => aluno.id),
        ...comFaltaRegistrada,
        ...listaGravada,
      ]);
      const invalidos = ausencias
        .map((ausencia) => ausencia.alunoId)
        .filter((alunoId) => !idsValidos.has(alunoId));
      if (invalidos.length > 0) {
        throw new ErroHttp(
          "A lista de alunos mudou enquanto você marcava. Recarregue a frequência e confira.",
          400,
        );
      }

      // Lista da chamada: na primeira vez, os ativos da turma atual. Depois,
      // a lista gravada continua; só o dia corrente recebe quem entrou na
      // turma, para um aluno movido não aparecer em chamadas antigas.
      // Sem registro existente, a validação de faltas já limita os ausentes aos ativos.
      const ausentes = ausencias.map((ausencia) => ausencia.alunoId);
      const lista = new Set(
        existente
          ? [
              ...listaGravada,
              ...ausentes,
              ...(dia === hoje ? alunosDaTurma.map((aluno) => aluno.id) : []),
            ]
          : [...alunosDaTurma.map((aluno) => aluno.id), ...ausentes],
      );

      if (revisao === 0) {
        if (existente) {
          return { situacao: "conflito" as const, frequencia: paraFrequencia(existente) };
        }
        const agendadas = (await listarJustificativasAntecipadas(dia, turmaId, tx)).filter((j) =>
          lista.has(j.alunoId),
        );
        if (
          dados.data.justificativasAntecipadas &&
          !mesmasJustificativasAntecipadas(dados.data.justificativasAntecipadas, agendadas)
        )
          throw new ErroHttp(
            "As justificativas antecipadas mudaram. Recarregue a chamada e confira as marcações antes de salvar.",
            409,
            "JUSTIFICATIVAS_ALTERADAS",
          );
        // Clientes que leram as propostas podem corrigi-las explicitamente; clientes antigos recebem a base automática.
        if (!dados.data.justificativasAntecipadas && agendadas.length) {
          const alunosAgendados = new Set(agendadas.map((j) => j.alunoId));
          const preservadas = faltasParaGravar.filter((f) => !alunosAgendados.has(f.alunoId));
          faltasParaGravar.splice(
            0,
            faltasParaGravar.length,
            ...preservadas,
            ...agendadas.flatMap((j) =>
              idsDeAulaAtiva.map((horarioId) => ({
                alunoId: j.alunoId,
                horarioId,
                justificativa: j.justificativa,
                observacao: j.observacao,
              })),
            ),
          );
        }
        const criada = await tx.frequencia.create({
          data: {
            turmaId,
            dia: diaUtc,
            revisao: 1,
            criadoPorId: identidade.id,
            atualizadoPorId: identidade.id,
            faltas: { create: faltasParaGravar },
            alunos: { create: [...lista].map((alunoId) => ({ alunoId })) },
            // Retrato congelado das aulas do dia, base da derivação das marcas.
            aulas: { create: idsDeAulaAtiva.map((horarioId) => ({ horarioId })) },
          },
          ...COMPLEMENTO,
        });
        await registrarIntencaoEscolar(tx, {
          tipo: "FREQUENCIA",
          eventoId: criada.id,
          revisaoEvento: criada.revisao,
          dia: diaUtc,
          turmaId,
          autorId: identidade.id,
        });
        if (dia < hoje && confirmarHistorico) {
          await tx.confirmacaoHistorica.create({
            data: {
              frequenciaId: criada.id,
              tipo: "CHAMADA_RETROATIVA",
              dia: diaUtc,
              turmaId,
              autorId: identidade.id,
              autorNome: identidade.nome,
              motivo: dados.data.motivo ?? "",
              alunosSnapshot: [...lista].sort(),
            },
          });
        }
        return { situacao: "salvo" as const, frequencia: paraFrequencia(criada) };
      }

      const atualizada = await tx.frequencia.updateMany({
        where: { ...filtroFrequencia, revisao },
        data: { revisao: { increment: 1 }, atualizadoPorId: identidade.id },
      });
      if (atualizada.count === 0) {
        const vigente = await tx.frequencia.findUnique({
          where: { turmaId_dia: filtroFrequencia },
          ...COMPLEMENTO,
        });
        if (!vigente) throw new ErroHttp("Frequência não encontrada para atualizar.", 404);
        return { situacao: "conflito" as const, frequencia: paraFrequencia(vigente) };
      }
      const linha = await tx.frequencia.findUnique({
        where: { turmaId_dia: filtroFrequencia },
        ...COMPLEMENTO,
      });
      if (!linha) throw new ErroHttp("Frequência não encontrada para atualizar.", 404);
      await tx.alunoDaChamada.createMany({
        data: [...lista].map((alunoId) => ({ frequenciaId: linha.id, alunoId })),
        skipDuplicates: true,
      });
      // Retrato ausente em registro legado continua desconhecido. A grade atual não o reconstrói.
      // Só uma mudança efetiva na frequência do aluno desfaz sua confirmação.
      const assinatura = (faltas: LinhaFrequencia["faltas"], alunoId: string) =>
        JSON.stringify(
          faltas
            .filter((falta) => falta.alunoId === alunoId)
            .map((falta) => [falta.horarioId, falta.justificativa, falta.observacao])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        );
      const alterados = [...lista].filter(
        (alunoId) =>
          assinatura(existente?.faltas ?? [], alunoId) !== assinatura(faltasParaGravar, alunoId),
      );
      if (alterados.length)
        await tx.alunoDaChamada.updateMany({
          where: { frequenciaId: linha.id, alunoId: { in: alterados } },
          data: {
            registradoSeduc: false,
            registradoSeducEm: null,
            registradoSeducPorId: null,
            registradoSeducPorNome: null,
            revisaoSeduc: { increment: 1 },
          },
        });
      await tx.falta.deleteMany({ where: { frequenciaId: linha.id } });
      if (faltasParaGravar.length > 0) {
        await tx.falta.createMany({
          data: faltasParaGravar.map((falta) => ({ frequenciaId: linha.id, ...falta })),
        });
      }
      const resultado = await tx.frequencia.findUnique({
        where: { turmaId_dia: filtroFrequencia },
        ...COMPLEMENTO,
      });
      if (!resultado) throw new ErroHttp("Frequência não encontrada para atualizar.", 404);
      await registrarIntencaoEscolar(tx, {
        tipo: "FREQUENCIA",
        eventoId: resultado.id,
        revisaoEvento: resultado.revisao,
        dia: diaUtc,
        turmaId,
        autorId: identidade.id,
      });
      return {
        situacao: "salvo" as const,
        frequencia: {
          ...paraFrequencia(resultado),
        },
      };
    });
  } catch (erro) {
    if (ehConflitoDeSerializacao(erro) || ehDuplicidade(erro)) {
      const vigente = await banco().frequencia.findUnique({
        where: { turmaId_dia: filtroFrequencia },
        ...COMPLEMENTO,
      });
      if (vigente) return { situacao: "conflito", frequencia: paraFrequencia(vigente) };
    }
    throw erro;
  }
}

/** Valida parâmetros de mês e devolve o valor ou null. */
export function mesValidoOuParametro(valor: string | null): string | null {
  if (valor === null) return null;
  return ehMesValido(valor) ? valor : null;
}

/** Valida parâmetros de dia e devolve o valor ou null. */
export function diaValidoOuParametro(valor: string | null): string | null {
  if (valor === null) return null;
  return ehDiaValido(valor) ? valor : null;
}
