// Invólucro de evento para rotas que não usam executarRota nem métricas HTTP.
import { headers } from "next/headers";
import {
  diagnosticarErro,
  diagnosticoDeResposta,
  emitirEventoDeAcesso,
  type DiagnosticoDaFalha,
} from "@/infra/eventos-api";
import { normalizarIdRequisicao } from "@/infra/id-requisicao";
import { metodoDeMetrica, rotaDeMetrica } from "@/infra/metricas-rota";

const ROTA_DESCONHECIDA = "desconhecida";

async function contextoDaRequisicao(): Promise<{
  method: string;
  route: string;
  requestId: string;
}> {
  try {
    const cabecalhos = await headers();
    const rota = cabecalhos.get("x-frequenciapp-rota");
    return {
      method: metodoDeMetrica(cabecalhos.get("x-frequenciapp-metodo")),
      route: rota ? rotaDeMetrica(rota) : ROTA_DESCONHECIDA,
      requestId: normalizarIdRequisicao(cabecalhos.get("x-request-id")),
    };
  } catch {
    return {
      method: metodoDeMetrica(undefined),
      route: ROTA_DESCONHECIDA,
      requestId: normalizarIdRequisicao(undefined),
    };
  }
}

/** Emite o evento sem alterar resposta, tradução de erro ou métricas Prometheus. */
export async function executarRotaObservada(
  manipulador: () => Promise<Response>,
): Promise<Response> {
  const contexto = await contextoDaRequisicao();
  const inicio = performance.now();
  let status = 500;
  let falha: DiagnosticoDaFalha | undefined;
  try {
    const resposta = await manipulador();
    status = resposta.status;
    falha = diagnosticoDeResposta(status);
    return resposta;
  } catch (erro) {
    falha = diagnosticarErro(erro, 500);
    throw erro;
  } finally {
    const duracaoSegundos = (performance.now() - inicio) / 1000;
    try {
      emitirEventoDeAcesso({
        origem: "aplicacao",
        requestId: contexto.requestId,
        metodo: contexto.method,
        rota: contexto.route,
        status,
        duracaoSegundos,
        falha,
      });
    } catch {
      // O evento é acessório e nunca muda a resposta.
    }
  }
}
