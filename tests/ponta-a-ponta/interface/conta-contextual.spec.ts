// Verifica o acionador e as opções do menu de conta nos dois temas.
import { expect, test } from "@playwright/test";
import { abrirFolhaMais, abrirMenuConta, aguardarHidratacao } from "../helpers/pagina";

// O cartão da conta na folha Mais segue a referência: fundo de cartão e borda, sem realce em repouso.
const FUNDO_CARTAO = { light: "rgb(255, 255, 255)", dark: "rgb(24, 29, 25)" } as const;
// No celular, Sair da conta é o botão preenchido com o container de erro, como na referência.
const FUNDO_SAIR = { light: "rgb(255, 218, 214)", dark: "rgb(147, 0, 10)" } as const;

for (const tema of ["light", "dark"] as const) {
  test(`itens da conta em ${tema}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: tema, reducedMotion: "reduce" });
    await page.addInitScript(() => localStorage.setItem("theme", "system"));
    await page.goto("/");
    await aguardarHidratacao(page);
    await abrirFolhaMais(page);
    const gaveta = page.getByRole("dialog", { name: "Mais", exact: true });
    const conta = await abrirMenuConta(page, gaveta);
    await page.mouse.move(389, 843);
    const item = conta.getByRole("menuitem", { name: "Trocar senha", exact: true });
    await expect(item).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  });

  test(`menu de conta em ${tema}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: tema, reducedMotion: "reduce" });
    await page.addInitScript(() => localStorage.setItem("theme", "system"));
    await page.goto("/");
    await aguardarHidratacao(page);
    await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", tema);
    await abrirFolhaMais(page);
    const gaveta = page.getByRole("dialog", { name: "Mais", exact: true });
    const gatilho = gaveta.getByRole("button", { name: /^Conta de / });
    await page.mouse.move(389, 843);
    await expect(gatilho).toHaveCSS("background-color", FUNDO_CARTAO[tema]);
    await expect(gatilho).toHaveCSS("border-top-width", "1px");
    const caixa = await gatilho.boundingBox();
    expect(caixa?.height).toBeGreaterThanOrEqual(44);
    const conta = await abrirMenuConta(page, gaveta);
    await page.mouse.move(389, 843);
    const movimento = conta.getByRole("group", { name: "Animações da interface" });
    await expect(movimento.getByRole("menuitemradio", { name: "Sistema" })).toBeChecked();
    await expect(movimento.getByRole("menuitemradio")).toHaveCount(3);
    for (const nome of ["Notificações", "Trocar senha", "Sobre", "Sair da conta"]) {
      const item = conta.getByRole("menuitem", { name: nome, exact: true });
      await expect(item).toHaveCSS(
        "background-color",
        nome === "Sair da conta" ? FUNDO_SAIR[tema] : "rgba(0, 0, 0, 0)",
      );
      // O popover entra com zoom; aguarda o tamanho final antes de exigir 44 px.
      await expect
        .poll(async () => (await item.boundingBox())?.height ?? 0)
        .toBeGreaterThanOrEqual(43.99);
    }
    const primeiroItem = conta.getByRole("menuitem", { name: "Notificações" });
    await primeiroItem.focus();
    await expect(primeiroItem).toBeFocused();
    await page.keyboard.press("ArrowDown");
    const senha = conta.getByRole("menuitem", { name: "Trocar senha", exact: true });
    await expect(senha).toBeFocused();
    expect(await senha.evaluate((no) => no.matches(":focus-visible"))).toBe(true);
    expect(await senha.evaluate((no) => getComputedStyle(no).boxShadow)).not.toBe("none");
    await page.keyboard.press("Escape");
    await expect(conta).toBeHidden();
  });
}
