// Configurações de recursos: leitura pela capacidade consultar e escrita pela
// administração, com auditoria na mesma transação.
import { z } from "zod";
import type { Prisma } from "../../generated/prisma/client";
import { banco } from "@/infra/banco";
import { comTransacao } from "@/infra/transacoes";
import { auditar } from "@/infra/auditoria";
import { ErroHttp } from "@/infra/erros";
import { CONFIGURACOES_PADRAO, type Configuracoes } from "@/domain/frequencia";
import {
  normalizarBarraInferior,
  problemaNaBarraInferior,
  type ConfiguracaoBarraInferior,
} from "@/domain/barra-inferior";
import { PAPEIS_DA_EQUIPE, type PapelDaEquipe } from "@/domain/usuarios";
import { listarFeriados, listarPeriodosLetivos } from "@/application/calendario-letivo";
import type { Feriado, PeriodoLetivo } from "@/domain/calendario-letivo";

const ID = "principal";

const listaBotoesBarra = z.array(
  z.string("Destino da barra inferior inválido."),
  "Informe os botões da barra inferior em uma lista.",
);

export const esquemaBarraInferior = z
  .object({
    ADMIN: listaBotoesBarra.optional(),
    COORDENACAO: listaBotoesBarra.optional(),
    SECRETARIA: listaBotoesBarra.optional(),
  })
  .strict()
  .refine((valor) => PAPEIS_DA_EQUIPE.some((papel) => valor[papel] !== undefined), {
    message: "Informe ao menos uma classe de usuário na barra inferior.",
  })
  .superRefine((valor, contexto) => {
    for (const papel of PAPEIS_DA_EQUIPE) {
      const lista = valor[papel];
      if (lista === undefined) continue;
      const problema = problemaNaBarraInferior(papel, lista);
      if (problema) {
        contexto.addIssue({ code: "custom", path: [papel], message: problema });
      }
    }
  });

export const esquemaAtualizarConfiguracoes = z
  .object({
    frequenciaPorAula: z.boolean().optional(),
    saidaAntecipada: z.boolean().optional(),
    provasNaNavegacao: z.boolean().optional(),
    geradorParaCoordenacao: z.boolean().optional(),
    origemNaChamada: z.boolean("Informe se a indicação de origem está ligada.").optional(),
    origemNaChamadaSerieIds: z
      .array(z.uuid("Série inválida."), "Selecione as séries em uma lista.")
      .max(500, "Selecione até 500 séries.")
      .transform((ids) => [...new Set(ids)])
      .optional(),
    origemNaChamadaTurmaIds: z
      .array(z.uuid("Turma inválida."), "Selecione as turmas em uma lista.")
      .max(500, "Selecione até 500 turmas.")
      .transform((ids) => [...new Set(ids)])
      .optional(),
    infrequenciaAtencaoPercentual: z
      .number("Informe o limite de atenção em porcentagem.")
      .int("O limite de atenção deve ser um número inteiro.")
      .min(0, "O limite de atenção deve ficar entre 0 e 100.")
      .max(100, "O limite de atenção deve ficar entre 0 e 100.")
      .optional(),
    infrequenciaCriticaPercentual: z
      .number("Informe o limite crítico em porcentagem.")
      .int("O limite crítico deve ser um número inteiro.")
      .min(0, "O limite crítico deve ficar entre 0 e 100.")
      .max(100, "O limite crítico deve ficar entre 0 e 100.")
      .optional(),
    barraInferior: esquemaBarraInferior.optional(),
    atualizadoEm: z.iso.datetime("Versão inválida.").optional(),
  })
  .refine((dados) => Object.values(dados).some((valor) => valor !== undefined), {
    message: "Nada a atualizar.",
  });

interface LinhaConfiguracao {
  frequenciaPorAula: boolean;
  saidaAntecipada: boolean;
  provasNaNavegacao: boolean;
  geradorParaCoordenacao: boolean;
  origemNaChamada: boolean;
  infrequenciaAtencaoPercentual: number;
  infrequenciaCriticaPercentual: number;
  barraInferior: unknown;
  origemSeries: { serieId: string }[];
  origemTurmas: { turmaId: string }[];
  atualizadoEm: Date;
}

