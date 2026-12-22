// Área clicável dos destinos de Gestão e Relatórios, com e sem selo.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import { expect, it } from "vitest";
import { OpcaoGaveta, VoltarGaveta } from "@/components/gestao/navegacao-gestao";
import { tema } from "@/theme/tema";

const acao = () => {};

it.each([
  ["Gestão sem pendências", createElement(OpcaoGaveta, { rotulo: "Gestão", onEscolher: acao })],
  [
    "Relatórios com contador",
    createElement(OpcaoGaveta, { rotulo: "Relatórios", contador: 3, onEscolher: acao }),
  ],
  [
    "Configurações com indicador de rascunho",
    createElement(OpcaoGaveta, { rotulo: "Configurações", pendente: true, onEscolher: acao }),
  ],
  ["Voltar", createElement(VoltarGaveta, { rotulo: "Voltar", onVoltar: acao })],
] as const)("oferece 48 px no botão: %s", (_nome, controle) => {
  const html = renderToStaticMarkup(createElement(ThemeProvider, { theme: tema }, controle));
  const classe = html.match(/<button[^>]+class="[^"]*\b(css-[\w-]+)"/)?.[1];
  expect(classe).toBeDefined();
  const estilo = html.split(`.${classe}{`)[1]?.split("}")[0];
  expect(estilo).toMatch(/min-height:48px/);
});
