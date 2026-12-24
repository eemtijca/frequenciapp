// Calendário anual de período letivo e feriados, com bloqueio transacional de chamadas e auditoria.
import { z } from "zod";
import { Prisma } from "../../generated/prisma/client";
import {
  bloqueioDoPeriodo,
  ehAnoLetivoValido,
  type Feriado,
  type PeriodoLetivo,
} from "@/domain/calendario-letivo";
import { ehDiaValido } from "@/domain/frequencia";
import { banco, objetoDoBanco } from "@/infra/banco";
import { comTransacao } from "@/infra/transacoes";
import { auditar } from "@/infra/auditoria";
import { ehDuplicidade, ErroHttp } from "@/infra/erros";
import {
  comTravaPlanilhaFrequencia,
  controleTravaPlanilhaFrequencia,
} from "@/infra/trava-planilha-frequencia";

type Cliente = Prisma.TransactionClient | ReturnType<typeof banco>;

const diaDoCalendario = z
  .string("Informe a data do feriado.")
  .refine(ehDiaValido, "Data inválida.")
  .refine(
    (dia) => ehAnoLetivoValido(Number(dia.slice(0, 4))),
    "Informe uma data entre 1900 e 2199.",
  );

export const esquemaCriarFeriado = z
  .object({
    dia: diaDoCalendario,
    nome: z
      .string("Informe o nome do feriado.")
      .trim()
      .min(1, "Informe o nome do feriado.")
      .max(120, "O nome deve ter no máximo 120 caracteres."),
  })
  .strict();

const CAMPOS = { dia: true, nome: true } as const;

function apresentar(linha: { dia: Date; nome: string }): Feriado {
  return { dia: linha.dia.toISOString().slice(0, 10), nome: linha.nome };
}

/** Valida o ano recebido por consulta; a ausência permite ler todos os anos. */
export function anoDoCalendario(entrada: string | null): number | undefined {
  if (entrada === null) return undefined;
  const ano = Number(entrada);
  if (!/^\d{4}$/.test(entrada) || !ehAnoLetivoValido(ano)) {
    throw new ErroHttp("Informe um ano entre 1900 e 2199.", 400);
  }
  return ano;
}

/** Lista o calendário em ordem de data, opcionalmente limitado a um ano. */
export async function listarFeriados(ano?: number): Promise<Feriado[]> {
  if (ano !== undefined && !ehAnoLetivoValido(ano)) {
    throw new ErroHttp("Informe um ano entre 1900 e 2199.", 400);
  }
  const linhas = await banco().feriado.findMany({
    ...(ano !== undefined
      ? {
          where: {
            dia: {
              gte: new Date(`${ano}-01-01T12:00:00Z`),
              lte: new Date(`${ano}-12-31T12:00:00Z`),
            },
          },
        }
      : {}),
    select: CAMPOS,
    orderBy: { dia: "asc" },
  });
  return linhas.map(apresentar);
}

/** Consulta a data no banco; o cliente transacional permite proteger uma gravação. */
export async function feriadoDoDia(dia: string, tx: Cliente = banco()): Promise<Feriado | null> {
  if (!ehDiaValido(dia)) throw new ErroHttp("Data inválida.", 400);
  const linha = await tx.feriado.findUnique({
    where: { dia: new Date(`${dia}T12:00:00Z`) },
    select: CAMPOS,
  });
  return linha ? apresentar(linha) : null;
}

/**
 * Trava a tabela de feriados como primeira instrução da transação. Quem grava
 * feriados lê as chamadas da data, e quem salva chamada lê o feriado: os dois
 * lados formam um par que o SERIALIZABLE sozinho deixou passar em corridas.
 * Em SERIALIZABLE o snapshot nasce na primeira consulta, e LOCK TABLE não é
 * consulta; quem espera a trava lê depois o que o outro já gravou.
 *
 * - `SHARE`: salvamentos de chamada; não esperam uns pelos outros.
 * - `SHARE ROW EXCLUSIVE`: quem grava feriados; exclui os salvamentos e a si mesmo.
 *
 * Sempre antes de qualquer outra trava, para a ordem fixa evitar impasse.
 */