const SELECAO = {
  frequenciaPorAula: true,
  saidaAntecipada: true,
  provasNaNavegacao: true,
  geradorParaCoordenacao: true,
  origemNaChamada: true,
  infrequenciaAtencaoPercentual: true,
  infrequenciaCriticaPercentual: true,
  barraInferior: true,
  origemSeries: { select: { serieId: true }, orderBy: { serieId: "asc" } },
  origemTurmas: { select: { turmaId: true }, orderBy: { turmaId: "asc" } },
  atualizadoEm: true,
} as const;

function paraConfiguracoes(
  linha: LinhaConfiguracao,
  feriados: Feriado[],
  periodosLetivos: PeriodoLetivo[],
): Configuracoes {
  return {
    frequenciaPorAula: linha.frequenciaPorAula,
    saidaAntecipada: linha.saidaAntecipada,
    provasNaNavegacao: linha.provasNaNavegacao,
    geradorParaCoordenacao: linha.geradorParaCoordenacao,
    origemNaChamada: linha.origemNaChamada,
    origemNaChamadaSerieIds: linha.origemSeries.map((item) => item.serieId),
    origemNaChamadaTurmaIds: linha.origemTurmas.map((item) => item.turmaId),
    infrequenciaAtencaoPercentual: linha.infrequenciaAtencaoPercentual,
    infrequenciaCriticaPercentual: linha.infrequenciaCriticaPercentual,
    barraInferior: normalizarBarraInferior(linha.barraInferior),
    feriados,
    periodosLetivos,
    atualizadoEm: linha.atualizadoEm.toISOString(),
  };
}

function mesclarBarraInferior(
  atual: unknown,
  entrada: Partial<Record<PapelDaEquipe, readonly string[]>>,
): ConfiguracaoBarraInferior {
  const base = normalizarBarraInferior(atual);
  const combinada: Record<PapelDaEquipe, readonly string[]> = { ...base };
  for (const papel of PAPEIS_DA_EQUIPE) {
    if (entrada[papel] !== undefined) combinada[papel] = entrada[papel];
  }
  return normalizarBarraInferior(combinada);
}

/** Lê as configurações, criando a linha única com os padrões se preciso. */
export async function lerConfiguracoes(): Promise<Configuracoes> {
  const linha = await banco().configuracao.upsert({
    where: { id: ID },
    update: {},
    create: { id: ID },
    select: SELECAO,
  });
  return paraConfiguracoes(linha, await listarFeriados(), await listarPeriodosLetivos());
}

