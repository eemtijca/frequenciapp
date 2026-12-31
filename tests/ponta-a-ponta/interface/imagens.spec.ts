// Capturas do README: gera as imagens de docs/imagens com a semente aplicada e sem dados reais.
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { comBanco, massaDeDemonstracaoPresente } from "../helpers/banco";
import {
  aguardarHidratacao,
  barraDaChamada,
  desbloquearChamada,
  escolherDataNoPeriodo,
  trocarVisao,
} from "../helpers/pagina";

const pastaImagens = path.resolve(process.cwd(), "docs/imagens");

/** O dia mais recente entre os que têm mais turmas com a chamada salva. */
async function ultimoDiaCompleto(): Promise<string> {
  expect(
    await massaDeDemonstracaoPresente(),
    "Capturas exigem a semente aplicada: pnpm run seed",
  ).toBe(true);
  return comBanco(async (cliente) => {
    const { rows } = await cliente.query<{ dia: string }>(
      "select dia::text from frequencias group by dia order by count(*) desc, dia desc limit 1",
    );
    return rows[0]?.dia ?? "";
  });
}

/** Grava o começo da tela nos dois temas, sem o anel de foco da última ação. */
async function capturar(page: Page, nome: string): Promise<void> {
  await mkdir(pastaImagens, { recursive: true });
  await page
    .locator('[data-pager="principal"] > section:not([hidden])')
    .evaluate((tela) => tela.scrollTo(0, 0));
  for (const [tema, sufixo] of [
    ["light", "claro"],
    ["dark", "escuro"],
  ] as const) {
    await page.emulateMedia({ colorScheme: tema });
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await page.screenshot({
      path: path.join(pastaImagens, `${nome}-${sufixo}.png`),
      animations: "disabled",
    });
  }
}

test.describe("Capturas do README", () => {
  // A suíte comum usa uma base limpa e não regrava as imagens versionadas.
  test.skip(
    process.env.CAPTURAS !== "1",
    "Use pnpm run capturas:readme para habilitar as capturas.",
  );

  test("painel do dia no desktop, claro e escuro", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Capturas de desktop apenas no Chromium.");
    const dia = await ultimoDiaCompleto();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await aguardarHidratacao(page);
    await trocarVisao(page, "Painel", "painel");
    await escolherDataNoPeriodo(page, "Escolher outro dia", dia);
    const painel = page.getByRole("region", { name: "Painel de frequência", exact: true });
    await expect(painel.getByRole("group", { name: "Resumo do dia", exact: true })).toBeVisible();
    await expect(painel).toHaveAttribute("aria-busy", "false");
    await capturar(page, "painel-desktop");
  });

  test("chamada no celular, claro e escuro", async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name !== "mobile-chrome",
      "Capturas de celular apenas no mobile-chrome.",
    );
    const dia = await ultimoDiaCompleto();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await aguardarHidratacao(page);
    await trocarVisao(page, "Chamada", "chamada");
    await escolherDataNoPeriodo(page, "Data da chamada", dia);
    const chamada = page.getByRole("region", { name: "Fazer chamada", exact: true });
    // A correção liberada mostra os botões de marcar com as faltas do dia.
    await desbloquearChamada(chamada);
    await expect(barraDaChamada(chamada)).toContainText("Correção liberada");
    await capturar(page, "chamada-mobile");
  });
});
