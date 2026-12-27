// Consulta uma aba de respostas pelo identificador da Sheets API, mesmo após renomeação.
import { z } from "zod";
import { ErroHttp } from "@/infra/erros";
import { emFilaDeLeituraGoogle } from "./planilhas-limites";

const valoresGoogle = z.object({
  spreadsheetId: z.string(),
  valueRanges: z
    .array(
      z.object({
        dataFilters: z.array(z.object({ gridRange: z.object({ sheetId: z.int() }) })).length(1),
        valueRange: z.object({ values: z.array(z.array(z.unknown()).max(200)).optional() }),
      }),
    )
    .length(1),
});

// Ler a aba inteira detecta também duplicatas depois de linhas vazias. O limite
// é sobre os bytes já descomprimidos, mesmo sem Content-Length na resposta.
async function dadosLimitados(resposta: Response): Promise<unknown> {
  const leitor = resposta.body?.getReader();
  if (!leitor) return null;
  const decodificador = new TextDecoder();
  let bytes = 0;
  let texto = "";
  try {
    for (;;) {
      const parte = await leitor.read();
      if (parte.done) break;
      bytes += parte.value.byteLength;
      if (bytes > 4 * 1024 * 1024) {
        await leitor.cancel().catch(() => undefined);
        throw new ErroHttp(
          "A aba de respostas excede 4 MB. Reduza a planilha antes de importar.",
          413,
        );
      }
      texto += decodificador.decode(parte.value, { stream: true });
    }
    return JSON.parse(texto + decodificador.decode()) as unknown;
  } finally {
    leitor.releaseLock();
  }
}

export async function lerAbaFormulario(
  id: string,
  abaId: number,
  acesso: string,
  apenasCabecalho = false,
): Promise<unknown[][]> {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}/values:batchGetByDataFilter`;
  const gridRange = { sheetId: abaId, ...(apenasCabecalho ? { endRowIndex: 1 } : {}) };
  try {
    const resposta = await emFilaDeLeituraGoogle(() =>
      fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${acesso}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          dataFilters: [{ gridRange }],
          majorDimension: "ROWS",
          // Uma fórmula não pode se passar por uma resposta literal do docente.
          valueRenderOption: "FORMULA",
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      }),
    );
    if ([400, 401, 403, 404].includes(resposta.status))
      throw new ErroHttp(
        "Confira a aba selecionada e o acesso da conta Google ao formulário.",
        409,
      );
    if (!resposta.ok)
      throw new ErroHttp("O Google não conseguiu ler as respostas. Tente novamente.", 502);
    const dados = valoresGoogle.safeParse(await dadosLimitados(resposta));
    const faixa = dados.success ? dados.data.valueRanges[0] : undefined;
    if (
      !dados.success ||
      dados.data.spreadsheetId !== id ||
      faixa?.dataFilters[0]?.gridRange.sheetId !== abaId
    )
      throw new ErroHttp("Não foi possível confirmar a aba do formulário. Confira a seleção.", 502);
    return faixa.valueRange.values ?? [];
  } catch (erro) {
    if (erro instanceof ErroHttp) throw erro;
    throw new ErroHttp("Não foi possível ler as respostas do formulário agora.", 502);
  }
}
