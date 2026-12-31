// Verifica cores computadas, alvo e foco dos botões reais nas superfícies em que aparecem.
import type { Locator, Page } from "@playwright/test";
import { expect } from "vitest";
import { contraste, type Rgb } from "../helpers/cor";

export async function conferirSuperficieAcao(page: Page, botao: Locator, tema: "light" | "dark") {
  await botao.waitFor({ state: "visible" });
  expect(
    await page.evaluate(
      () => document.documentElement.getAttribute("data-mui-color-scheme") === "dark",
    ),
  ).toBe(tema === "dark");
  expect(await botao.isEnabled()).toBe(true);
  await expect
    .poll(() =>
      botao.evaluate((el) => el.getAnimations().filter((a) => a.playState === "running").length),
    )
    .toBe(0);
  const estilo = await botao.evaluate((el) => {
    const css = getComputedStyle(el);
    const caixa = el.getBoundingClientRect();
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) throw new Error("Canvas indisponível");
    const fundos: string[] = [];
    for (let atual = el.parentElement; atual; atual = atual.parentElement)
      fundos.unshift(getComputedStyle(atual).backgroundColor);
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 1, 1);
    for (const fundo of fundos) {
      ctx.fillStyle = fundo;
      ctx.fillRect(0, 0, 1, 1);
    }
    const atras = Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    ctx.fillStyle = css.backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    const superficie = Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    ctx.fillStyle = `rgb(${superficie.join(" ")})`;
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = css.borderTopColor;
    ctx.fillRect(0, 0, 1, 1);
    const borda = Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    ctx.fillStyle = css.color;
    ctx.fillRect(0, 0, 1, 1);
    const texto = Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    return {
      fundo: css.backgroundColor,
      borda,
      larguraBorda: css.borderTopWidth,
      largura: caixa.width,
      altura: caixa.height,
      atras,
      superficie,
      texto,
    };
  });
  // Uma tolerância subpixel cobre o arredondamento da geometria do navegador.
  expect(estilo.largura).toBeGreaterThanOrEqual(43.99);
  expect(estilo.altura).toBeGreaterThanOrEqual(43.99);
  expect(estilo.fundo).not.toBe("rgba(0, 0, 0, 0)");
  const rgb = (canais: number[]) => canais.map((n) => n / 255) as Rgb;
  // O limite do botão é o contorno de 1 px ou, na pílula cheia, o próprio preenchimento.
  expect(["0px", "1px"]).toContain(estilo.larguraBorda);
  const limite =
    estilo.larguraBorda === "1px"
      ? contraste(rgb(estilo.borda), rgb(estilo.superficie))
      : contraste(rgb(estilo.superficie), rgb(estilo.atras));
  expect(limite).toBeGreaterThanOrEqual(1.2);
  expect(contraste(rgb(estilo.texto), rgb(estilo.superficie))).toBeGreaterThanOrEqual(4.5);
  await page.keyboard.press("Tab");
  await botao.focus();
  expect(await botao.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
  await expect
    .poll(() =>
      botao.evaluate((el) => el.getAnimations().filter((a) => a.playState === "running").length),
    )
    .toBe(0);
  const foco = await botao.evaluate((el) => ({
    outline: getComputedStyle(el).outlineStyle,
    outlineWidth: getComputedStyle(el).outlineWidth,
    outlineColor: getComputedStyle(el).outlineColor,
    borderColor: getComputedStyle(el).borderTopColor,
    sombra: getComputedStyle(el).boxShadow,
  }));
  expect(foco.outline !== "none" || foco.sombra !== "none").toBe(true);
  await botao.evaluate((el: HTMLElement) => el.blur());
}
