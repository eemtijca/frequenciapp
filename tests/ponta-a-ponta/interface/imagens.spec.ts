// Capturas do README: gera as imagens de docs/imagens com a semente aplicada e sem dados reais.
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { aguardarHidratacao, desbloquearChamada, trocarVisao } from "../helpers/pagina";
import { massaDeDemonstracaoPresente } from "../helpers/banco";

const pastaImagens = path.resolve(process.cwd(), "docs/imagens");

/** Remove o anel de foco da última ação para a captura mostrar só o estado da tela. */
async function limparFoco(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
}

/** Abre o Painel em um dia letivo com chamada, voltando quando cai em feriado. */
async function abrirPainelComDados(page: Page) {
  const secao = page.locator('section[aria-label="Painel de frequência"]');
  const cobertura = secao.getByRole("group", { name: "Cobertura do dia", exact: true });
  const comChamada = cobertura.getByText(/^[1-9]\d* de \d+ alunos com chamada salva$/);
  for (let tentativa = 0; tentativa < 8; tentativa += 1) {
    await expect(secao).toHaveAttribute("aria-busy", "false");
    if (await comChamada.isVisible()) {
      const grafico = secao.locator('[data-grafico="Faltas do dia por série"] svg').first();
      const graficos = secao.getByRole("region", { name: "Gráficos do painel", exact: true });
      await graficos.locator("[data-grafico-sob-demanda]").first().scrollIntoViewIfNeeded();
      await expect(grafico).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 0));
      return;
    }
    if (tentativa < 7)
      await secao.getByRole("button", { name: "Dia anterior", exact: true }).click();
  }
  throw new Error(
    "Painel sem alunos com chamada salva nos dias consultados. Confira a semente de QA.",
  );
}

/** Abre a Chamada em um dia letivo com chamada salva, voltando quando cai em feriado. */
async function abrirChamadaComDados(page: Page) {
  const secao = page.locator('section[aria-label="Fazer chamada"]');
  const estado = secao.locator('footer[aria-label="Barra de salvamento"] [aria-live="polite"]');
  const salvo = /^(?:Salva em .+|Chamada salva)$/;
  const liberarEdicao = secao.getByRole("button", { name: /^Desbloquear chamada de / });
  const alunos = secao.getByRole("list", { name: "Alunos da chamada", exact: true });
  const semana = secao.getByRole("region", { name: "Resumo da semana", exact: true });
  const anterior = secao.getByRole("button", { name: "Dia anterior", exact: true });
  for (let tentativa = 0; tentativa < 8; tentativa += 1) {
    await expect(estado.or(semana)).toBeVisible();
    // A seta pode abrir o resumo de domingo, que não tem barra de salvamento.
    if (await semana.isVisible()) {
      await expect(semana).toHaveAttribute("aria-busy", "false");
      const diaSalvo = semana.getByRole("button", { name: /^Abrir .+, Chamada salva$/ }).last();
      if (await diaSalvo.isVisible()) await diaSalvo.click();
      else if (tentativa < 7) await anterior.click();
      else break;
      await expect(semana).toBeHidden();
    }
    await expect(estado).not.toHaveText("Carregando...");
    if (salvo.test(await estado.innerText())) {
      // O botão e a confirmação só existem com revisão salva para a turma e o dia abertos.
      await expect(liberarEdicao).toBeVisible();
      await desbloquearChamada(secao);
      await expect(secao.getByRole("button", { name: /^Bloquear chamada de / })).toBeVisible();
      await expect(alunos.getByRole("listitem").first()).toBeVisible();
      return;
    }
    if (tentativa < 7)
      await secao.getByRole("button", { name: "Dia anterior", exact: true }).click();
  }
  throw new Error(
    "Chamada sem revisão salva para a turma nos dias consultados. Confira a semente de QA.",
  );
}

async function exigirSemente() {
  expect(
    await massaDeDemonstracaoPresente(),
    "Capturas exigem a semente aplicada: pnpm run seed",
  ).toBe(true);
}

test.describe("Capturas do README", () => {
  // A suíte comum usa uma base limpa e não regrava as imagens versionadas.
  test.skip(
    process.env.CAPTURAS !== "1",
    "Use pnpm run capturas:readme para habilitar as capturas.",
  );

  test("painel do dia no desktop, claro e escuro", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Capturas de desktop apenas no Chromium.");
    await exigirSemente();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await aguardarHidratacao(page);
    await trocarVisao(page, "Painel", "painel");
    await abrirPainelComDados(page);
    await mkdir(pastaImagens, { recursive: true });
    await page.emulateMedia({ colorScheme: "light" });
    await limparFoco(page);
    await page.screenshot({
      path: path.join(pastaImagens, "painel-desktop-claro.png"),
      animations: "disabled",
    });
    await page.emulateMedia({ colorScheme: "dark" });
    await limparFoco(page);
    await page.screenshot({
      path: path.join(pastaImagens, "painel-desktop-escuro.png"),
      animations: "disabled",
    });
  });

  test("chamada no celular, claro e escuro", async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name !== "mobile-chrome",
      "Capturas de celular apenas no mobile-chrome.",
    );
    await exigirSemente();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await aguardarHidratacao(page);
    await trocarVisao(page, "Chamada", "chamada");
    await abrirChamadaComDados(page);
    await mkdir(pastaImagens, { recursive: true });
    await page.emulateMedia({ colorScheme: "light" });
    await limparFoco(page);
    await page.screenshot({
      path: path.join(pastaImagens, "chamada-mobile-claro.png"),
      animations: "disabled",
    });
    await page.emulateMedia({ colorScheme: "dark" });
    await limparFoco(page);
    await page.screenshot({
      path: path.join(pastaImagens, "chamada-mobile-escuro.png"),
      animations: "disabled",
    });
  });
});
