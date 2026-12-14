// Limites dos rótulos no gráfico do Diretor e identificação de alunos na dica.
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import type { BarChart } from "@mui/x-charts/BarChart";
import { scaleBand } from "@mui/x-charts/internals";
import { expect, it, vi } from "vitest";
import GraficoAlunos from "@/components/diretor/grafico-alunos";
import type { EstatisticaAluno } from "@/domain/estatisticas-diretor";
import { tema } from "@/theme/tema";

const { telaLarga, indiceDaBarra, desenhar } = vi.hoisted(() => ({
  telaLarga: vi.fn<() => boolean>(),
  indiceDaBarra: vi.fn<() => number>(),
  desenhar: vi.fn<(props: ComponentProps<typeof BarChart>) => void>(),
}));

vi.mock("@mui/material/useMediaQuery", () => ({ default: telaLarga }));
vi.mock("@mui/x-charts/BarChart", () => ({
  BarChart: (props: ComponentProps<typeof BarChart>) => {
    desenhar(props);
    const Dica = props.slots?.tooltip;
    return Dica ? createElement(Dica) : null;
  },
}));
vi.mock("@mui/x-charts/ChartsTooltip", () => ({
  useItemTooltip: () => ({ identifier: { dataIndex: indiceDaBarra() } }),
  ChartsTooltipContainer: ({ children }: { children: React.ReactNode }) => children,
}));

const nomes = [
  "Ana Nome Intermediário Muito Comprido Silva",
  "Ana Outro Nome Comprido Silva",
  "Maximilianissimamente Alexandrissimamente",
];
const alunos: EstatisticaAluno[] = nomes.map((nome, indice) => ({
  alunoId: `aluno-${indice}`,
  nome,
  ausencias: 1,
  faltas: null,
  justificadas: null,
  saidas: null,
  diasComChamada: 10,
  taxa: 0.1,
  emRisco: false,
}));

it.each([
  [false, 112],
  [true, 168],
] as const)("limita a coluna de nomes na tela larga %s", (largo, largura) => {
  telaLarga.mockReturnValue(largo);
  for (const [indice, nome] of nomes.entries()) {
    indiceDaBarra.mockReturnValue(indice);
    const html = renderToStaticMarkup(
      createElement(
        ThemeProvider,
        { theme: tema },
        createElement(GraficoAlunos, { alunos, limiteRisco: 20 }),
      ),
    );
    const eixo = desenhar.mock.lastCall?.[0].yAxis?.[0];
    if (eixo?.scaleType !== "band") throw new Error("Eixo de alunos ausente");
    expect(eixo.width).toBe(largura);
    expect(eixo.data).toEqual(["aluno-0", "aluno-1", "aluno-2"]);
    const id = `aluno-${indice}`;
    expect(
      eixo.valueFormatter?.(id, {
        location: "tick",
        defaultTickLabel: id,
        scale: scaleBand(eixo.data ?? [], [0, 100]),
      }),
    ).toBe(["1. Ana Silva", "2. Ana Silva", nomes[2]][indice]);
    expect(html).toMatch(/role="tooltip"/);
    expect(html).toContain(nome);
  }
});
