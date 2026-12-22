// Cores do navegador e manifesto reais, inclusive troca manual e sistema.
import { expect, test } from "@playwright/test";
import { entrarAdmin } from "../helpers/auth";
import { garantirContasDeTeste } from "../helpers/banco";
import { abrirFolhaMais, aguardarHidratacao } from "../helpers/pagina";

// A cor do navegador acompanha a barra superior: cartão branco no claro e container baixo no escuro.
const CLARO = "#FFFFFF";
const ESCURO = "#181D19";

test.beforeAll(async () => {
  await garantirContasDeTeste();
});

test("manifesto e viewport inicial usam a paleta aprovada", async ({ request }) => {
  const manifesto = await (await request.get("/manifest.webmanifest")).json();
  expect(manifesto.background_color).toBe("#F7FAF5");
  expect(manifesto.theme_color).toBe(CLARO);
  const html = await (await request.get("/")).text();
  expect(html).toMatch(new RegExp(`name="theme-color"[^>]*content="${CLARO}"`));
  expect(html).toMatch(new RegExp(`name="theme-color"[^>]*content="${ESCURO}"`));
});

test("theme-color acompanha sistema e preferências manuais", async ({ page, isMobile }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await entrarAdmin(page);
  await aguardarHidratacao(
    page,
    isMobile ? 'button[aria-label="Mais"]' : 'button[aria-label*="tema" i]',
  );
  const metas = page.locator('meta[name="theme-color"]');
  const conferir = async (cor: string) => {
    await expect
      .poll(() =>
        metas.evaluateAll((nodes) =>
          nodes
            .filter((node) => node instanceof HTMLMetaElement)
            .filter((node) => !node.media || window.matchMedia(node.media).matches)
            .map((node) => node.content),
        ),
      )
      .toEqual([cor]);
  };
  await conferir(CLARO);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await conferir(ESCURO);
  const escolher = async (rotulo: string) => {
    if (isMobile) {
      const folha = await abrirFolhaMais(page);
      await folha.getByRole("button", { name: /^Conta de / }).tap();
      const perfil = page.getByRole("dialog", { name: "Menu do perfil", exact: true });
      const conta = perfil.getByRole("menu", { name: "Conta", exact: true });
      const temas = conta.getByRole("group", { name: "Tema", exact: true });
      const opcao = temas.getByRole("menuitemradio", { name: rotulo, exact: true });
      await opcao.tap();
      await expect(opcao).toHaveAttribute("aria-checked", "true");
      await perfil.getByRole("button", { name: "Fechar menu", exact: true }).tap();
      await expect(perfil).not.toBeAttached();
      await folha.getByRole("button", { name: "Fechar menu", exact: true }).tap();
      await expect(folha).not.toBeAttached();
    } else {
      await page
        .getByRole("banner")
        .getByRole("button", { name: /Alterar tema$/ })
        .click();
      const temas = page.getByRole("radiogroup", { name: "Tema do aplicativo", exact: true });
      await temas.getByRole("radio", { name: rotulo, exact: true }).click();
      await expect(temas).toBeHidden();
    }
  };
  await escolher("Claro");
  await conferir(CLARO);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await escolher("Escuro");
  await conferir(ESCURO);
  await escolher("Sistema");
  await conferir(CLARO);
});