/** Atualiza os recursos ligados e desligados pela administração. */
export async function atualizarConfiguracoes(
  admin: { id: string },
  entrada: unknown,
): Promise<Configuracoes> {
  const dados = esquemaAtualizarConfiguracoes.safeParse(entrada);
  if (!dados.success) {
    throw new ErroHttp(dados.error.issues[0]?.message ?? "Dados inválidos.", 400);
  }
  const linha = await comTransacao(async (tx) => {
    const serieIds = dados.data.origemNaChamadaSerieIds;
    const turmaIds = dados.data.origemNaChamadaTurmaIds;
    if (
      serieIds &&
      (await tx.serie.count({ where: { id: { in: serieIds } } })) !== serieIds.length
    ) {
      throw new ErroHttp("Uma série selecionada não existe mais. Atualize o cadastro.", 400);
    }
    if (
      turmaIds &&
      (await tx.turma.count({ where: { id: { in: turmaIds } } })) !== turmaIds.length
    ) {
      throw new ErroHttp("Uma turma selecionada não existe mais. Atualize o cadastro.", 400);
    }
    if (
      dados.data.infrequenciaAtencaoPercentual !== undefined ||
      dados.data.infrequenciaCriticaPercentual !== undefined
    ) {
      const atual = await tx.configuracao.findUnique({
        where: { id: ID },
        select: {
          infrequenciaAtencaoPercentual: true,
          infrequenciaCriticaPercentual: true,
        },
      });
      const atencao =
        dados.data.infrequenciaAtencaoPercentual ??
        atual?.infrequenciaAtencaoPercentual ??
        CONFIGURACOES_PADRAO.infrequenciaAtencaoPercentual;
      const critica =
        dados.data.infrequenciaCriticaPercentual ??
        atual?.infrequenciaCriticaPercentual ??
        CONFIGURACOES_PADRAO.infrequenciaCriticaPercentual;
      if (atencao >= critica) {
        throw new ErroHttp("O limite de atenção deve ser menor que o limite crítico.", 400);
      }
    }
    if (dados.data.atualizadoEm) {
      const atual = await tx.configuracao.findUnique({
        where: { id: ID },
        select: { atualizadoEm: true },
      });
      if (atual && atual.atualizadoEm.toISOString() !== dados.data.atualizadoEm) {
        throw new ErroHttp(
          "As configurações foram alteradas em outro acesso. Revise antes de salvar.",
          409,
          "CONFIGURACOES_ALTERADAS",
        );
      }
    }
    let barraInferiorJson: Prisma.InputJsonObject | undefined;
    if (dados.data.barraInferior !== undefined) {
      const atual = await tx.configuracao.findUnique({
        where: { id: ID },
        select: { barraInferior: true },
      });
      const mesclada = mesclarBarraInferior(atual?.barraInferior, dados.data.barraInferior);
      barraInferiorJson = { ...mesclada } as Prisma.InputJsonObject;
    }
    const atualizada = await tx.configuracao.upsert({
      where: { id: ID },
      update: {
        ...(dados.data.frequenciaPorAula !== undefined
          ? { frequenciaPorAula: dados.data.frequenciaPorAula }
          : {}),
        ...(dados.data.saidaAntecipada !== undefined
          ? { saidaAntecipada: dados.data.saidaAntecipada }
          : {}),
        ...(dados.data.provasNaNavegacao !== undefined
          ? { provasNaNavegacao: dados.data.provasNaNavegacao }
          : {}),
        ...(dados.data.geradorParaCoordenacao !== undefined
          ? { geradorParaCoordenacao: dados.data.geradorParaCoordenacao }
          : {}),
        ...(dados.data.origemNaChamada !== undefined
          ? { origemNaChamada: dados.data.origemNaChamada }
          : {}),
        ...(dados.data.infrequenciaAtencaoPercentual !== undefined
          ? { infrequenciaAtencaoPercentual: dados.data.infrequenciaAtencaoPercentual }
          : {}),
        ...(dados.data.infrequenciaCriticaPercentual !== undefined
          ? { infrequenciaCriticaPercentual: dados.data.infrequenciaCriticaPercentual }
          : {}),
        ...(barraInferiorJson !== undefined ? { barraInferior: barraInferiorJson } : {}),
        ...(serieIds !== undefined
          ? { origemSeries: { deleteMany: {}, create: serieIds.map((serieId) => ({ serieId })) } }
          : {}),
        ...(turmaIds !== undefined
          ? { origemTurmas: { deleteMany: {}, create: turmaIds.map((turmaId) => ({ turmaId })) } }
          : {}),
        atualizadoPorId: admin.id,
      },
      create: {
        id: ID,
        frequenciaPorAula: dados.data.frequenciaPorAula ?? CONFIGURACOES_PADRAO.frequenciaPorAula,
        saidaAntecipada: dados.data.saidaAntecipada ?? CONFIGURACOES_PADRAO.saidaAntecipada,
        provasNaNavegacao: dados.data.provasNaNavegacao ?? CONFIGURACOES_PADRAO.provasNaNavegacao,
        geradorParaCoordenacao:
          dados.data.geradorParaCoordenacao ?? CONFIGURACOES_PADRAO.geradorParaCoordenacao,
        origemNaChamada: dados.data.origemNaChamada ?? CONFIGURACOES_PADRAO.origemNaChamada,
        infrequenciaAtencaoPercentual:
          dados.data.infrequenciaAtencaoPercentual ??
          CONFIGURACOES_PADRAO.infrequenciaAtencaoPercentual,
        infrequenciaCriticaPercentual:
          dados.data.infrequenciaCriticaPercentual ??
          CONFIGURACOES_PADRAO.infrequenciaCriticaPercentual,
        ...(barraInferiorJson !== undefined ? { barraInferior: barraInferiorJson } : {}),
        origemSeries: { create: (serieIds ?? []).map((serieId) => ({ serieId })) },
        origemTurmas: { create: (turmaIds ?? []).map((turmaId) => ({ turmaId })) },
        atualizadoPorId: admin.id,
      },
      select: SELECAO,
    });
    await auditar(tx, admin.id, "configuracao.atualizar", `configuracao:${ID}`);
    return atualizada;
  });
  return paraConfiguracoes(linha, await listarFeriados(), await listarPeriodosLetivos());
}
