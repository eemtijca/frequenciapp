// Aulas da turma: gestão pela administração e leitura pela coordenação.
import { z } from "zod";
import { Prisma } from "../../generated/prisma/client";
import { banco } from "@/infra/banco";
import { comTransacao } from "@/infra/transacoes";
import { auditar } from "@/infra/auditoria";
import { ErroHttp } from "@/infra/erros";
import { ambiente } from "@/infra/ambiente";
import {
  diaLocal,
  horarioVigente,
  ehHoraValida,
  rotuloDeTurma,
  type Horario,
} from "@/domain/frequencia";
import { paraHorario, vigenciaNaData } from "@/application/horario-do-banco";
import { mesclarDisciplinas } from "@/domain/horarios-semanais";
import {
  disciplinasCorrespondemAosDias,
  esquemaDisciplinas,
} from "@/application/esquema-disciplinas";

const horarioBase = z.object({
  ordem: z
    .number()
    .int("A ordem deve ser um número inteiro.")
    .min(1, "A ordem deve ser ao menos 1.")
    .max(99, "A ordem deve ser no máximo 99."),
  inicio: z.string().refine(ehHoraValida, "Horário de início inválido."),
  fim: z.string().refine(ehHoraValida, "Horário de fim inválido."),
  diasSemana: z
    .array(
      z
        .number()
        .int()
        .min(1, "Dia inválido.")
        .max(7, "Dia inválido.")
        .refine((dia) => dia !== 7, "Domingo não tem aula."),
    )
    .min(1, "Escolha ao menos um dia da semana.")
    .refine((dias) => new Set(dias).size === dias.length, "Há dias repetidos na lista."),
  ativo: z.boolean().default(true),
  disciplinas: esquemaDisciplinas.optional(),
});

export const esquemaCriarHorario = horarioBase
  .extend({ turmaId: z.string().uuid("Turma inválida.") })
  .refine((dados) => disciplinasCorrespondemAosDias(dados.disciplinas, dados.diasSemana), {
    message: "A disciplina deve corresponder a um dia selecionado.",
    path: ["disciplinas"],
  });

export const esquemaAtualizarHorario = horarioBase
  .partial()
  .extend({ ativo: z.boolean().optional() })
  .refine((dados) => Object.values(dados).some((valor) => valor !== undefined), {
    message: "Nada a atualizar.",
  });

export const esquemaCopiarHorarios = z
  .object(
    {
      turmaOrigemId: z
        .string("Informe a turma de origem.")
        .uuid("Turma de origem inválida.")
        .transform((id) => id.toLowerCase()),
      turmaDestinoId: z
        .string("Informe a turma de destino.")
        .uuid("Turma de destino inválida.")
        .transform((id) => id.toLowerCase()),
    },
    { error: "Informe as turmas de origem e destino." },
  )
  .refine((dados) => dados.turmaOrigemId !== dados.turmaDestinoId, {
    message: "Escolha uma turma de destino diferente da origem.",
    path: ["turmaDestinoId"],
  });

async function rotuloDaTurma(turmaId: string): Promise<string> {
  const turma = await banco().turma.findUnique({
    where: { id: turmaId },
    include: { serie: { select: { nome: true } } },
  });
  return turma ? rotuloDeTurma(turma.serie.nome, turma.nome) : turmaId;
}

function hoje() {
  return diaLocal(new Date(), ambiente.fuso);
}

const INICIO_ABERTO = new Date("0001-01-01T00:00:00Z");

// Uma aula incluída manualmente acompanha os limites da grade atual, mesmo
// se a última aula dela já foi excluída ou a próxima versão está agendada.
// Sem versão vigente na data, começa nela para não reaparecer no histórico.
async function limitesDaGrade(tx: Prisma.TransactionClient, turmaId: string, data: Date) {
  const versoes = await tx.horario.findMany({
    where: { turmaId },
    select: { vigenteDesde: true, vigenteAte: true },
  });
  if (versoes.length === 0) return {};
  const inicioDe = (versao: { vigenteDesde?: Date | null }) => versao.vigenteDesde ?? INICIO_ABERTO;
  const ativas = versoes.filter((versao) => {
    const inicio = inicioDe(versao);
    return inicio <= data && (!versao.vigenteAte || versao.vigenteAte > data);
  });
  if (ativas.length > 0) {
    let vigenteDesde = INICIO_ABERTO;
    let vigenteAte: Date | undefined;
    for (const versao of ativas) {
      const inicio = inicioDe(versao);
      if (inicio > vigenteDesde) vigenteDesde = inicio;
      if (versao.vigenteAte && (!vigenteAte || versao.vigenteAte < vigenteAte)) {
        vigenteAte = versao.vigenteAte;
      }
    }
    return { vigenteDesde, vigenteAte };
  }
  const proxima = versoes
    .map((versao) => inicioDe(versao))
    .filter((inicio) => inicio > data)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  return { vigenteDesde: data, ...(proxima ? { vigenteAte: proxima } : {}) };
}

