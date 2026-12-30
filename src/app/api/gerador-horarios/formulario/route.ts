// A equipe autorizada vê a origem e a administração escolhe ou remove a aba de respostas.
import {
  consultarFormulario,
  desvincularFormulario,
  listarAbasFormulario,
  vincularFormulario,
} from "@/application/formulario-horarios";
import {
  corpoJson,
  erroApi,
  executarRota,
  exigirAdmin,
  exigirSessao,
  json,
  origemPermitida,
} from "@/infra/http";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return executarRota(async () => {
    const sessao = await exigirSessao();
    if (!sessao.ok) return sessao.resposta;
    return json(await consultarFormulario(sessao.usuario));
  });
}

export async function POST(requisicao: Request): Promise<Response> {
  return executarRota(async () => {
    if (!origemPermitida(requisicao)) return erroApi("Origem não permitida.", 403);
    const sessao = await exigirAdmin();
    if (!sessao.ok) return sessao.resposta;
    return json(await listarAbasFormulario(sessao.usuario, await corpoJson(requisicao)));
  });
}

export async function PUT(requisicao: Request): Promise<Response> {
  return executarRota(async () => {
    if (!origemPermitida(requisicao)) return erroApi("Origem não permitida.", 403);
    const sessao = await exigirAdmin();
    if (!sessao.ok) return sessao.resposta;
    return json(await vincularFormulario(sessao.usuario, await corpoJson(requisicao)));
  });
}

export async function DELETE(requisicao: Request): Promise<Response> {
  return executarRota(async () => {
    if (!origemPermitida(requisicao)) return erroApi("Origem não permitida.", 403);
    const sessao = await exigirAdmin();
    if (!sessao.ok) return sessao.resposta;
    return json(await desvincularFormulario(sessao.usuario));
  });
}
