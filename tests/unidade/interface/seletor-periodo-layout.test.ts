// Gatilho do seletor de período: data curta no campo e completa no nome acessível.
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import { expect, it } from "vitest";
import { tema } from "@/theme/tema";
import { SeletorPeriodo } from "@/components/ui/seletor-periodo";

type Props = ComponentProps<typeof SeletorPeriodo>;

function gatilho(props: Pick<Props, "modo" | "valor" | "max"> & Partial<Props>) {
  const html = renderToStaticMarkup(
    createElement(
      ThemeProvider,
      { theme: tema },
      createElement(SeletorPeriodo, {
        id: "periodo",
        rotuloAcessivel: "Período",
        onValor: () => {},
        ...props,
      }),
    ),
  );
  const botao = html.match(/<button\b[^>]*\bid="periodo"[^>]*>/)?.[0] ?? "";
  const classe = botao.match(/\b(css-[\w-]+)/)?.[1] ?? "";
  return {
    html,
    nome: botao.match(/aria-label="([^"]*)"/)?.[1],
    estilo: html.split(`.${classe}{`)[1]?.split("}")[0],
  };
}

it.each([
  [
    "hoje",
    { modo: "dia", valor: "2026-11-02", max: "2026-11-02" },
    "Hoje, 2 nov",
    "Período: Hoje, 2 nov, 02/11/2026, segunda-feira",
  ],
  [
    "dia passado",
    { modo: "dia", valor: "2026-10-30", max: "2026-11-02" },
    "Sex, 30 out",
    "Período: Sex, 30 out, 30/10/2026, sexta-feira",
  ],
  [
    "dia de outro ano",
    { modo: "dia", valor: "2025-10-30", max: "2026-11-02" },
    "Qui, 30 out 2025",
    "Período: Qui, 30 out 2025, 30/10/2025, quinta-feira",
  ],
  [
    "data curta de uma tela",
    { modo: "dia", valor: "2026-10-30", max: "2026-11-02", rotulo: "30/10" },
    "30/10",
    "Período: 30/10, 30/10/2026, sexta-feira",
  ],
  [
    "mês corrente",
    { modo: "mes", valor: "2026-11", max: "2026-11" },
    "Novembro",
    "Período: Novembro de 2026, este mês",
  ],
  [
    "mês de outro ano",
    { modo: "mes", valor: "2025-10", max: "2026-11" },
    "Outubro de 2025",
    "Período: Outubro de 2025",
  ],
  [
    "semana do resumo",
    { modo: "dia", valor: "2026-11-01", max: "2026-11-02", rotulo: "26 a 31 out" },
    "26 a 31 out",
    "Período: 26 a 31 out",
  ],
] as const)("mostra o período curto e nomeia a data completa: %s", (_caso, props, texto, nome) => {
  const resultado = gatilho(props);
  expect(resultado.html).toContain(`>${texto}</span>`);
  expect(resultado.nome).toBe(nome);
});

it("tem a altura e a forma dos demais campos, sem cortar o texto", () => {
  const { html, estilo } = gatilho({ modo: "dia", valor: "2026-11-02", max: "2026-11-02" });
  expect(estilo).toContain("min-height:44px");
  expect(estilo).toContain("border-radius:24px");
  expect(html).not.toContain("text-overflow:ellipsis");
});
