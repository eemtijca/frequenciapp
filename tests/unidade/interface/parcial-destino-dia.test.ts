// Data exibida na primeira abertura da Chamada Parcial com e sem atalho.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import { expect, it } from "vitest";
import VistaFrequenciaParcial from "@/components/chamada-parcial/vista-frequencia-parcial";
import { tema } from "@/theme/tema";

function renderizar(destinoDia?: { dia: string }) {
  return renderToStaticMarkup(
    createElement(
      ThemeProvider,
      { theme: tema },
      createElement(VistaFrequenciaParcial, {
        series: [],
        turmas: [],
        alunos: [],
        diaInicial: "2026-12-16",
        destinoDia,
        ativa: true,
        fuso: "America/Fortaleza",
        feriados: [],
        periodosLetivos: [],
        mostrarSaidas: false,
        justificativas: [],
      }),
    ),
  );
}

it("exibe o dia passado do atalho sem mudar a referência de hoje", () => {
  expect(renderizar()).toContain(">Hoje, 16 dez<");
  const parcialHistorica = renderizar({ dia: "2026-11-20" });
  expect(parcialHistorica).toContain(">Sex, 20 nov<");
  expect(parcialHistorica).toContain('aria-label="Dia seguinte');
});
