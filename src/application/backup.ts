// Cópia de segurança em JSON: exporta cadastro, frequências regulares e parciais e
// importa mesclando sem sobrescrever, com resultado e auditoria.
import { z } from "zod";
import { camposReferenciaSaida, referenciaSaidaCoerente } from "@/application/referencia-saida";
import { banco } from "@/infra/banco";
import { comTransacao } from "@/infra/transacoes";
import { auditar } from "@/infra/auditoria";
import { ErroHttp } from "@/infra/erros";
import {
  horariosDaChamada,
  type Horario,
  ehDiaValido,
  ehMomentoValido,
  ordenarPorRotulo,
} from "@/domain/frequencia";
import { ehHorarioEntrada } from "@/domain/entradas";
import { lerConfiguracoes } from "@/application/configuracoes";
import {
  esquemaCriarFeriado,
  esquemaPeriodoLetivo,
  travarCalendario,
} from "@/application/calendario-letivo";
import { paraHorario } from "@/application/horario-do-banco";
import { esquemaPlanoSemanal } from "@/application/esquema-planejamento";
import { disciplinasDoHorario } from "@/domain/horarios-semanais";
import {
  disciplinasCorrespondemAosDias,
  esquemaDisciplinas,
} from "@/application/esquema-disciplinas";
import {
  comTravaPlanilhaFrequencia,
  controleTravaPlanilhaFrequencia,
} from "@/infra/trava-planilha-frequencia";

export const FORMATO_COPIA = "frequenciapp";
export const VERSAO_COPIA = 1;

const uuid = z.string().uuid();
const dia = z.string().refine(ehDiaValido, "Data inválida.");
const justificativa = z
  .string()
  .trim()
  .min(1, "Justificativa inválida.")
  .max(10, "Justificativa inválida.");
const instante = z.iso.datetime({ offset: true });
const esquemaSeducChamada = z
  .object({
    alunoId: uuid,
    registradoSeduc: z.boolean(),
    registradoSeducEm: instante.nullish(),
    registradoSeducPorId: uuid.nullish(),
    registradoSeducPorNome: z.string().trim().min(1).max(200).nullish(),
    revisaoSeduc: z.number().int().min(0).max(999999),
  })
  .refine(
    (item) =>
      item.registradoSeduc
        ? item.registradoSeducEm != null &&
          item.registradoSeducPorNome != null &&
          item.revisaoSeduc > 0
        : item.registradoSeducEm == null &&
          item.registradoSeducPorId == null &&
          item.registradoSeducPorNome == null,
    "A confirmação da Seduc deve corresponder à data e ao responsável.",
  );
const esquemaParcial = z
  .object({
    id: uuid,
    alunoId: uuid,
    turmaId: uuid,
    dia,
    alunoNome: z.string().trim().min(2).max(200),
    turmaNome: z.string().trim().min(1).max(200),
    tipo: z.enum(["DIA_INTEIRO", "TURNO", "AULAS", "JUSTIFICADA"]),
    justificativa: justificativa.nullish(),
    turno: z.enum(["MANHA", "TARDE"]).nullish(),
    aulas: z.array(z.number().int().min(1).max(30)).max(30),
    observacao: z.string().trim().max(300).nullish(),
    registradoSeduc: z.boolean(),
    registradoSeducEm: instante.nullish(),
    registradoSeducPorId: uuid.nullish(),
    registradoSeducPorNome: z.string().trim().min(1).max(200).nullish(),
    revisao: z.number().int().min(1).max(999999),
    criadoPorId: uuid.nullish(),
    atualizadoPorId: uuid.nullish(),
    criadoEm: instante.optional(),
    atualizadoEm: instante.optional(),
  })
  .refine((item) => {
    if (item.tipo === "JUSTIFICADA")
      return (
        Boolean(item.justificativa) &&
        item.turno == null &&
        item.aulas.length === 0 &&
        (item.observacao?.length ?? 0) <= 200
      );
    if (item.justificativa) return false;
    if (item.tipo === "DIA_INTEIRO") return item.turno == null && item.aulas.length === 0;
    if (item.tipo === "TURNO") return item.turno != null && item.aulas.length === 0;
    return item.turno == null && item.aulas.length > 0;
  }, "A presença deve informar o dia inteiro, um turno ou as aulas frequentadas.")
  .refine(
    (item) =>
      item.aulas.every((aula, indice) => indice === 0 || aula > (item.aulas[indice - 1] ?? 0)),
    "As aulas devem estar em ordem e sem repetição.",
  )
  .refine(
    (item) =>
      item.registradoSeduc
        ? item.registradoSeducEm != null && item.registradoSeducPorNome != null
        : item.registradoSeducEm == null &&
          item.registradoSeducPorId == null &&
          item.registradoSeducPorNome == null,
    "A confirmação da Seduc deve corresponder à data e ao responsável.",
  )
  .refine(
    (item) =>
      !item.criadoEm ||
      !item.atualizadoEm ||
      new Date(item.atualizadoEm).getTime() >= new Date(item.criadoEm).getTime(),
    "A atualização deve ser posterior à criação.",
  );

