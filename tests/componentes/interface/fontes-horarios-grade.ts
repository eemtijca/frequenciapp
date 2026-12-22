// Reproduz nas fixtures de Horários e Grade as fontes do layout raiz, sem rede externa.
import { join } from "node:path";
import type { Page } from "@playwright/test";

export async function carregarFontesDaInterface(pagina: Page, url: string) {
  const diretorio = process.env.FONTES_HORARIOS_GRADE;
  const fontes = [
    ["instrument", "InstrumentQA", "400 700", "sans-serif"],
    ["wix", "WixQA", "600 700", "sans-serif"],
    ["red-hat-mono", "RedHatMonoQA", "500", "monospace"],
  ] as const;
  if (diretorio) {
    for (const [arquivo] of fontes) {
      await pagina.route(new URL(`/fonte-qa-${arquivo}.woff2`, url).href, (rota) =>
        rota.fulfill({ path: join(diretorio, `${arquivo}.woff2`), contentType: "font/woff2" }),
      );
    }
  }
  await pagina.goto(url);
  await pagina.evaluate(
    async ({ locais, fontes }) => {
      for (const [arquivo, nome, peso, alternativa] of fontes) {
        document.documentElement.style.setProperty(
          `--font-${arquivo}`,
          locais ? nome : alternativa,
        );
        if (locais) {
          const fonte = new FontFace(nome, `url('/fonte-qa-${arquivo}.woff2')`, { weight: peso });
          document.fonts.add(await fonte.load());
        }
      }
      await document.fonts.ready;
    },
    { locais: Boolean(diretorio), fontes },
  );
}
