// Lê a disponibilidade da aba vinculada pela administração para a prévia no rascunho.
import { consultarRespostas } from "@/application/formulario-horarios";
import {
  corpoJson,
  erroApi,
  executarRota,
  exigirSessao,
  json,
  origemPermitida,
} from "@/infra/http";

export const dynamic = "force-dynamic";

export async function POST(requisicao: Request): Promise<Response> {
  return executarRota(async () => {
    if (!origemPermitida(requisicao)) return erroApi("Origem não permitida.", 403);
    const sessao = await exigirSessao();
    if (!sessao.ok) return sessao.resposta;
    return json(await consultarRespostas(sessao.usuario, await corpoJson(requisicao)));
  });
}
