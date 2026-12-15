// A entrada orienta o uso do rascunho na aba e o salvamento com rede.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import { expect, it } from "vitest";
import TelaLogin from "@/components/entrada/tela-login";
import { tema } from "@/theme/tema";

it("distingue o rascunho do salvamento nos textos para celular e desktop", () => {
  const html = renderToStaticMarkup(
    createElement(
      ThemeProvider,
      { theme: tema },
      createElement(TelaLogin, { urlIndiceAgentes: "/llms.txt" }),
    ),
  );
  expect(html.match(/rascunho nesta aba/g)).toHaveLength(2);
  expect(html.match(/Quando a conexão voltar, confira e salve a chamada\./g)).toHaveLength(2);
});