const esquemaCopia = z.object({
  formato: z.literal(FORMATO_COPIA),
  versao: z.literal(VERSAO_COPIA),
  exportadoEm: z.string().optional(),
  series: z
    .array(
      z.object({
        id: uuid,
        nome: z.string().trim().min(1).max(40),
        ordem: z.number().int().min(1).max(999),
      }),
    )
    .max(1000),
  turmas: z
    .array(z.object({ id: uuid, serieId: uuid, nome: z.string().trim().min(1).max(40) }))
    .max(5000),
  planejamentoSemanal: esquemaPlanoSemanal.optional(),
  horarios: z
    .array(
      z
        .object({
          id: uuid,
          turmaId: uuid,
          ordem: z.number().int().min(1).max(999),
          inicio: z.string().max(5),
          fim: z.string().max(5),
          diasSemana: z.array(z.number().int().min(1).max(7)).max(7),
          ativo: z.boolean(),
          disciplinas: esquemaDisciplinas.optional(),
          vigenteDesde: dia.optional(),
          vigenteAte: dia.optional(),
        })
        .refine(
          (horario) =>
            !horario.vigenteAte || (horario.vigenteDesde ?? "0001-01-01") < horario.vigenteAte,
        )
        .refine((horario) =>
          disciplinasCorrespondemAosDias(horario.disciplinas, horario.diasSemana),
        ),
    )
    .max(50000),
  alunos: z
    .array(
      z.object({
        id: uuid,
        turmaId: uuid,
        turmaOriginalId: uuid,
        nome: z.string().trim().min(2).max(100),
        ordem: z.number().int().min(1).max(9999),
        ativo: z.boolean(),
        desistenteEm: dia.nullish(),
      }),
    )
    .max(50000),
  frequencias: z
    .array(
      z
        .object({
          dia,
          turmaId: uuid,
          revisao: z.number().int().min(1).max(999999),
          faltas: z
            .array(
              z.object({
                alunoId: uuid,
                horarioId: uuid,
                justificativa: justificativa.nullish(),
                observacao: z.string().trim().max(200).nullish(),
              }),
            )
            .max(50000),
          // Lista da chamada. Cópias antigas não trazem; a importação a deduz.
          alunos: z.array(uuid).max(5000).optional(),
          // Retrato das aulas. Cópias antigas não trazem; a importação o deduz.
          aulas: z.array(uuid).max(500).optional(),
          confirmacoesSeduc: z.array(esquemaSeducChamada).max(5000).optional(),
        })
        .refine((item) => {
          const ids = (item.confirmacoesSeduc ?? []).map((confirmacao) => confirmacao.alunoId);
          return (
            new Set(ids).size === ids.length &&
            (!item.alunos || ids.every((id) => item.alunos?.includes(id)))
          );
        }, "As confirmações da Seduc devem pertencer à lista da chamada, sem repetição."),
    )
    .max(50000),
  // Campo novo na versão 1; cópias anteriores continuam válidas.
  frequenciasParciais: z.array(esquemaParcial).max(50000).optional(),
  saidas: z
    .array(
      z
        .object({
          id: uuid,
          alunoId: uuid,
          dia,
          momento: z
            .string()
            .trim()
            .max(20)
            .refine((codigo) => ehMomentoValido(codigo), "Momento da saída inválido."),
          ...camposReferenciaSaida,
          horario: z.string().refine(ehHorarioEntrada, "Horário da saída inválido.").nullish(),
          justificativa: z.string().trim().min(1).max(10).nullish(),
          observacao: z.string().trim().max(200).nullish(),
          texto: z.string().trim().max(100).nullish(),
          liberadoPorId: uuid.nullish(),
          liberadoPorCodigo: z.string().trim().max(20).nullish(),
          assinaturaSeduc: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .nullish(),
          registradoSeducEm: instante.nullish(),
          registradoSeducPorNome: z.string().trim().min(1).max(200).nullish(),
          revisaoSeduc: z.number().int().min(0).max(999999).optional(),
        })
        .refine(referenciaSaidaCoerente, "Referência histórica da saída incoerente.")
        .refine(
          (saida) =>
            saida.assinaturaSeduc != null
              ? saida.registradoSeducEm != null && saida.registradoSeducPorNome != null
              : saida.registradoSeducEm == null && saida.registradoSeducPorNome == null,
          "Confira a confirmação da saída na Seduc.",
        ),
    )
    .max(50000),
  entradas: z
    .array(
      z.object({
        id: uuid,
        alunoId: uuid,
        turmaId: uuid,
        turmaRotulo: z.string().trim().min(1).max(100),
        dia,
        horario: z.string().refine(ehHorarioEntrada, "Horário inválido."),
        motivo: z.string().trim().min(2).max(200),
        registradoPorNome: z.string().trim().min(1).max(100),
        momento: z.string().refine(ehMomentoValido, "Momento da entrada inválido.").nullish(),
        responsavelRegistroCodigo: z.string().trim().min(1).max(20).nullish(),
        responsavelRegistroNome: z.string().trim().min(1).max(100).nullish(),
      }),
    )
    .max(50000)
    .optional(),
  justificativas: z
    .array(
      z.object({
        codigo: z.string().trim().min(1).max(10),
        rotulo: z.string().trim().min(2).max(60),
        ativo: z.boolean(),
      }),
    )
    .max(1000),
  liberadores: z
    .array(
      z.object({
        codigo: z.string().trim().min(1).max(20),
        rotulo: z.string().trim().min(2).max(60),
        ativo: z.boolean(),
      }),
    )
    .max(1000)
    .optional(),
  // Regras de frequência dos benefícios; cópias anteriores não trazem o campo.
  beneficiosFrequencia: z
    .array(
      z.object({
        nome: z.string().trim().min(2).max(60),
        percentualMinimoFrequencia: z.number().int().min(1).max(100),
        aulasPorDia: z.number().int().min(1).max(30).nullable().optional(),
        faltasJustificadasContam: z.boolean(),
        ativo: z.boolean(),
      }),
    )
    .max(1000)
    .optional(),
  // Ordem das turmas no almoço; cópias anteriores não trazem o campo.
  ordemAlmoco: z
    .array(
      z.object({
        diaSemana: z.number().int().min(1).max(6),
        turmaId: z.uuid(),
        posicao: z.number().int().min(1),
        inicio: z
          .string()
          .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/)
          .nullable(),
      }),
    )
    .max(5000)
    .optional(),
  configuracoes: z
    .object({
      frequenciaPorAula: z.boolean(),
      saidaAntecipada: z.boolean(),
      // Ausente em cópias anteriores; a importação mantém o valor vigente.
      provasNaNavegacao: z.boolean().optional(),
      geradorParaCoordenacao: z.boolean().optional(),
      barraInferior: z.record(z.string(), z.array(z.string())).optional(),
      origemNaChamada: z.boolean().optional(),
      origemNaChamadaSerieIds: z.array(z.uuid()).optional(),
      origemNaChamadaTurmaIds: z.array(z.uuid()).optional(),
      infrequenciaAtencaoPercentual: z.number().int().min(0).max(100).optional(),
      infrequenciaCriticaPercentual: z.number().int().min(0).max(100).optional(),
      // Ausente em cópias anteriores; a restauração nunca limpa o calendário atual.
      feriados: z
        .array(esquemaCriarFeriado)
        .max(50000)
        .refine(
          (itens) => new Set(itens.map((item) => item.dia)).size === itens.length,
          "Os feriados devem ter datas distintas.",
        )
        .optional(),
      periodosLetivos: z
        .array(esquemaPeriodoLetivo)
        .max(300)
        .refine(
          (itens) => new Set(itens.map((item) => item.ano)).size === itens.length,
          "Os períodos letivos devem ser de anos distintos.",
        )
        .optional(),
    })
    .refine(
      (config) =>
        (config.infrequenciaAtencaoPercentual === undefined &&
          config.infrequenciaCriticaPercentual === undefined) ||
        (config.infrequenciaAtencaoPercentual !== undefined &&
          config.infrequenciaCriticaPercentual !== undefined &&
          config.infrequenciaAtencaoPercentual < config.infrequenciaCriticaPercentual),
      "Os limites de infrequência devem vir juntos, com atenção menor que crítica.",
    )
    .optional(),
});

export type CopiaFrequenciapp = z.infer<typeof esquemaCopia>;

export interface ResultadoImportacao {
  adicionadas: number;
  identicas: number;
  conflitos: number;
}

