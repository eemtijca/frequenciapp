// Trabalho de preparação mensal de uma turma, com a mesma trava da aplicação.
import { z } from "zod";
import { prepararMesDaFrequencia } from "@/application/planilha-mensal";
import type { ContextoDoManipulador } from "@/application/fila-trabalhos";
import { banco } from "@/infra/banco";
import { mesValido } from "@/domain/planilha-mensal";
import type { EstadoTrabalho, ResultadoDoTrabalho } from "@/domain/trabalho";
import { resultadoDeErro } from "./erros";

const ESTADOS_ABERTOS: EstadoTrabalho[] = [
  "PENDENTE",
  "DISPONIVEL",
  "EM_EXECUCAO",
  "AGUARDANDO",
  "CONFERENCIA",
];

const entrada = z
  .object({
    turmaOriginalId: z.string().uuid(),
    mes: z.string().refine(mesValido, "Informe um mês válido."),
    autorId: z.string().uuid(),
  })
  .strict();

export async function executarPlanilhaMensal(
  contexto: ContextoDoManipulador,
): Promise<ResultadoDoTrabalho> {
  const dados = entrada.safeParse(contexto.trabalho.payload);
  if (!dados.success) {
    return {
      situacao: "falhou",
      resultado: "payload_invalido",
      erroCodigo: "payload_invalido",
      erroResumo: "O trabalho de preparação mensal não aceita este conteúdo.",
    };
  }
  const outro = await banco().trabalho.findFirst({
    where: {
      tipo: "PLANILHA_MENSAL_PREPARAR",
      estado: { in: ESTADOS_ABERTOS },
      id: { not: contexto.trabalho.id },
      OR: [
        { criadoEm: { lt: contexto.trabalho.criadoEm } },
        { criadoEm: contexto.trabalho.criadoEm, id: { lt: contexto.trabalho.id } },
      ],
    },
    select: { id: true },
  });
  if (outro) {
    return {
      situacao: "falhou",
      resultado: "preparo_em_andamento",
      erroCodigo: "preparo_em_andamento",
      erroResumo: "Já existe um preparo mensal em andamento.",
    };
  }
  try {
    const resultado = await prepararMesDaFrequencia(
      { id: dados.data.autorId },
      { turmaOriginalId: dados.data.turmaOriginalId, mes: dados.data.mes },
      {
        sinal: contexto.sinal,
        trabalho: {
          id: contexto.trabalho.id,
          reservaId: contexto.trabalho.reservaId,
          reservadoAte: contexto.trabalho.reservadoAte,
        },
      },
    );
    return {
      situacao: "concluido",
      resultado: "preparado",
      detalhes: {
        aba: resultado.aba,
        turmaOriginalId: resultado.turmaOriginalId,
        mes: resultado.mes,
        destino: resultado.destino,
        criada: resultado.criada,
        atualizada: resultado.atualizada,
      },
    };
  } catch (erro) {
    return resultadoDeErro(erro, { incerto: true, resultado: "preparacao_falhou" });
  }
}
