// Especificação OpenAPI 3.1 publicada pela aplicação.
import especificacao from "../../../../../docs/openapi.json";
import { executarRotaObservada } from "@/infra/eventos-rota";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return executarRotaObservada(async () => {
    return Response.json(especificacao, {
      headers: { "Cache-Control": "private, no-store" },
    });
  });
}