function faltasIguais(
  atuais: {
    alunoId: string;
    horarioId: string;
    justificativa: string | null;
    observacao: string | null;
  }[],
  novas: {
    alunoId: string;
    horarioId: string;
    justificativa?: string | null | undefined;
    observacao?: string | null | undefined;
  }[],
): boolean {
  if (atuais.length !== novas.length) return false;
  const chave = (falta: {
    alunoId: string;
    horarioId: string;
    justificativa?: string | null;
    observacao?: string | null;
  }) =>
    `${falta.alunoId}|${falta.horarioId}|${falta.justificativa ?? ""}|${falta.observacao ?? ""}`;
  const ordemAtual = atuais.map(chave).sort();
  const ordemNova = novas.map(chave).sort();
  return ordemAtual.every((valor, indice) => valor === ordemNova[indice]);
}

// Uma cópia posterior pode encerrar a grade que segue aberta no destino.
// Sem sobrescrever esse intervalo, inserir só a nova versão duplicaria a chamada.
function gradesSobrepostas(aulas: Horario[]): Set<string> {
  const conflitos = new Set<string>();
  const versoes = new Map<string, Map<string, string>>();
  const ordens = new Set<string>();
  for (const aula of aulas) {
    const periodos = versoes.get(aula.turmaId) ?? new Map<string, string>();
    const inicio = aula.vigenteDesde ?? "0001-01-01";
    const fim = aula.vigenteAte ?? "9999-12-31";
    const chave = `${aula.turmaId}/${inicio}/${aula.ordem}`;
    if (ordens.has(chave)) conflitos.add(aula.turmaId);
    ordens.add(chave);
    if (periodos.has(inicio) && periodos.get(inicio) !== fim) conflitos.add(aula.turmaId);
    periodos.set(inicio, fim);
    versoes.set(aula.turmaId, periodos);
  }
  for (const [turmaId, periodos] of versoes) {
    let ultimoFim = "";
    for (const [inicio, fim] of [...periodos].sort()) {
      if (inicio < ultimoFim) conflitos.add(turmaId);
      ultimoFim = fim;
    }
  }
  return conflitos;
}

/** Monta a cópia completa do cadastro e dos registros de frequência, saída e entrada. */
export async function exportarCopia(admin: { id: string }): Promise<CopiaFrequenciapp> {
  const [
    series,
    turmas,
    horarios,
    planejamento,
    alunos,
    frequencias,
    frequenciasParciais,
    saidas,
    entradas,
    justificativas,
    liberadores,
    beneficiosFrequencia,
    ordemAlmoco,
    configuracoes,
  ] = await Promise.all([
    banco().serie.findMany({
      orderBy: [{ ordem: "asc" }, { nome: "asc" }],
      select: { id: true, nome: true, ordem: true },
    }),
    banco().turma.findMany({
      orderBy: { nome: "asc" },
      select: { id: true, serieId: true, nome: true },
    }),
    banco().horario.findMany({
      orderBy: [{ turmaId: "asc" }, { ordem: "asc" }],
      select: {
        id: true,
        turmaId: true,
        ordem: true,
        inicio: true,
        fim: true,
        diasSemana: true,
        disciplinas: true,
        vigenteDesde: true,
        vigenteAte: true,
        ativo: true,
      },
    }),
    banco().planejamentoSemanal.findUnique({ where: { id: "principal" }, select: { plano: true } }),
    banco().aluno.findMany({
      orderBy: [{ turmaId: "asc" }, { ordem: "asc" }],
      select: {
        id: true,
        turmaId: true,
        turmaOriginalId: true,
        nome: true,
        ordem: true,
        ativo: true,
        desistenteEm: true,
      },
    }),
    banco().frequencia.findMany({
      orderBy: [{ dia: "asc" }, { turmaId: "asc" }],
      select: {
        dia: true,
        turmaId: true,
        revisao: true,
        faltas: {
          select: { alunoId: true, horarioId: true, justificativa: true, observacao: true },
        },
        alunos: {
          select: {
            alunoId: true,
            registradoSeduc: true,
            registradoSeducEm: true,
            registradoSeducPorId: true,
            registradoSeducPorNome: true,
            revisaoSeduc: true,
          },
        },
        aulas: { select: { horarioId: true } },
      },
    }),
    banco().frequenciaParcial.findMany({
      orderBy: [{ dia: "asc" }, { turmaId: "asc" }, { alunoNome: "asc" }],
      select: {
        id: true,
        alunoId: true,
        turmaId: true,
        dia: true,
        alunoNome: true,
        turmaNome: true,
        tipo: true,
        justificativa: true,
        turno: true,
        aulas: true,
        observacao: true,
        registradoSeduc: true,
        registradoSeducEm: true,
        registradoSeducPorId: true,
        registradoSeducPorNome: true,
        revisao: true,
        criadoPorId: true,
        atualizadoPorId: true,
        criadoEm: true,
        atualizadoEm: true,
      },
    }),
    banco().saidaAntecipada.findMany({
      orderBy: [{ dia: "asc" }, { criadoEm: "asc" }],
      select: {
        id: true,
        alunoId: true,
        dia: true,
        momento: true,
        horario: true,
        justificativa: true,
        observacao: true,
        texto: true,
        liberadoPorId: true,
        liberadoPorCodigo: true,
        turmaHistoricaId: true,
        turmaHistoricaNome: true,
        aulasReferencia: true,
        origemReferencia: true,
        assinaturaSeduc: true,
        registradoSeducEm: true,
        registradoSeducPorNome: true,
        revisaoSeduc: true,
      },
    }),
    banco().entradaAtrasada.findMany({
      orderBy: [{ dia: "asc" }, { horario: "asc" }],
      select: {
        id: true,
        alunoId: true,
        turmaId: true,
        turmaRotulo: true,
        dia: true,
        horario: true,
        motivo: true,
        registradoPorNome: true,
        momento: true,
        responsavelRegistroCodigo: true,
        responsavelRegistroNome: true,
      },
    }),
    banco().justificativa.findMany({
      select: { codigo: true, rotulo: true, ativo: true },
    }),
    banco().liberador.findMany({
      select: { codigo: true, rotulo: true, ativo: true },
    }),
    banco().beneficioFrequencia.findMany({
      select: {
        nome: true,
        percentualMinimoFrequencia: true,
        aulasPorDia: true,
        faltasJustificadasContam: true,
        ativo: true,
      },
    }),
    banco().ordemAlmoco.findMany({
      select: { diaSemana: true, turmaId: true, posicao: true, inicio: true },
      orderBy: [{ diaSemana: "asc" }, { posicao: "asc" }],
    }),
    lerConfiguracoes(),
  ]);

  await auditar(banco(), admin.id, "backup.exportar", "copia");

  return {
    formato: FORMATO_COPIA,
    versao: VERSAO_COPIA,
    exportadoEm: new Date().toISOString(),
    series,
    turmas,
    horarios: horarios.map(paraHorario),
    ...(planejamento ? { planejamentoSemanal: esquemaPlanoSemanal.parse(planejamento.plano) } : {}),
    alunos: alunos.map((aluno) => ({
      ...aluno,
      desistenteEm: aluno.desistenteEm?.toISOString().slice(0, 10) ?? null,
    })),
    frequencias: frequencias.map((frequencia) => ({
      dia: frequencia.dia.toISOString().slice(0, 10),
      turmaId: frequencia.turmaId,
      revisao: frequencia.revisao,
      faltas: frequencia.faltas,
      alunos: frequencia.alunos.map((item) => item.alunoId),
      aulas: frequencia.aulas.map((item) => item.horarioId),
      confirmacoesSeduc: frequencia.alunos.map((item) => ({
        ...item,
        registradoSeducEm: item.registradoSeducEm?.toISOString() ?? null,
      })),
    })),
    frequenciasParciais: frequenciasParciais.map((parcial) => ({
      ...parcial,
      dia: parcial.dia.toISOString().slice(0, 10),
      registradoSeducEm: parcial.registradoSeducEm?.toISOString() ?? null,
      criadoEm: parcial.criadoEm.toISOString(),
      atualizadoEm: parcial.atualizadoEm.toISOString(),
    })),
    saidas: saidas.map((saida) => {
      // O mesmo contrato da importação refina JsonValue e a origem persistida.
      const serializada = esquemaCopia.shape.saidas.element.safeParse({
        ...saida,
        dia: saida.dia.toISOString().slice(0, 10),
        registradoSeducEm: saida.registradoSeducEm?.toISOString() ?? null,
      });
      if (!serializada.success)
        throw new ErroHttp(
          "A referência da saída não permite gerar uma cópia válida. Confira o registro antes de exportar.",
          409,
        );
      return serializada.data;
    }),
    entradas: entradas.map((entrada) => ({
      ...entrada,
      dia: entrada.dia.toISOString().slice(0, 10),
    })),
    justificativas: ordenarPorRotulo(justificativas),
    liberadores: ordenarPorRotulo(liberadores),
    beneficiosFrequencia: beneficiosFrequencia.sort((a, b) =>
      a.nome.localeCompare(b.nome, "pt-BR"),
    ),
    ordemAlmoco,
    configuracoes,
  };
}

