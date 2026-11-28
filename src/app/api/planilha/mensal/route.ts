// Preparo administrativo de uma aba de frequência por turma de origem e mês.
// Usa a mesma linha durável da fila, mas executa inline e devolve o resultado.
import { z } from "zod";
import {
  enfileirarTrabalho,
  executarTrabalhoReservado,
  identificadorDoWorker,
  reservarTrabalhoPorId,
} from "@/application/fila-trabalhos";
import { criarRegistroDeManipuladores } from "@/application/trabalhos/registro";
import { ambiente } from "@/infra/ambiente";
import { comTransacao } from "@/infra/transacoes";
import { mesValido } from "@/domain/planilha-mensal";
import { corpoJson, erroApi, executarRota, exigirAdmin, json, origemPermitida } from "@/infra/http";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const entrada = z.object({
  turmaOriginalId: z.string().uuid(),
  mes: z.string().refine(mesValido, "Informe um mês válido."),
});

const WORKER_ID = identificadorDoWorker();

export async function POST(requisicao: Request): Promise<Response> {
  return executarRota(async () => {
    if (!origemPermitida(requisicao)) return erroApi("Origem não permitida.", 403);
    const sessao = await exigirAdmin();
    if (!sessao.ok) return sessao.resposta;
    if (
      ambiente.fila.tiposHabilitados.length > 0 &&
      !ambiente.fila.tiposHabilitados.includes("PLANILHA_MENSAL_PREPARAR")
    )
      return erroApi("A preparação mensal não está liberada na fila.", 409);
    const dados = entrada.safeParse(await corpoJson(requisicao));
    if (!dados.success) return erroApi("Informe a turma e o mês da preparação.", 400);

    const enfileirado = await comTransacao((tx) =>
      enfileirarTrabalho(tx, {
        tipo: "PLANILHA_MENSAL_PREPARAR",
        payload: {
          turmaOriginalId: dados.data.turmaOriginalId,
          mes: dados.data.mes,
          autorId: sessao.usuario.id,
        },
        origem: "admin",
        autorId: sessao.usuario.id,
      }),
    );
    if (enfileirado.existente)
      return erroApi(
        "Já existe um preparo mensal em andamento. Aguarde a conclusão ou resolva a conferência.",
        409,
        { trabalhoId: enfileirado.id, estado: enfileirado.estado },
      );

    const trabalho = await reservarTrabalhoPorId(enfileirado.id, WORKER_ID);
    if (!trabalho)
      return erroApi("O preparo saiu da fila antes de iniciar.", 409, {
        trabalhoId: enfileirado.id,
      });

    const { desfecho, finalizado } = await executarTrabalhoReservado(
      trabalho,
      criarRegistroDeManipuladores(),
      {
        workerId: WORKER_ID,
        timeoutMs: ambiente.fila.workerTimeout * 1_000,
        semRetentativa: true,
      },
    );
    if (!finalizado)
      return erroApi("O preparo perdeu a reserva antes de finalizar.", 409, {
        trabalhoId: enfileirado.id,
      });
    if (desfecho.estado === "CONCLUIDO") {
      return json({
        trabalhoId: enfileirado.id,
        ...(desfecho.detalhes as Record<string, unknown>),
      });
    }
    return erroApi(
      desfecho.erroResumo ??
        (desfecho.estado === "CONFERENCIA"
          ? "A preparação ficou em conferência. Confira a planilha antes de repetir."
          : "Não foi possível preparar a aba. Tente novamente."),
      409,
      {
        trabalhoId: enfileirado.id,
        estado: desfecho.estado,
        ...(desfecho.erroCodigo ? { codigo: desfecho.erroCodigo } : {}),
      },
    );
  });
}
