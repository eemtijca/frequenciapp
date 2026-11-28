// Encerra uma conferência de trabalho por decisão explícita da administração.
import { z } from "zod";
import { resolverTrabalho } from "@/application/fila-trabalhos";
import {
  corpoJson,
  ehUuid,
  erroApi,
  executarRota,
  exigirAdmin,
  json,
  origemPermitida,
} from "@/infra/http";

export const dynamic = "force-dynamic";

const entrada = z
  .object({
    resultado: z.enum(["aplicado", "indeterminado", "nao_aplicado"]),
    evidencia: z.string().trim().max(300).optional(),
  })
  .strict();

interface Contexto {
  params: Promise<{ id: string }>;
}

export async function POST(requisicao: Request, contexto: Contexto): Promise<Response> {
  return executarRota(async () => {
    if (!origemPermitida(requisicao)) return erroApi("Origem não permitida.", 403);
    const sessao = await exigirAdmin();
    if (!sessao.ok) return sessao.resposta;
    const { id } = await contexto.params;
    if (!ehUuid(id)) return erroApi("Trabalho inválido.", 400);
    const dados = entrada.safeParse(await corpoJson(requisicao));
    if (!dados.success) return erroApi("Informe o resultado da conferência.", 400);
    const resolvido = await resolverTrabalho(id, sessao.usuario.id, dados.data);
    return json({ ok: true, estado: resolvido.estado });
  });
}