/**
 * Mescla a cópia na base: cria o que falta por identificador, mantém o que
 * já existe e conta os conflitos sem sobrescrever nada.
 */
export async function importarCopia(
  admin: { id: string },
  entrada: unknown,
): Promise<ResultadoImportacao> {
  const analise = esquemaCopia.safeParse(entrada);
  if (!analise.success) {
    throw new ErroHttp(
      "A cópia não está no formato do FrequenciApp. Selecione o arquivo JSON gerado por este aplicativo.",
      400,
    );
  }
  const copia = analise.data;
  const mesclar = () => mesclarCopia(admin, copia);
  return copia.configuracoes?.feriados?.length ? comTravaPlanilhaFrequencia(mesclar) : mesclar();
}

async function mesclarCopia(
  admin: { id: string },
  copia: CopiaFrequenciapp,
): Promise<ResultadoImportacao> {
  const resultado: ResultadoImportacao = { adicionadas: 0, identicas: 0, conflitos: 0 };

  await comTransacao(async (tx) => {
    // A cópia grava feriados e chamadas: trava o calendário antes de qualquer leitura.
    await travarCalendario(tx, "SHARE ROW EXCLUSIVE");
    controleTravaPlanilhaFrequencia()?.conferir();
    // Uma tentativa serializável refeita não duplica os contadores do resultado.
    resultado.adicionadas = 0;
    resultado.identicas = 0;
    resultado.conflitos = 0;
    const diasComHistoricoNaCopia = new Set([
      ...copia.frequencias.map((item) => item.dia),
      ...(copia.frequenciasParciais ?? []).map((item) => item.dia),
    ]);
    const feriadosAtuais = new Map(
      (await tx.feriado.findMany({ select: { dia: true, nome: true } })).map((item) => [
        item.dia.toISOString().slice(0, 10),
        item,
      ]),
    );
    for (const feriado of copia.configuracoes?.feriados ?? []) {
      const atual = feriadosAtuais.get(feriado.dia);
      if (atual) {
        if (atual.nome === feriado.nome) resultado.identicas += 1;
        else resultado.conflitos += 1;
        continue;
      }
      const diaRepositorio = new Date(`${feriado.dia}T12:00:00Z`);
      const [chamada, parcial] = await Promise.all([
        tx.frequencia.findFirst({ where: { dia: diaRepositorio }, select: { id: true } }),
        tx.frequenciaParcial.findFirst({ where: { dia: diaRepositorio }, select: { id: true } }),
      ]);
      if (diasComHistoricoNaCopia.has(feriado.dia) || chamada || parcial) {
        resultado.conflitos += 1;
        continue;
      }
      const criada = await tx.feriado.create({
        data: { dia: diaRepositorio, nome: feriado.nome, criadoPorId: admin.id },
        select: { dia: true, nome: true },
      });
      feriadosAtuais.set(feriado.dia, criada);
      resultado.adicionadas += 1;
    }
    const periodos = copia.configuracoes?.periodosLetivos ?? [];
    if (periodos.length > 0) {
      const atuais = new Map((await tx.periodoLetivo.findMany()).map((item) => [item.ano, item]));
      for (const { ano, inicio, fim } of periodos) {
        const atual = atuais.get(ano);
        if (atual) {
          const igual =
            atual.inicio.toISOString().startsWith(inicio) &&
            atual.fim.toISOString().startsWith(fim);
          if (igual) resultado.identicas += 1;
          else resultado.conflitos += 1;
          continue;
        }
        await tx.periodoLetivo.create({
          data: {
            ano,
            inicio: new Date(`${inicio}T12:00:00Z`),
            fim: new Date(`${fim}T12:00:00Z`),
          },
        });
        resultado.adicionadas += 1;
      }
    }
    if (
      copia.configuracoes?.infrequenciaAtencaoPercentual !== undefined &&
      copia.configuracoes.infrequenciaCriticaPercentual !== undefined
    ) {
      await tx.configuracao.upsert({
        where: { id: "principal" },
        update: {
          infrequenciaAtencaoPercentual: copia.configuracoes.infrequenciaAtencaoPercentual,
          infrequenciaCriticaPercentual: copia.configuracoes.infrequenciaCriticaPercentual,
        },
        create: {
          id: "principal",
          infrequenciaAtencaoPercentual: copia.configuracoes.infrequenciaAtencaoPercentual,
          infrequenciaCriticaPercentual: copia.configuracoes.infrequenciaCriticaPercentual,
        },
      });
    }
    // Justificativas do catálogo
    const justificativasAtuais = new Map(
      (
        await tx.justificativa.findMany({
          select: { id: true, codigo: true, rotulo: true, ativo: true },
        })
      ).map((item) => [item.codigo.toLowerCase(), item]),
    );
    for (const item of copia.justificativas) {
      const atual = justificativasAtuais.get(item.codigo.toLowerCase());
      if (!atual) {
        await tx.justificativa.create({ data: item });
        resultado.adicionadas += 1;
      } else if (atual.rotulo === item.rotulo && atual.ativo === item.ativo) {
        resultado.identicas += 1;
      } else {
        resultado.conflitos += 1;
      }
    }
    const codigosDeJustificativa = new Set(
      (await tx.justificativa.findMany({ select: { codigo: true } })).map((item) => item.codigo),
    );

    // Liberadores do catálogo; cópias antigas não trazem o campo.
    const liberadoresAtuais = new Map(
      (
        await tx.liberador.findMany({
          select: { id: true, codigo: true, rotulo: true, ativo: true },
        })
      ).map((item) => [item.codigo.toLowerCase(), item]),
    );
    for (const item of copia.liberadores ?? []) {
      const atual = liberadoresAtuais.get(item.codigo.toLowerCase());
      if (!atual) {
        await tx.liberador.create({ data: item });
        resultado.adicionadas += 1;
      } else if (atual.rotulo === item.rotulo && atual.ativo === item.ativo) {
        resultado.identicas += 1;
      } else {
        resultado.conflitos += 1;
      }
    }
    // Regras de frequência dos benefícios, comparadas pelo nome; cópias antigas não trazem o campo.
    const beneficiosAtuais = new Map(
      (
        await tx.beneficioFrequencia.findMany({
          select: {
            nome: true,
            percentualMinimoFrequencia: true,
            aulasPorDia: true,
            faltasJustificadasContam: true,
            ativo: true,
          },
        })
      ).map((item) => [item.nome.toLowerCase(), item]),
    );
    for (const item of copia.beneficiosFrequencia ?? []) {
      const atual = beneficiosAtuais.get(item.nome.toLowerCase());
      if (!atual) {
        await tx.beneficioFrequencia.create({ data: item });
        resultado.adicionadas += 1;
      } else if (
        atual.percentualMinimoFrequencia === item.percentualMinimoFrequencia &&
        (item.aulasPorDia === undefined || atual.aulasPorDia === item.aulasPorDia) &&
        atual.faltasJustificadasContam === item.faltasJustificadasContam &&
        atual.ativo === item.ativo
      ) {
        resultado.identicas += 1;
      } else {
        resultado.conflitos += 1;
      }
    }
    const codigosDeLiberacao = new Set(
      (await tx.liberador.findMany({ select: { codigo: true } })).map((item) => item.codigo),
    );

    // Séries
    const seriesAtuais = new Map(
      (
        await tx.serie.findMany({
          where: { id: { in: copia.series.map((serie) => serie.id) } },
          select: { id: true, nome: true, ordem: true },
        })
      ).map((serie) => [serie.id, serie]),
    );
    const seriesNovas = copia.series.filter((serie) => !seriesAtuais.has(serie.id));
    if (seriesNovas.length > 0) await tx.serie.createMany({ data: seriesNovas });
    for (const serie of copia.series) {
      const atual = seriesAtuais.get(serie.id);
      if (!atual) resultado.adicionadas += 1;
      else if (atual.nome === serie.nome && atual.ordem === serie.ordem) resultado.identicas += 1;
      else resultado.conflitos += 1;
    }
    const idsSeries = new Set(
      (await tx.serie.findMany({ select: { id: true } })).map((serie) => serie.id),
    );

    // Turmas
    const turmasAtuais = new Map(
      (
        await tx.turma.findMany({
          where: { id: { in: copia.turmas.map((turma) => turma.id) } },
          select: { id: true, serieId: true, nome: true },
        })
      ).map((turma) => [turma.id, turma]),
    );
    const turmasNovas = copia.turmas.filter(
      (turma) => !turmasAtuais.has(turma.id) && idsSeries.has(turma.serieId),
    );
    if (turmasNovas.length > 0) await tx.turma.createMany({ data: turmasNovas });
    for (const turma of copia.turmas) {
      const atual = turmasAtuais.get(turma.id);
      if (atual) {
        if (atual.serieId === turma.serieId && atual.nome === turma.nome) resultado.identicas += 1;
        else resultado.conflitos += 1;
      } else if (idsSeries.has(turma.serieId)) resultado.adicionadas += 1;
      else resultado.conflitos += 1;
    }
    const idsTurmas = new Set(
      (
        await tx.turma.findMany({
          where: { id: { in: copia.turmas.map((turma) => turma.id) } },
          select: { id: true },
        })
      ).map((turma) => turma.id),
    );

    // Recupera o rascunho sem conceder acesso à coordenação nem publicar a grade.
    if (copia.planejamentoSemanal) {
      const plano = copia.planejamentoSemanal;
      const existente = await tx.planejamentoSemanal.findUnique({ where: { id: "principal" } });
      if (existente) {
        if (JSON.stringify(esquemaPlanoSemanal.parse(existente.plano)) === JSON.stringify(plano))
          resultado.identicas++;
        else resultado.conflitos++;
      } else if (plano.cargas.every((carga) => idsTurmas.has(carga.turmaId))) {
        await tx.planejamentoSemanal.create({ data: { plano, revisao: 1 } });
        resultado.adicionadas++;
      } else resultado.conflitos++;
    }

    // Ordem do almoço por dia: um dia vazio recebe a ordem da cópia; um dia já definido
    // só é comparado, sem sobrescrever.
    const ordemDaCopia = copia.ordemAlmoco ?? [];
    for (const diaSemana of new Set(ordemDaCopia.map((item) => item.diaSemana))) {
      const daCopia = ordemDaCopia
        .filter((item) => item.diaSemana === diaSemana && idsTurmas.has(item.turmaId))
        .sort((a, b) => a.posicao - b.posicao);
      const atuais = await tx.ordemAlmoco.findMany({
        where: { diaSemana },
        select: { turmaId: true, inicio: true },
        orderBy: { posicao: "asc" },
      });
      const assinatura = (itens: { turmaId: string; inicio: string | null }[]) =>
        JSON.stringify(itens.map((item) => [item.turmaId, item.inicio]));
      if (atuais.length === 0 && daCopia.length > 0) {
        await tx.ordemAlmoco.createMany({
          data: daCopia.map((item, indice) => ({
            diaSemana,
            turmaId: item.turmaId,
            posicao: indice + 1,
            inicio: item.inicio,
          })),
        });
        resultado.adicionadas += 1;
      } else if (assinatura(atuais) === assinatura(daCopia)) {
        resultado.identicas += 1;
      } else {
        resultado.conflitos += 1;
      }
    }

    // Aulas
    const horariosAtuais = new Map(
      (
        await tx.horario.findMany({
          where: {
            OR: [
              { turmaId: { in: [...idsTurmas] } },
              { id: { in: copia.horarios.map((horario) => horario.id) } },
            ],
          },
          select: {
            id: true,
            turmaId: true,
            ordem: true,
            inicio: true,
            fim: true,
            diasSemana: true,
            disciplinas: true,
            vigenteDesde: true,
            vigenteAte: true,
            ativo: true,
          },
        })
      ).map((horario) => [horario.id, paraHorario(horario)]),
    );
    const candidatos = copia.horarios.filter(
      (horario) => !horariosAtuais.has(horario.id) && idsTurmas.has(horario.turmaId),
    );
    const conflitosDeGrade = gradesSobrepostas([...horariosAtuais.values(), ...candidatos]);
    const horariosNovos = candidatos.filter((item) => !conflitosDeGrade.has(item.turmaId));
    if (horariosNovos.length > 0)
      await tx.horario.createMany({
        data: horariosNovos.map((horario) => ({
          ...horario,
          vigenteDesde: horario.vigenteDesde
            ? new Date(`${horario.vigenteDesde}T12:00:00Z`)
            : undefined,
          vigenteAte: horario.vigenteAte ? new Date(`${horario.vigenteAte}T12:00:00Z`) : undefined,
          disciplinas: disciplinasDoHorario(horario.disciplinas),
        })),
      });
    for (const horario of copia.horarios) {
      const atual = horariosAtuais.get(horario.id);
      if (atual) {
        const igual =
          atual.turmaId === horario.turmaId &&
          atual.ordem === horario.ordem &&
          atual.inicio === horario.inicio &&
          atual.fim === horario.fim &&
          atual.ativo === horario.ativo &&
          atual.vigenteDesde === horario.vigenteDesde &&
          atual.vigenteAte === horario.vigenteAte &&
          [...atual.diasSemana].sort().join(",") === [...horario.diasSemana].sort().join(",") &&
          (horario.disciplinas === undefined ||
            JSON.stringify(Object.entries(disciplinasDoHorario(atual.disciplinas)).sort()) ===
              JSON.stringify(Object.entries(disciplinasDoHorario(horario.disciplinas)).sort()));
        if (igual) resultado.identicas += 1;
        else resultado.conflitos += 1;
      } else if (idsTurmas.has(horario.turmaId) && !conflitosDeGrade.has(horario.turmaId))
        resultado.adicionadas += 1;
      else resultado.conflitos += 1;
    }
    const idsHorarios = new Set(
      (
        await tx.horario.findMany({
          where: { id: { in: copia.horarios.map((horario) => horario.id) } },
          select: { id: true },
        })
      ).map((horario) => horario.id),
    );

    // Alunos
    const alunosAtuais = new Map(
      (
        await tx.aluno.findMany({
          where: { id: { in: copia.alunos.map((aluno) => aluno.id) } },
          select: {
            id: true,
            turmaId: true,
            turmaOriginalId: true,
            nome: true,
            ordem: true,
            ativo: true,
            desistenteEm: true,
          },
        })
      ).map((aluno) => [aluno.id, aluno]),
    );
    const alunosNovos = copia.alunos.filter(
      (aluno) =>
        !alunosAtuais.has(aluno.id) &&
        idsTurmas.has(aluno.turmaId) &&
        idsTurmas.has(aluno.turmaOriginalId),
    );
    if (alunosNovos.length > 0)
      await tx.aluno.createMany({
        data: alunosNovos.map((aluno) => ({
          ...aluno,
          ...(aluno.desistenteEm ? { situacaoAtualizadaEm: new Date() } : {}),
        })),
      });
    for (const aluno of copia.alunos) {
      const atual = alunosAtuais.get(aluno.id);
      if (atual) {
        const igual =
          atual.turmaId === aluno.turmaId &&
          atual.turmaOriginalId === aluno.turmaOriginalId &&
          atual.nome === aluno.nome &&
          atual.ordem === aluno.ordem &&
          atual.ativo === aluno.ativo &&
          (atual.desistenteEm?.toISOString().slice(0, 10) ?? null) === (aluno.desistenteEm ?? null);
        if (igual) resultado.identicas += 1;
        else resultado.conflitos += 1;
      } else if (idsTurmas.has(aluno.turmaId) && idsTurmas.has(aluno.turmaOriginalId)) {
        resultado.adicionadas += 1;
      } else resultado.conflitos += 1;
    }
    const idsAlunos = new Set(
      (
        await tx.aluno.findMany({
          where: { id: { in: copia.alunos.map((aluno) => aluno.id) } },
          select: { id: true },
        })
      ).map((aluno) => aluno.id),
    );
    const idsUsuarios = new Set(
      (
        await tx.usuario.findMany({
          where: {
            id: {
              in: [
                ...copia.saidas.map((saida) => saida.liberadoPorId),
                ...copia.frequencias.flatMap((frequencia) =>
                  (frequencia.confirmacoesSeduc ?? []).map((item) => item.registradoSeducPorId),
                ),
                ...(copia.frequenciasParciais ?? []).flatMap((parcial) => [
                  parcial.criadoPorId,
                  parcial.atualizadoPorId,
                  parcial.registradoSeducPorId,
                ]),
              ].filter((valor): valor is string => Boolean(valor)),
            },
          },
          select: { id: true },
        })
      ).map((usuario) => usuario.id),
    );

    // Frequências
    for (const frequencia of copia.frequencias) {
      if (feriadosAtuais.has(frequencia.dia)) {
        resultado.conflitos += 1;
        continue;
      }
      if (!idsTurmas.has(frequencia.turmaId)) {
        resultado.conflitos += 1;
        continue;
      }
      const diaRepositorio = new Date(`${frequencia.dia}T12:00:00Z`);
      const atual = await tx.frequencia.findUnique({
        where: { turmaId_dia: { turmaId: frequencia.turmaId, dia: diaRepositorio } },
        select: {
          id: true,
          alunos: {
            select: {
              alunoId: true,
              registradoSeduc: true,
              registradoSeducEm: true,
              registradoSeducPorNome: true,
              revisaoSeduc: true,
            },
          },
          faltas: {
            select: { alunoId: true, horarioId: true, justificativa: true, observacao: true },
          },
        },
      });
      if (atual) {
        const confirmacoesIguais =
          !frequencia.confirmacoesSeduc ||
          frequencia.confirmacoesSeduc.every((item) => {
            const salva = atual.alunos.find((aluno) => aluno.alunoId === item.alunoId);
            return (
              salva &&
              salva.registradoSeduc === item.registradoSeduc &&
              (salva.registradoSeducEm?.toISOString() ?? null) ===
                (item.registradoSeducEm ?? null) &&
              salva.registradoSeducPorNome === (item.registradoSeducPorNome ?? null) &&
              salva.revisaoSeduc === item.revisaoSeduc
            );
          });
        if (faltasIguais(atual.faltas, frequencia.faltas) && confirmacoesIguais)
          resultado.identicas += 1;
        else resultado.conflitos += 1;
        continue;
      }
      const referenciasOk = frequencia.faltas.every(
        (falta) =>
          idsAlunos.has(falta.alunoId) &&
          idsHorarios.has(falta.horarioId) &&
          (!falta.justificativa || codigosDeJustificativa.has(falta.justificativa)),
      );
      if (!referenciasOk) {
        resultado.conflitos += 1;
        continue;
      }
      // Sem retrato na cópia, ele é deduzido como na migração: aulas com falta
      // registrada mais a grade do dia. Sábado sem grade usa as aulas ativas.
      const daTurma = copia.horarios.filter((horario) => horario.turmaId === frequencia.turmaId);
      const retratoDeduzido = horariosDaChamada(daTurma, frequencia.dia, true).map(
        (horario) => horario.id,
      );
      const aulas = new Set(
        (frequencia.aulas ?? retratoDeduzido).concat(
          frequencia.faltas.map((falta) => falta.horarioId),
        ),
      );
      if ([...aulas].some((horarioId) => !idsHorarios.has(horarioId))) {
        resultado.conflitos += 1;
        continue;
      }
      // Sem lista na cópia, vale o que ela diz da turma: ativos dela e quem
      // tem falta na chamada.
      const lista = new Set(
        (
          frequencia.alunos ??
          copia.alunos
            .filter((aluno) => aluno.ativo && aluno.turmaId === frequencia.turmaId)
            .map((aluno) => aluno.id)
        ).concat(frequencia.faltas.map((falta) => falta.alunoId)),
      );
      if (
        (frequencia.confirmacoesSeduc ?? []).some(
          (item) => !lista.has(item.alunoId) || !idsAlunos.has(item.alunoId),
        )
      ) {
        resultado.conflitos += 1;
        continue;
      }
      const confirmacoes = new Map(
        (frequencia.confirmacoesSeduc ?? []).map((item) => [item.alunoId, item]),
      );
      await tx.frequencia.create({
        data: {
          turmaId: frequencia.turmaId,
          dia: diaRepositorio,
          revisao: Math.max(1, frequencia.revisao),
          criadoPorId: admin.id,
          atualizadoPorId: admin.id,
          faltas: {
            create: frequencia.faltas.map((falta) => ({
              alunoId: falta.alunoId,
              horarioId: falta.horarioId,
              justificativa: falta.justificativa ?? null,
              observacao: falta.justificativa ? (falta.observacao ?? null) : null,
            })),
          },
          aulas: {
            create: [...aulas].map((horarioId) => ({ horarioId })),
          },
          alunos: {
            create: [...lista]
              .filter((alunoId) => idsAlunos.has(alunoId))
              .map((alunoId) => {
                const confirmacao = confirmacoes.get(alunoId);
                return {
                  alunoId,
                  registradoSeduc: confirmacao?.registradoSeduc ?? false,
                  registradoSeducEm: confirmacao?.registradoSeducEm
                    ? new Date(confirmacao.registradoSeducEm)
                    : null,
                  registradoSeducPorNome: confirmacao?.registradoSeducPorNome ?? null,
                  registradoSeducPorId:
                    confirmacao?.registradoSeducPorId &&
                    idsUsuarios.has(confirmacao.registradoSeducPorId)
                      ? confirmacao.registradoSeducPorId
                      : null,
                  revisaoSeduc: confirmacao?.revisaoSeduc ?? 0,
                };
              }),
          },
        },
      });
      resultado.adicionadas += 1;
    }

    // Registros parciais têm identidade própria e não alteram a chamada regular.
    for (const parcial of copia.frequenciasParciais ?? []) {
      if (feriadosAtuais.has(parcial.dia)) {
        resultado.conflitos += 1;
        continue;
      }
      if (
        !idsAlunos.has(parcial.alunoId) ||
        !idsTurmas.has(parcial.turmaId) ||
        (parcial.justificativa && !codigosDeJustificativa.has(parcial.justificativa))
      ) {
        resultado.conflitos += 1;
        continue;
      }
      const diaRepositorio = new Date(`${parcial.dia}T12:00:00Z`);
      const usuarioExistente = (id: string | null | undefined) =>
        id && idsUsuarios.has(id) ? id : null;
      const data = {
        ...parcial,
        dia: diaRepositorio,
        turno: parcial.turno ?? null,
        justificativa: parcial.justificativa ?? null,
        observacao: parcial.observacao ?? null,
        registradoSeducEm: parcial.registradoSeducEm ? new Date(parcial.registradoSeducEm) : null,
        registradoSeducPorId: usuarioExistente(parcial.registradoSeducPorId),
        registradoSeducPorNome: parcial.registradoSeducPorNome ?? null,
        criadoPorId: usuarioExistente(parcial.criadoPorId),
        atualizadoPorId: usuarioExistente(parcial.atualizadoPorId),
        ...(parcial.criadoEm ? { criadoEm: new Date(parcial.criadoEm) } : {}),
        ...(parcial.atualizadoEm ? { atualizadoEm: new Date(parcial.atualizadoEm) } : {}),
      };
      const existentes = await tx.frequenciaParcial.findMany({
        where: {
          OR: [{ id: parcial.id }, { alunoId: parcial.alunoId, dia: diaRepositorio }],
        },
        take: 2,
      });
      const atual = existentes[0];
      if (atual) {
        const igual =
          existentes.length === 1 &&
          atual.alunoId === data.alunoId &&
          atual.dia.toISOString().slice(0, 10) === parcial.dia &&
          atual.turmaId === data.turmaId &&
          atual.alunoNome === data.alunoNome &&
          atual.turmaNome === data.turmaNome &&
          atual.tipo === data.tipo &&
          (atual.justificativa ?? null) === data.justificativa &&
          atual.turno === data.turno &&
          atual.aulas.join(",") === data.aulas.join(",") &&
          atual.observacao === data.observacao &&
          atual.registradoSeduc === data.registradoSeduc &&
          (atual.registradoSeducEm?.getTime() ?? null) ===
            (data.registradoSeducEm?.getTime() ?? null) &&
          atual.registradoSeducPorId === data.registradoSeducPorId &&
          atual.registradoSeducPorNome === data.registradoSeducPorNome &&
          atual.revisao === data.revisao &&
          atual.criadoPorId === data.criadoPorId &&
          atual.atualizadoPorId === data.atualizadoPorId &&
          (!data.criadoEm || atual.criadoEm.getTime() === new Date(data.criadoEm).getTime()) &&
          (!data.atualizadoEm ||
            atual.atualizadoEm.getTime() === new Date(data.atualizadoEm).getTime());
        if (igual) resultado.identicas += 1;
        else resultado.conflitos += 1;
        continue;
      }
      await tx.frequenciaParcial.create({ data });
      resultado.adicionadas += 1;
    }

    // Saídas
    for (const saida of copia.saidas) {
      const codigo = saida.justificativa ?? null;
      const texto = saida.texto?.trim() ? saida.texto.trim() : null;
      const codigoLiberacao = saida.liberadoPorCodigo ?? null;
      const codigoLiberacaoInvalido =
        codigoLiberacao !== null && !codigosDeLiberacao.has(codigoLiberacao);
      if (
        !idsAlunos.has(saida.alunoId) ||
        codigoLiberacaoInvalido ||
        (codigo !== null && !codigosDeJustificativa.has(codigo)) ||
        (codigo === null && !texto)
      ) {
        resultado.conflitos += 1;
        continue;
      }
      const diaRepositorio = new Date(`${saida.dia}T12:00:00Z`);
      const atual = await tx.saidaAntecipada.findUnique({
        where: { alunoId_dia: { alunoId: saida.alunoId, dia: diaRepositorio } },
        select: {
          id: true,
          momento: true,
          horario: true,
          justificativa: true,
          observacao: true,
          texto: true,
          liberadoPorCodigo: true,
          turmaHistoricaId: true,
          turmaHistoricaNome: true,
          aulasReferencia: true,
          origemReferencia: true,
          assinaturaSeduc: true,
          registradoSeducEm: true,
          registradoSeducPorNome: true,
          revisaoSeduc: true,
        },
      });
      if (atual) {
        const igual =
          (saida.origemReferencia === undefined ||
            ((atual.origemReferencia ?? "DESCONHECIDA") === saida.origemReferencia &&
              (atual.turmaHistoricaId ?? null) === (saida.turmaHistoricaId ?? null) &&
              (atual.turmaHistoricaNome ?? null) === (saida.turmaHistoricaNome ?? null) &&
              JSON.stringify(atual.aulasReferencia ?? null) ===
                JSON.stringify(saida.aulasReferencia ?? null))) &&
          atual.momento === saida.momento &&
          (atual.horario ?? null) === (saida.horario ?? null) &&
          atual.justificativa === codigo &&
          (atual.observacao ?? null) === (saida.observacao ?? null) &&
          (atual.texto ?? null) === texto &&
          (atual.liberadoPorCodigo ?? null) === codigoLiberacao &&
          (saida.revisaoSeduc === undefined ||
            (atual.id === saida.id &&
              atual.revisaoSeduc === saida.revisaoSeduc &&
              atual.assinaturaSeduc === (saida.assinaturaSeduc ?? null) &&
              (atual.registradoSeducEm?.toISOString() ?? null) ===
                (saida.registradoSeducEm ?? null) &&
              atual.registradoSeducPorNome === (saida.registradoSeducPorNome ?? null)));
        if (igual) resultado.identicas += 1;
        else resultado.conflitos += 1;
        continue;
      }
      if (await tx.saidaAntecipada.findUnique({ where: { id: saida.id }, select: { id: true } })) {
        resultado.conflitos += 1;
        continue;
      }
      await tx.saidaAntecipada.create({
        data: {
          id: saida.id,
          turmaHistoricaId: saida.turmaHistoricaId ?? null,
          turmaHistoricaNome: saida.turmaHistoricaNome ?? null,
          origemReferencia: saida.origemReferencia ?? "DESCONHECIDA",
          ...(saida.aulasReferencia ? { aulasReferencia: saida.aulasReferencia } : {}),
          assinaturaSeduc: saida.assinaturaSeduc ?? null,
          registradoSeducEm: saida.registradoSeducEm ? new Date(saida.registradoSeducEm) : null,
          registradoSeducPorNome: saida.registradoSeducPorNome ?? null,
          revisaoSeduc: saida.revisaoSeduc ?? 0,
          alunoId: saida.alunoId,
          dia: diaRepositorio,
          momento: saida.momento,
          horario: saida.horario ?? null,
          justificativa: codigo,
          observacao: saida.observacao ?? null,
          texto,
          liberadoPorId:
            saida.liberadoPorId && idsUsuarios.has(saida.liberadoPorId)
              ? saida.liberadoPorId
              : null,
          liberadoPorCodigo: codigoLiberacao,
          criadoPorId: admin.id,
        },
      });
      resultado.adicionadas += 1;
    }

    // Entradas ausentes em cópias antigas continuam preservadas.
    for (const entrada of copia.entradas ?? []) {
      if (!idsAlunos.has(entrada.alunoId) || !idsTurmas.has(entrada.turmaId)) {
        resultado.conflitos += 1;
        continue;
      }
      const diaRepositorio = new Date(`${entrada.dia}T12:00:00Z`);
      const atual = await tx.entradaAtrasada.findUnique({
        where: { alunoId_dia: { alunoId: entrada.alunoId, dia: diaRepositorio } },
      });
      if (atual) {
        const igual =
          atual.horario === entrada.horario &&
          atual.motivo === entrada.motivo &&
          atual.turmaId === entrada.turmaId &&
          atual.turmaRotulo === entrada.turmaRotulo &&
          atual.registradoPorNome === entrada.registradoPorNome &&
          (atual.momento ?? null) === (entrada.momento ?? null) &&
          (atual.responsavelRegistroCodigo ?? null) ===
            (entrada.responsavelRegistroCodigo ?? null) &&
          (atual.responsavelRegistroNome ?? null) === (entrada.responsavelRegistroNome ?? null);
        if (igual) resultado.identicas += 1;
        else resultado.conflitos += 1;
        continue;
      }
      // O código exportado é preservado. Um código já usado não substitui outro registro.
      if (await tx.entradaAtrasada.findUnique({ where: { id: entrada.id } })) {
        resultado.conflitos += 1;
        continue;
      }
      await tx.entradaAtrasada.create({
        data: { ...entrada, dia: diaRepositorio, criadoPorId: admin.id },
      });
      resultado.adicionadas += 1;
    }
    await auditar(
      tx,
      admin.id,
      "backup.importar",
      `adicionadas:${resultado.adicionadas} identicas:${resultado.identicas} conflitos:${resultado.conflitos}`,
    );
    controleTravaPlanilhaFrequencia()?.conferir();
  });

  return resultado;
}
