// Verificação de saúde: confirma que a aplicação responde e que o banco atende.
import { banco } from "@/infra/banco";
import { erroApi, json } from "@/infra/http";
import { executarRotaObservada } from "@/infra/eventos-rota";
import { COMMIT, VERSAO } from "@/infra/versao";

export async function GET(): Promise<Response> {
  return executarRotaObservada(async () => {
    try {
      const cliente = banco();
      await cliente.$queryRaw`select 1`;
      return json({ ok: true, versao: VERSAO, commit: COMMIT });
    } catch {
      return erroApi("O banco de dados não respondeu. Tente novamente em instantes.", 503);
    }
  });
}