/** Aulas de uma turma, na ordem de exibição. */
export async function listarHorariosDaTurma(turmaId: string): Promise<Horario[]> {
  const linhas = await banco().horario.findMany({
    where: { turmaId, ...vigenciaNaData(new Date(`${hoje()}T12:00:00Z`)) },
    orderBy: { ordem: "asc" },
  });
  return linhas.map(paraHorario);
}

/** Copia a grade completa entre turmas sem substituir aulas ou alterar o histórico. */
export async function copiarHorarios(admin: { id: string }, entrada: unknown): Promise<Horario[]> {
  const dados = esquemaCopiarHorarios.safeParse(entrada);
  if (!dados.success) {
    throw new ErroHttp(dados.error.issues[0]?.message ?? "Dados inválidos.", 400);
  }

  const linhas = await comTransacao(async (tx) => {
    const { turmaOrigemId, turmaDestinoId } = dados.data;
    const turmas = await tx.turma.findMany({
      where: { id: { in: [turmaOrigemId, turmaDestinoId] } },
      include: { serie: { select: { nome: true } } },
    });
    const origem = turmas.find((turma) => turma.id === turmaOrigemId);
    if (!origem) throw new ErroHttp("Turma de origem não encontrada.", 404);
    const destino = turmas.find((turma) => turma.id === turmaDestinoId);
    if (!destino) throw new ErroHttp("Turma de destino não encontrada.", 404);

    const data = new Date(`${hoje()}T12:00:00Z`);
    const aulas = await tx.horario.findMany({
      where: { turmaId: turmaOrigemId, ...vigenciaNaData(data) },
      orderBy: { ordem: "asc" },
    });
    if (aulas.length === 0) {
      throw new ErroHttp("A turma de origem não tem aulas para copiar.", 400);
    }
    const conflito = await tx.horario.findFirst({
      where: {
        turmaId: turmaDestinoId,
        ...vigenciaNaData(data),
        ordem: { in: aulas.map((aula) => aula.ordem) },
      },
      select: { ordem: true },
      orderBy: { ordem: "asc" },
    });
    if (conflito) {
      throw new ErroHttp(
        `A turma de destino já tem a aula ${conflito.ordem}. Nenhuma aula foi copiada.`,
        409,
      );
    }

    const limites = await limitesDaGrade(tx, turmaDestinoId, data);
    const copiadas = await tx.horario.createManyAndReturn({
      data: aulas.map((aula) => ({
        turmaId: turmaDestinoId,
        ...limites,
        ordem: aula.ordem,
        inicio: aula.inicio,
        fim: aula.fim,
        diasSemana: aula.diasSemana,
        disciplinas: aula.disciplinas === null ? Prisma.JsonNull : aula.disciplinas,
        ativo: aula.ativo,
      })),
    });
    // A cópia só é confirmada se a trilha de auditoria também for gravada.
    await tx.auditoria.create({
      data: {
        usuarioId: admin.id,
        acao: "horario.copiar",
        alvo: `${rotuloDeTurma(origem.serie.nome, origem.nome)} para ${rotuloDeTurma(destino.serie.nome, destino.nome)}: ${copiadas.length} aulas`,
      },
    });
    return copiadas.sort((a, b) => a.ordem - b.ordem);
  });
  return linhas.map(paraHorario);
}

/** Cria uma aula em uma turma. */
export async function criarHorario(admin: { id: string }, entrada: unknown): Promise<Horario> {
  const dados = esquemaCriarHorario.safeParse(entrada);
  if (!dados.success) {
    throw new ErroHttp(dados.error.issues[0]?.message ?? "Dados inválidos.", 400);
  }
  if (dados.data.inicio >= dados.data.fim) {
    throw new ErroHttp("O horário de fim deve ser posterior ao de início.", 400);
  }
  const turma = await banco().turma.findUnique({ where: { id: dados.data.turmaId } });
  if (!turma) throw new ErroHttp("Turma não encontrada.", 404);
  const linha = await comTransacao(async (tx) => {
    const data = new Date(`${hoje()}T12:00:00Z`);
    const repetida = await tx.horario.findFirst({
      where: { turmaId: dados.data.turmaId, ordem: dados.data.ordem, ...vigenciaNaData(data) },
    });
    if (repetida) throw new ErroHttp("Já existe uma aula com esta ordem nesta turma.", 409);
    const criada = await tx.horario.create({
      data: {
        turmaId: dados.data.turmaId,
        ...(await limitesDaGrade(tx, dados.data.turmaId, data)),
        ordem: dados.data.ordem,
        inicio: dados.data.inicio,
        fim: dados.data.fim,
        diasSemana: dados.data.diasSemana,
        disciplinas: mesclarDisciplinas({}, dados.data.disciplinas, dados.data.diasSemana),
        ativo: dados.data.ativo,
      },
    });
    await auditar(
      tx,
      admin.id,
      "horario.criar",
      `aula ${criada.ordem} de ${await rotuloDaTurma(dados.data.turmaId)}`,
    );
    return criada;
  });
  return paraHorario(linha);
}

