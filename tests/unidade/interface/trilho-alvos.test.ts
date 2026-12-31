// Área clicável dos destinos do menu lateral, em cada tipo de opção.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import { expect, it } from "vitest";
import { OpcaoMenu } from "@/components/layout/menu-lateral";
import { tema } from "@/theme/tema";

const acao = () => {};

it.each([
  ["destino", { rotulo: "Painel", icone: "dashboard", abre: { destino: { visao: "painel" } } }],
  ["nível", { rotulo: "Gestão", icone: "settings", abre: { nivel: "gestao" } }],
  [
    "destino com rascunho",
    {
      rotulo: "Horários",
      icone: "calendar_month",
      pendente: true,
      abre: { destino: { visao: "horarios" } },
    },
  ],
  ["nova aba", { rotulo: "FrequenciBI", icone: "trending_up", abre: { href: "/bi" } }],
] as const)("oferece 48 px na opção de menu: %s", (_nome, opcao) => {
  const html = renderToStaticMarkup(
    createElement(
      ThemeProvider,
      { theme: tema },
      createElement(OpcaoMenu, { opcao, onNivel: acao, onEscolher: acao }),
    ),
  );
  const classe = html.match(/<(?:button|a)[^>]+class="[^"]*\b(css-[\w-]+)"/)?.[1];
  expect(classe).toBeDefined();
  const estilo = html.split(`.${classe}{`)[1]?.split("}")[0];
  expect(estilo).toMatch(/min-height:48px/);
});