export async function travarCalendario(
  tx: Prisma.TransactionClient,
  modo: "SHARE" | "SHARE ROW EXCLUSIVE",
): Promise<void> {
  await tx.$executeRaw`LOCK TABLE ${objetoDoBanco("feriados")} IN ${Prisma.raw(modo)} MODE`;
}

/**
 * Recusa uma chamada em feriado dentro da mesma transação do salvamento. Deve
 * ser a primeira instrução da transação: trava o calendário antes de ler.
 */
export async function exigirDiaLetivo(dia: string, tx: Prisma.TransactionClient): Promise<void> {
  await travarCalendario(tx, "SHARE");
  if (await feriadoDoDia(dia, tx)) {
    throw new ErroHttp(
      "Esta data é feriado. Remova o feriado na Gestão para registrar chamadas.",
      400,
    );
  }
}

/** Cria um feriado sem ocultar ou apagar chamadas já salvas naquela data. */
export async function criarFeriado(admin: { id: string }, entrada: unknown): Promise<Feriado> {
  const dados = esquemaCriarFeriado.safeParse(entrada);
  if (!dados.success) {
    throw new ErroHttp(dados.error.issues[0]?.message ?? "Dados inválidos.", 400);
  }
  const dia = new Date(`${dados.data.dia}T12:00:00Z`);
  try {
    return await comTravaPlanilhaFrequencia(() =>
      comTransacao(async (tx) => {
        await travarCalendario(tx, "SHARE ROW EXCLUSIVE");
        if (await tx.feriado.findUnique({ where: { dia }, select: { dia: true } })) {
          throw new ErroHttp("Já existe um feriado nesta data.", 409);
        }
        const [chamada, parcial] = await Promise.all([
          tx.frequencia.findFirst({ where: { dia }, select: { id: true } }),
          tx.frequenciaParcial.findFirst({ where: { dia }, select: { id: true } }),
        ]);
        if (chamada || parcial) {
          throw new ErroHttp("Esta data já tem frequência salva e não pode virar feriado.", 409);
        }
        controleTravaPlanilhaFrequencia()?.conferir();
        const criada = await tx.feriado.create({
          data: { dia, nome: dados.data.nome, criadoPorId: admin.id },
          select: CAMPOS,
        });
        await auditar(tx, admin.id, "feriado.criar", `feriado:${dados.data.dia}`);
        controleTravaPlanilhaFrequencia()?.conferir();
        return apresentar(criada);
      }),
    );
  } catch (erro) {
    if (ehDuplicidade(erro)) throw new ErroHttp("Já existe um feriado nesta data.", 409);
    throw erro;
  }
}

/** Remove apenas o feriado, sem modificar chamadas, aulas ou a grade semanal. */
export async function removerFeriado(admin: { id: string }, entrada: string): Promise<void> {
  const dados = diaDoCalendario.safeParse(entrada);
  if (!dados.success) throw new ErroHttp(dados.error.issues[0]?.message ?? "Data inválida.", 400);
  const dia = new Date(`${dados.data}T12:00:00Z`);
  await comTravaPlanilhaFrequencia(() =>
    comTransacao(async (tx) => {
      await travarCalendario(tx, "SHARE ROW EXCLUSIVE");
      if (!(await tx.feriado.findUnique({ where: { dia }, select: { dia: true } }))) {
        throw new ErroHttp("Feriado não encontrado.", 404);
      }
      controleTravaPlanilhaFrequencia()?.conferir();
      await tx.feriado.delete({ where: { dia } });
      await auditar(tx, admin.id, "feriado.excluir", `feriado:${dados.data}`);
      controleTravaPlanilhaFrequencia()?.conferir();
    }),
  );
}