/** Atualiza a aula e suas disciplinas sem substituir nomes de dias omitidos. */
export async function atualizarHorario(
  admin: { id: string },
  id: string,
  entrada: unknown,
): Promise<Horario> {
  const dados = esquemaAtualizarHorario.safeParse(entrada);
  if (!dados.success) {
    throw new ErroHttp(dados.error.issues[0]?.message ?? "Dados inválidos.", 400);
  }
  const linha = await comTransacao(async (tx) => {
    const existente = await tx.horario.findUnique({ where: { id } });
    if (!existente) throw new ErroHttp("Aula não encontrada.", 404);
    const dia = hoje();
    if (!horarioVigente(paraHorario(existente), dia)) {
      throw new ErroHttp("Essa aula pertence a outra versão da grade. Atualize a turma.", 409);
    }
    const inicio = dados.data.inicio ?? existente.inicio;
    const fim = dados.data.fim ?? existente.fim;
    if (inicio >= fim) {
      throw new ErroHttp("O horário de fim deve ser posterior ao de início.", 400);
    }
    if (dados.data.ordem !== undefined && dados.data.ordem !== existente.ordem) {
      const repetida = await tx.horario.findFirst({
        where: {
          turmaId: existente.turmaId,
          ordem: dados.data.ordem,
          ...vigenciaNaData(new Date(`${dia}T12:00:00Z`)),
        },
      });
      if (repetida) throw new ErroHttp("Já existe uma aula com esta ordem nesta turma.", 409);
    }
    const diasSemana = dados.data.diasSemana ?? existente.diasSemana;
    if (!disciplinasCorrespondemAosDias(dados.data.disciplinas, diasSemana)) {
      throw new ErroHttp("A disciplina deve corresponder a um dia selecionado.", 400);
    }
    const atualizada = await tx.horario.update({
      where: { id },
      data: {
        ...(dados.data.ordem !== undefined ? { ordem: dados.data.ordem } : {}),
        ...(dados.data.inicio !== undefined ? { inicio: dados.data.inicio } : {}),
        ...(dados.data.fim !== undefined ? { fim: dados.data.fim } : {}),
        ...(dados.data.diasSemana !== undefined ? { diasSemana: dados.data.diasSemana } : {}),
        ...(dados.data.ativo !== undefined ? { ativo: dados.data.ativo } : {}),
        ...(dados.data.disciplinas !== undefined || dados.data.diasSemana !== undefined
          ? {
              disciplinas: mesclarDisciplinas(
                existente.disciplinas,
                dados.data.disciplinas,
                diasSemana,
              ),
            }
          : {}),
      },
    });
    await auditar(
      tx,
      admin.id,
      "horario.atualizar",
      `aula ${atualizada.ordem} de ${await rotuloDaTurma(existente.turmaId)}`,
    );
    return atualizada;
  });
  return paraHorario(linha);
}

/**
 * Exclui uma aula sem faltas registradas. Com histórico, o caminho é
 * desativar: a exclusão é barrada com mensagem orientando.
 */
export async function removerHorario(admin: { id: string }, id: string): Promise<void> {
  await comTransacao(async (tx) => {
    const existente = await tx.horario.findUnique({
      where: { id },
      include: { _count: { select: { faltas: true, aulasChamada: true } } },
    });
    if (!existente) throw new ErroHttp("Aula não encontrada.", 404);
    const dia = hoje();
    if (!horarioVigente(paraHorario(existente), dia)) {
      throw new ErroHttp("Essa aula pertence a outra versão da grade. Atualize a turma.", 409);
    }
    if (existente._count.faltas > 0) {
      throw new ErroHttp(
        "Esta aula já tem faltas registradas e não pode ser excluída. Desative-a para retirá-la das próximas chamadas.",
        409,
      );
    }
    if (existente._count.aulasChamada > 0) {
      throw new ErroHttp(
        "Esta aula integra chamadas salvas e não pode ser excluída. Desative-a para retirá-la das próximas chamadas.",
        409,
      );
    }
    const rotulo = await rotuloDaTurma(existente.turmaId);
    await tx.horario.delete({ where: { id } });
    await auditar(tx, admin.id, "horario.excluir", `aula ${existente.ordem} de ${rotulo}`);
  });
}
