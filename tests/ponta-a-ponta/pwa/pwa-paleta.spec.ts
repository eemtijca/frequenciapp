// Cores do navegador e manifesto reais, inclusive troca manual e sistema.
import { expect, test } from "@playwright/test";
import { entrarAdmin } from "../helpers/auth";
import { garantirContasDeTeste } from "../helpers/banco";
import { abrirMenuConta, aguardarHidratacao, fecharMenuConta } from "../helpers/pagina";

// A cor do navegador acompanha a barra do topo, que tem o fundo da página.
const CLARO = "#F7FAF5";
const ESCURO = "#0B0F0C";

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

test("theme-color acompanha sistema e preferências manuais", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await entrarAdmin(page);
  await aguardarHidratacao(page);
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
    const conta = await abrirMenuConta(page);
    const temas = conta.getByRole("group", { name: "Tema", exact: true });
    const opcao = temas.getByRole("menuitemradio", { name: rotulo, exact: true });
    await opcao.click();
    await expect(opcao).toBeChecked();
    await fecharMenuConta(page);
  };
  await escolher("Claro");
  await conferir(CLARO);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await escolher("Escuro");
  await conferir(ESCURO);
  await escolher("Sistema");
  await conferir(CLARO);
});
