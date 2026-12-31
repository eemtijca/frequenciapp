// Textos curtos com as fontes de produção: o exemplo da entrada e a data da Chamada aparecem
// inteiros. Os testes com @anon dispensam conta e massa; os demais pedem banco descartável.
import { expect, test, type Locator } from "@playwright/test";
import { diaDaSemanaIso, diaSeguinte } from "@/domain/frequencia";
import { criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { diaCorrente } from "../helpers/dia";
import { aguardarHidratacao, escolherDataNoPeriodo, trocarVisao } from "../helpers/pagina";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

const LARGURAS = [320, 390, 1280] as const;

/** Fonte do texto e quantos pixels dele a tela ou um ancestral recorta. */
async function medirTexto(alvo: Locator) {
  await alvo.page().evaluate(() => document.fonts.ready.then(() => undefined));
  return alvo.evaluate((elemento) => {
    const familia = getComputedStyle(elemento)
      .fontFamily.split(",")[0]
      ?.replace(/["']/g, "")
      .trim();
    const trecho = document.createRange();
    trecho.selectNodeContents(elemento);
    let corte = 0;
    for (const linha of trecho.getClientRects()) {
      corte = Math.max(corte, -linha.left, linha.right - innerWidth);
      for (let pai: Element | null = elemento; pai; pai = pai.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(pai);
        const caixa = pai.getBoundingClientRect();
        if (overflowX !== "visible")
          corte = Math.max(corte, caixa.left - linha.left, linha.right - caixa.right);
        if (overflowY !== "visible")
          corte = Math.max(corte, caixa.top - linha.top, linha.bottom - caixa.bottom);
      }
    }
    return {
      familia,
      // A reserva gerada pelo Next tem outro nome e não conta como a fonte do aplicativo.
      carregada: [...document.fonts].some(
        (face) => face.family.replace(/["']/g, "") === familia && face.status === "loaded",
      ),
      visivel: elemento.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      corte: Math.round(corte),
    };
  });
}

const INTEIRO = { familia: "Instrument Sans", carregada: true, visivel: true, corte: 0 };

test.describe("entrada sem sessão", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("@anon a medição acusa fonte reserva, texto recortado e texto invisível", async ({
    page,
  }) => {
    await page.setContent(
      '<p style="font-family: sans-serif; width: 20px; overflow: hidden; white-space: nowrap">Hoje, 2 nov</p>',
    );
    const texto = page.locator("p");
    const medida = await medirTexto(texto);
    expect(medida).toMatchObject({ familia: "sans-serif", carregada: false, visivel: true });
    expect(medida.corte).toBeGreaterThan(10);
    await texto.evaluate((elemento) => {
      elemento.style.width = "auto";
      elemento.style.opacity = "0";
    });
    expect(await medirTexto(texto)).toMatchObject({ visivel: false, corte: 0 });
  });

  test("@anon Entrar tem preenchimento sólido e sem brilho no tema escuro", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    await aguardarHidratacao(page);
    await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", "dark");
    const botao = page.getByRole("button", { name: "Entrar no sistema", exact: true });
    await expect(botao).toHaveCSS("background-image", "none");
    await expect(botao).toHaveCSS("box-shadow", "none");
  });

  for (const largura of LARGURAS) {
    test(`@anon o exemplo do identificador cabe no campo em ${largura} px`, async ({ page }) => {
      await page.setViewportSize({ width: largura, height: 900 });
      await page.goto("/");
      await aguardarHidratacao(page);
      const campo = page.getByLabel("E-mail ou identificador");
      const exemplo = (await campo.getAttribute("placeholder")) ?? "";
      expect(exemplo).toMatch(/^[\w.]+@[\w.]+ ou \d[a-z]-[a-z]+$/);
      // Como valor, o exemplo usa a mesma fonte e o campo informa se o texto passa da largura.
      await campo.fill(exemplo);
      expect(await medirTexto(campo)).toEqual(INTEIRO);
      expect(
        await campo.evaluate((elemento) => elemento.scrollWidth - elemento.clientWidth),
      ).toBeLessThanOrEqual(0);
    });
  }
});

test.describe("data da Chamada", () => {
  test.beforeAll(criarMassaE2E);
  test.afterAll(limparMassaE2E);

  for (const largura of LARGURAS) {
    test(`a data aparece inteira em ${largura} px, também com o texto maior`, async ({ page }) => {
      await page.setViewportSize({ width: largura, height: 900 });
      await page.goto("/");
      await aguardarHidratacao(page);
      await trocarVisao(page, "Chamada", "chamada");
      const campo = page.locator("#dia-frequencia");
      const texto = campo.locator("span").first();
      await expect(campo).toBeEnabled();
      expect(await medirTexto(texto)).toEqual(INTEIRO);
      // Em 320 px, ao lado da turma, um dia de dois algarismos pode ocupar duas linhas.
      const linhas = Math.round(((await texto.boundingBox())?.height ?? 0) / 20);
      expect(linhas).toBeLessThanOrEqual(largura === 320 ? 2 : 1);

      // Dia útil, sábado e o domingo do resumo de uma semana encerrada, com o ano se for outro.
      let segunda = diaSeguinte(diaCorrente(), -8);
      while (diaDaSemanaIso(segunda) !== 1) segunda = diaSeguinte(segunda, -1);
      for (const [distancia, formato] of [
        [0, /^Seg, \d+ [a-z]{3}(?: \d{4})?$/],
        [5, /^Sáb, \d+ [a-z]{3}(?: \d{4})?$/],
        [6, /^\d\d\/\d\d a \d\d\/\d\d$/],
      ] as const) {
        await escolherDataNoPeriodo(page, "Data da chamada", diaSeguinte(segunda, distancia));
        await expect(texto).toHaveText(formato);
        expect(await medirTexto(texto)).toEqual(INTEIRO);
        await texto.evaluate((elemento) => (elemento.style.fontSize = "20px"));
        expect(await medirTexto(texto)).toEqual(INTEIRO);
        await texto.evaluate((elemento) => (elemento.style.fontSize = ""));
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        largura,
      );
    });
  }
});
