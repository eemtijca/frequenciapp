// Verifica o acionador e as opções do menu de conta nos dois temas.
import { expect, test } from "@playwright/test";
import { abrirFolhaMais, abrirMenuConta, aguardarHidratacao } from "../helpers/pagina";

// O cartão da conta na folha Mais tem fundo de cartão e borda, sem realce em repouso.
const FUNDO_CARTAO = { light: "rgb(255, 255, 255)", dark: "rgb(24, 29, 25)" } as const;

for (const tema of ["light", "dark"] as const) {
  test(`menu de conta em ${tema}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: tema, reducedMotion: "reduce" });
    await page.addInitScript(() => localStorage.setItem("theme", "system"));
    await page.goto("/");
    await aguardarHidratacao(page);
    await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", tema);
    const folha = await abrirFolhaMais(page);
    const gatilho = folha.getByRole("button", { name: /^Conta de / });
    await page.mouse.move(389, 843);
    await expect(gatilho).toHaveCSS("background-color", FUNDO_CARTAO[tema]);
    await expect(gatilho).toHaveCSS("border-top-width", "1px");
    const caixa = await gatilho.boundingBox();
    expect(caixa?.height).toBeGreaterThanOrEqual(44);
    const conta = await abrirMenuConta(page, folha);
    await page.mouse.move(389, 843);
    const movimento = conta.getByRole("group", { name: "Animações da interface" });
    await expect(movimento.getByRole("menuitemradio", { name: "Sistema" })).toBeChecked();
    await expect(movimento.getByRole("menuitemradio")).toHaveCount(3);
    for (const nome of ["Notificações", "Trocar senha", "Sobre", "Sair da conta"]) {
      const item = conta.getByRole("menuitem", { name: nome, exact: true });
      await expect(item).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      const altura = (await item.boundingBox())?.height;
      expect(altura).toBeGreaterThanOrEqual(44);
    }
    await conta.getByRole("menuitem", { name: "Notificações", exact: true }).focus();
    await page.keyboard.press("ArrowDown");
    const senha = conta.getByRole("menuitem", { name: "Trocar senha", exact: true });
    await expect(senha).toBeFocused();
    await expect(senha).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Escape");
    await expect(conta).toBeHidden();
  });
}
