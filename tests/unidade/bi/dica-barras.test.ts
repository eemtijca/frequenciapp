// Associação das séries às marcas da dica do BI, sem usar a cor da série no texto.
import { createElement, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getContrastRatio, ThemeProvider } from "@mui/material/styles";
import { DefaultTooltipContent, type Bar, type TooltipProps } from "recharts";
import { expect, it, vi } from "vitest";
import VistaGrafico from "@/components/bi/vista-grafico";
import { graficoBi } from "@/domain/bi-painel";
import { tema } from "@/theme/tema";

vi.mock("recharts", async (importar) => {
  const original = await importar<typeof import("recharts")>();
  const filhos = ({ children }: { children: ReactNode }) => children;
  return {
    ...original,
    ResponsiveContainer: filhos,
    BarChart: filhos,
    CartesianGrid: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Legend: () => createElement("div", null, "Legenda da fixture"),
    Bar: ({ name, fill }: ComponentProps<typeof Bar>) =>
      createElement("span", { "data-cor-barra": fill }, name),
    Tooltip: (props: TooltipProps) => {
      const dica = {
        ...props,
        active: true,
        accessibilityLayer: true,
        coordinate: undefined,
        activeIndex: "0",
        label: "2026-10-01",
        payload: [
          { name: "QA A", value: 2, color: "#559cd6", graphicalItemId: "grupo0" },
          { name: "QA B", value: 0, color: "#3678ad", graphicalItemId: "grupo1" },
        ],
      };
      return typeof props.content === "function"
        ? props.content(dica)
        : createElement(DefaultTooltipContent, dica);
    },
  };
});

it.each([true, false])("identifica as barras com legenda %s", (mostrarLegenda) => {
  const html = renderToStaticMarkup(
    createElement(
      ThemeProvider,
      { theme: tema },
      createElement(VistaGrafico, {
        config: {
          ...graficoBi("chamadas", "dia", "faltas", "agrupadas", "QA Agrupadas", "turma"),
          mostrarLegenda,
          paleta: "azul",
        },
        pontos: ["QA A", "QA B"].map((grupo, indice) => ({
          nome: "2026-10-01",
          grupo,
          valor: indice === 0 ? 2 : 0,
          referencia: "2026-10-01",
          grupoReferencia: grupo,
          registros: 2,
          alunos: 2,
        })),
        onFiltrar: () => {},
      }),
    ),
  );
  expect(html.includes("Legenda da fixture")).toBe(mostrarLegenda);
  expect(html).toContain("01/10/2026");
  expect(html).toMatch(/recharts-tooltip-item::before\{[^}]*background-color:currentColor/);
  expect(html).toMatch(/recharts-tooltip-item>span\{color:var\(--template-palette-text-primary\)/);
  expect(html).toMatch(/recharts-tooltip-item"[^>]*color:#559cd6[^>]*>[^<]*<span[^>]*>QA A/);
  expect(html).toMatch(/recharts-tooltip-item"[^>]*color:#3678ad[^>]*>[^<]*<span[^>]*>QA B/);
  expect(html).toContain('data-cor-barra="#559cd6">QA A');
  expect(html).toContain('data-cor-barra="#3678ad">QA B');
  expect(html).toContain('recharts-tooltip-item-value">2</span>');
  expect(html).toContain('recharts-tooltip-item-value">0</span>');
});

it.each(["light", "dark"] as const)("mantém contraste no esquema %s", (modo) => {
  const paleta = tema.colorSchemes?.[modo]?.palette;
  if (!paleta) throw new Error(`Paleta ausente: ${modo}`);
  expect(getContrastRatio(paleta.text.primary, paleta.background.paper)).toBeGreaterThanOrEqual(
    4.5,
  );
  expect(getContrastRatio(paleta.text.secondary, paleta.background.paper)).toBeGreaterThanOrEqual(
    3,
  );
});
