// Leitura e gravação do rascunho semanal pela administração e pela coordenação liberada.
import { lerPlanejamento, salvarPlanejamento } from "@/application/gerador-horarios";
import {
  corpoJsonComLimite,
  erroApi,
  executarRota,
  exigirSessao,
  json,
  origemPermitida,
} from "@/infra/http";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return executarRota(async () => {
    const sessao = await exigirSessao();
    if (!sessao.ok) return sessao.resposta;
    return json(await lerPlanejamento(sessao.usuario));
  });
}

export async function PUT(requisicao: Request): Promise<Response> {
  return executarRota(async () => {
    if (!origemPermitida(requisicao)) return erroApi("Origem não permitida.", 403);
    const sessao = await exigirSessao();
    if (!sessao.ok) return sessao.resposta;
    const dados = await corpoJsonComLimite(requisicao, 1_500_000);
    return json(await salvarPlanejamento(sessao.usuario, dados));
  });
}