export const esquemaPeriodoLetivo = z
  .object({
    ano: z.number().int().refine(ehAnoLetivoValido, "Informe um ano entre 1900 e 2199."),
    inicio: z.string().refine(ehDiaValido, "Data inicial inválida."),
    fim: z.string().refine(ehDiaValido, "Data final inválida."),
  })
  .strict()
  .refine(
    ({ ano, inicio, fim }) => inicio.startsWith(`${ano}-`) && fim.startsWith(`${ano}-`),
    "O período letivo deve começar e terminar no próprio ano.",
  )
  .refine(
    ({ inicio, fim }) => inicio <= fim,
    "O último dia letivo deve ser igual ou posterior ao primeiro.",
  );

const esquemaPeriodosLetivos = z
  .array(esquemaPeriodoLetivo)
  .max(300)
  .refine(
    (itens) => new Set(itens.map((item) => item.ano)).size === itens.length,
    "Informe um único período letivo por ano.",
  );

const paraData = (dia: string) => new Date(`${dia}T12:00:00Z`);

/** Lista os períodos letivos em ordem de ano. */
export async function listarPeriodosLetivos(tx: Cliente = banco()): Promise<PeriodoLetivo[]> {
  const linhas = await tx.periodoLetivo.findMany({
    select: { ano: true, inicio: true, fim: true },
    orderBy: { ano: "asc" },
  });
  return linhas.map((linha) => ({
    ano: linha.ano,
    inicio: linha.inicio.toISOString().slice(0, 10),
    fim: linha.fim.toISOString().slice(0, 10),
  }));
}

/** Indica se a data está fora do período letivo cadastrado. */
export async function foraDoPeriodoLetivo(dia: string): Promise<boolean> {
  return bloqueioDoPeriodo(await listarPeriodosLetivos(), dia) !== null;
}

/**
 * Recusa um registro novo fora do período letivo. Chamar dentro da transação do
 * salvamento, depois de `exigirDiaLetivo` ou `travarCalendario`, e somente
 * quando ainda não há registro: correções do histórico continuam aceitas.
 */
export async function exigirPeriodoLetivo(
  dia: string,
  tx: Prisma.TransactionClient,
): Promise<void> {
  const motivo = bloqueioDoPeriodo(await listarPeriodosLetivos(tx), dia);
  if (motivo) {
    throw new ErroHttp(`${motivo} Ajuste o calendário letivo na Gestão.`, 400);
  }
}

/** Substitui o conjunto de períodos letivos, sem tocar em registros salvos. */
export async function definirPeriodosLetivos(
  admin: { id: string },
  entrada: unknown,
): Promise<PeriodoLetivo[]> {
  const dados = esquemaPeriodosLetivos.safeParse(entrada);
  if (!dados.success) {
    throw new ErroHttp(dados.error.issues[0]?.message ?? "Dados inválidos.", 400);
  }
  return comTransacao(async (tx) => {
    // A mesma trava dos feriados: nenhum salvamento corre junto com a mudança.
    await travarCalendario(tx, "SHARE ROW EXCLUSIVE");
    const atuais = await listarPeriodosLetivos(tx);
    for (const { ano, inicio, fim } of dados.data) {
      const atual = atuais.find((item) => item.ano === ano);
      if (atual?.inicio === inicio && atual.fim === fim) continue;
      const datas = { inicio: paraData(inicio), fim: paraData(fim) };
      await tx.periodoLetivo.upsert({
        where: { ano },
        update: datas,
        create: { ano, ...datas },
      });
      await auditar(tx, admin.id, "periodoLetivo.salvar", `periodo:${ano}:${inicio}:${fim}`);
    }
    for (const { ano } of atuais) {
      if (dados.data.some((item) => item.ano === ano)) continue;
      await tx.periodoLetivo.delete({ where: { ano } });
      await auditar(tx, admin.id, "periodoLetivo.excluir", `periodo:${ano}`);
    }
    return listarPeriodosLetivos(tx);
  });
}
