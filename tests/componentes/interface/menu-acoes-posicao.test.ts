// Confere que os menus de ações não cobrem a barra inferior móvel nem o trilho desktop.
import { expect as conferirTela, type Browser } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { abrirChromium } from "../../apoio/navegador";
import { criarServidorFixture, type ServidorFixture } from "../../apoio/vite";

let servidor: ServidorFixture;
let navegador: Browser;

beforeAll(async () => {
  servidor = await criarServidorFixture("tests/componentes/interface/menu-acoes-posicao.html");
  navegador = await abrirChromium();
});

afterAll(async () => {
  try {
    await navegador?.close();
  } finally {
    await servidor?.fechar();
  }
});

it("abre o menu para cima sem cobrir a barra inferior no celular", async () => {
  const page = await navegador.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    serviceWorkers: "block",
  });
  try {
    await page.goto(servidor.url);
    await page.getByRole("button", { name: "Ações móveis", exact: true }).tap();
    const menu = page.getByRole("menu", { name: "Ações móveis", exact: true });
    await conferirTela(menu).toBeVisible();
    const caixa = await menu.boundingBox();
    const barra = await page.getByTestId("barra").boundingBox();
    expect(caixa && barra).toBeTruthy();
    if (!caixa || !barra) throw new Error("Menu ou barra inferior sem geometria");
    expect(caixa.y + caixa.height).toBeLessThanOrEqual(barra.y);
  } finally {
    await page.close();
  }
});

it("abre o menu para a direita sem invadir o trilho no desktop", async () => {
  const page = await navegador.newPage({
    viewport: { width: 1280, height: 844 },
    serviceWorkers: "block",
  });
  try {
    await page.goto(servidor.url);
    await page.getByRole("button", { name: "Ações da aula", exact: true }).click();
    const menu = page.getByRole("menu", { name: "Ações da aula", exact: true });
    await conferirTela(menu).toBeVisible();
    const caixa = await menu.boundingBox();
    const trilho = await page.getByTestId("trilho").boundingBox();
    expect(caixa && trilho).toBeTruthy();
    if (!caixa || !trilho) throw new Error("Menu ou trilho sem geometria");
    expect(caixa.x).toBeGreaterThanOrEqual(trilho.x + trilho.width);
  } finally {
    await page.close();
  }
});
