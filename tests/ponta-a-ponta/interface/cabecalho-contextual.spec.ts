// Verifica o nome da tela e os comandos da barra do topo no computador e no celular.
import { expect, test } from "@playwright/test";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { medirAreaToque } from "../../apoio/area-toque";
import { abrirFolhaMais, aguardarHidratacao, trocarVisao } from "../helpers/pagina";

test("no computador, a barra mostra o nome da tela e só as duas ações", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await aguardarHidratacao(page);
  const barra = page.getByRole("banner");
  await expect(barra).toHaveText("Painel");
  await expect(barra.getByRole("button")).toHaveCount(2);
  await expect(barra.getByRole("button", { name: "Atualizar tela", exact: true })).toBeEnabled();
  await expect(barra.getByRole("button", { name: "Configurar notificações" })).toBeEnabled();
  await trocarVisao(page, "Chamada", "chamada");
  await expect(barra).toHaveText("Chamada");
});

test("no celular, as ações têm alvo de toque completo e o foco volta ao Mais", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await aguardarHidratacao(page);
  const barra = page.getByRole("banner");
  const atualizar = barra.getByRole("button", { name: "Atualizar tela", exact: true });
  const notificacoes = barra.getByRole("button", { name: "Configurar notificações", exact: true });
  await expect(barra.getByRole("button")).toHaveCount(2);
  await expect(atualizar).toBeEnabled();
  for (const botao of [atualizar, notificacoes]) {
    const area = await medirAreaToque(botao);
    expect(area.width).toBeGreaterThanOrEqual(TOKENS_LAYOUT.alvoToque);
    expect(area.height).toBeGreaterThanOrEqual(TOKENS_LAYOUT.alvoToque);
    expect(area.recebeToque).toBe(true);
  }

  const folha = await abrirFolhaMais(page);
  await folha.getByRole("button", { name: "Fechar menu", exact: true }).click();
  const mais = page
    .getByRole("navigation", { name: "Navegação principal" })
    .getByRole("button", { name: /^Mais/ });
  await expect(mais).toBeFocused();
  await expect(mais).toHaveCSS("outline-style", "none");

  await notificacoes.click();
  await expect(page.getByRole("dialog")).toBeVisible();
});
