// Grade real com totais do período, S com proporção, janela do aluno e janela Exportar.
import {
  chromium,
  expect as esperar,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { criarServidorFixture, type ServidorFixture } from "../../apoio/vite";

let servidor: ServidorFixture;
let navegador: Browser;

beforeAll(async () => {
  servidor = await criarServidorFixture("tests/componentes/interface/grade-relatorio.html");
  navegador = await chromium.launch();
});
afterAll(async () => {
  try {
    await navegador?.close();
  } finally {
    await servidor?.fechar();
  }
});

async function abrirGrade(page: Page): Promise<Locator> {
  await page.route("**/api/**", async (rota) => {
    const pedido = rota.request();
    if (pedido.method() === "GET" && new URL(pedido.url()).pathname === "/api/planilha/estado") {
      await rota.fulfill({ json: { estado: { ativa: false, podeEnviar: false } } });
      return;
    }
    await rota.abort();
  });
  await page.goto(servidor.url);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const grade = page.getByRole("region", { name: "Grade de frequência", exact: true });
  await esperar(grade.getByRole("rowheader", { name: "Aluno A", exact: true })).toBeVisible();
  return grade;
}

function linha(grade: Locator, nome: string): Locator {
  return grade.getByRole("rowheader", { name: nome, exact: true }).locator("xpath=..");
}

it("mostra F, FJ, S e Histórico do período e abre a frequência do aluno", async () => {
  const page = await navegador.newPage({
    viewport: { width: 1280, height: 900 },
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  try {
    const grade = await abrirGrade(page);
    for (const [nome, sigla] of [
      ["Dias com falta sem justificativa no período", "F"],
      ["Dias com falta justificada no período", "FJ"],
      ["Dias com presença parcial no período", "S"],
      ["Histórico", "Histórico"],
    ] as const) {
      await esperar(grade.getByRole("columnheader", { name: nome, exact: true })).toHaveText(sigla);
    }

    // Zero fica em branco: só o que aconteceu ocupa a vista.
    const a = linha(grade, "Aluno A");
    await esperar(a.locator('[data-resumo="faltas"]')).toHaveText("");
    await esperar(a.locator('[data-resumo="justificadas"]')).toHaveText("1");
    await esperar(a.locator('[data-resumo="parciais"]')).toHaveText("1");
    await esperar(a.locator('[data-resumo="historico"]')).toHaveText("7");

    const s = a.getByRole("img", {
      name: "Aluno A presente em parte das aulas em 2026-11-04, 1 de 3 aulas",
    });
    await esperar(s).toBeVisible();
    await esperar(s).toContainText("1/3");

    const abrir = a.getByRole("button", { name: "Ver faltas de Aluno A no período" });
    await abrir.click();
    const janela = page.getByRole("dialog", { name: "Aluno A", exact: true });
    await esperar(janela).toHaveAccessibleDescription("1º ano A, número 1");
    await esperar(janela.getByRole("definition")).toHaveText(["1", "1", "25,0%"]);
    const calendario = janela.getByRole("table", { name: "Novembro" });
    await esperar(calendario.getByRole("cell", { name: "3 , falta justificada" })).toBeVisible();
    await esperar(
      calendario.getByRole("cell", { name: "4 , falta em parte das aulas" }),
    ).toBeVisible();
    await esperar(janela.getByRole("list", { name: "Faltas" }).getByRole("listitem")).toHaveText([
      "Quarta, 4Faltou a 1 de 3 aulas: 1ªSem justificativa",
      "Terça, 3Doente",
    ]);
    await esperar(janela).toContainText(
      "Desde 01/01/2026: 7 faltas (2 justificadas) em 100 dias letivos.",
    );
    await page.keyboard.press("Escape");
    await esperar(janela).toHaveCount(0);
    await esperar(abrir).toBeFocused();

    await linha(grade, "Aluno C")
      .getByRole("button", { name: "Ver faltas de Aluno C no período" })
      .click();
    const semFaltas = page.getByRole("dialog", { name: "Aluno C", exact: true });
    await esperar(semFaltas.getByRole("definition")).toHaveText(["0", "0", "0,0%"]);
    await esperar(semFaltas.getByRole("list")).toHaveCount(0);
  } finally {
    await page.close();
  }
});

it("reúne as saídas em Exportar e devolve o foco ao botão", async () => {
  const page = await navegador.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  try {
    const grade = await abrirGrade(page);
    const exportar = grade.getByRole("button", { name: "Exportar", exact: true });
    const escolha = page.getByRole("dialog", { name: "Exportar novembro" });
    const download = page.getByRole("dialog", { name: "Preparar download" });
    const continuar = escolha.getByRole("button", { name: "Continuar" });

    await exportar.click();
    await esperar(escolha).toHaveAccessibleDescription("1º ano A");
    await esperar(escolha.getByRole("radio")).toHaveCount(3);
    await escolha.getByRole("radio", { name: /^Relatório da grade/ }).check();
    // Só a folha pergunta o alcance e o mês aberto.
    await esperar(escolha.getByRole("group", { name: "Turmas na folha" })).toHaveCount(0);
    await continuar.click();
    await esperar(download.getByLabel("ZIP protegido por senha")).toBeChecked();
    await download.getByRole("button", { name: "Cancelar" }).click();
    await esperar(download).toHaveCount(0);
    await esperar(exportar).toBeFocused();

    await exportar.click();
    await esperar(escolha.getByRole("radio", { name: /^Folha mensal/ })).toBeChecked();
    await esperar(escolha.getByRole("button", { name: "Só 1º A" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await continuar.click();
    await esperar(escolha.getByText("Confirme a geração da folha parcial.")).toBeVisible();
    await escolha.getByLabel("O mês ainda está aberto. Gerar a folha parcial.").check();
    await esperar(escolha.getByText("Confirme a geração da folha parcial.")).toHaveCount(0);
    await escolha.getByRole("button", { name: "Todas as turmas" }).click();
    await continuar.click();
    // Várias folhas só saem em ZIP.
    await esperar(download.getByLabel("ZIP sem senha")).toBeVisible();
    await esperar(download.getByLabel("Arquivo original sem senha")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await esperar(download).toHaveCount(0);
    await esperar(exportar).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  } finally {
    await page.close();
  }
});
