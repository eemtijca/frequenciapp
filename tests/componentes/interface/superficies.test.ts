// Confere largura das janelas ancoradas, anúncio das confirmações, calendário, abas e linhas.
import { devices, expect, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, it } from "vitest";
import { contraste, type Rgb } from "../../helpers/cor";
import { abrirChromium } from "../../apoio/navegador";
import { criarServidorFixture, type ServidorFixture } from "../../apoio/vite";

let servidor: ServidorFixture;
let browser: Browser;
beforeAll(async () => {
  servidor = await criarServidorFixture("tests/componentes/interface/superficies.html");
  browser = await abrirChromium();
});
afterAll(async () => {
  await browser?.close();
  await servidor?.fechar();
});

async function comCena(largura: number, acao: (page: Page) => Promise<void>) {
  // O toque como ponteiro principal abre o relógio em uma janela, como no aparelho.
  const contexto = await browser.newContext({
    ...devices["Pixel 7"],
    viewport: { width: largura, height: 844 },
  });
  try {
    const page = await contexto.newPage();
    await page.goto(servidor.url);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await acao(page);
  } finally {
    await contexto.close();
  }
}

it("a janela ancorada e o relógio têm a largura do conteúdo", async () => {
  await comCena(390, async (page) => {
    await page.getByRole("button", { name: "Abrir ajuda" }).tap();
    const ajuda = page.getByRole("dialog", { name: "Ajuda" });
    // 120 px de texto, 16 px de cada lado e a linha de 1 px.
    await expect.poll(async () => (await ajuda.boundingBox())?.width).toBe(154);
    await page.keyboard.press("Escape");
    await expect(ajuda).toBeHidden();

    await page.locator(".MuiPickersInputBase-root").getByRole("button").tap();
    const relogio = page.getByRole("dialog", { name: "Horário da saída" });
    // A janela comum ocuparia 366 px.
    await expect.poll(async () => (await relogio.boundingBox())?.width).toBeLessThan(250);
  });
});

it("a confirmação anuncia a frase de apoio e o conteúdo", async () => {
  await comCena(390, async (page) => {
    await page.getByRole("button", { name: "Registrar", exact: true }).tap();
    await expect(
      page.getByRole("alertdialog", { name: "Registrar saída?" }),
    ).toHaveAccessibleDescription(/^Confira os dados\. Aluno\s*Aluno Sintético$/);
  });
});

it("o dia escolhido continua legível no mês seguinte", async () => {
  await comCena(390, async (page) => {
    await page.getByRole("button", { name: /^Dia:/ }).tap();
    const painel = page.locator("[data-seletor-periodo-painel]");
    await painel.getByRole("button", { name: "Mês seguinte" }).tap();
    const escolhido = painel.locator('[data-dia="2026-10-31"][data-fora-do-mes]');
    await expect(escolhido).toHaveAttribute("aria-pressed", "true");
    const cores = await escolhido.evaluate(async (celula) => {
      await Promise.all(celula.getAnimations().map(({ finished }) => finished));
      const contexto = document.createElement("canvas").getContext("2d");
      const { color, backgroundColor } = getComputedStyle(celula);
      return [color, backgroundColor].map((valor) => {
        if (!contexto) return [];
        contexto.fillStyle = valor;
        contexto.fillRect(0, 0, 1, 1);
        return [...contexto.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v / 255);
      });
    });
    const [texto, fundo] = cores as [Rgb, Rgb];
    expect(contraste(texto, fundo)).toBeGreaterThanOrEqual(4.5);
  });
});

it("as abas mostram o nome inteiro da menor largura à maior", async () => {
  for (const largura of [320, 360, 390]) {
    await comCena(largura, async (page) => {
      const trilho = page.getByRole("tablist", { name: "Ações" });
      const folgas = await trilho.evaluate((lista) => {
        const limite = lista.getBoundingClientRect();
        return [...lista.querySelectorAll("[role=tab]")].map((aba) => {
          const nome = document.createRange();
          nome.selectNodeContents(aba);
          const texto = nome.getBoundingClientRect();
          const caixa = aba.getBoundingClientRect();
          return Math.min(
            texto.left - caixa.left,
            caixa.right - texto.right,
            caixa.left - limite.left,
            limite.right - caixa.right,
          );
        });
      });
      expect(Math.min(...folgas), `${largura} px`).toBeGreaterThanOrEqual(4);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(largura);
    });
  }
});

it("a linha sem ação não se anuncia como botão", async () => {
  await comCena(390, async (page) => {
    await expect(page.getByText("1 desistente")).toBeVisible();
    await expect(page.getByRole("button", { name: /desistente/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /2 pendências/ })).toBeEnabled();
  });
});
