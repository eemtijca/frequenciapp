// Mede componentes em Chromium sem aplicação ou banco. Esta fixture NÃO monta
// next/font nem o contêiner de produção: usa fonte fallback e é só regressão
// local, não prova de legibilidade da interface real.
import path from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";

const requerer = createRequire(import.meta.url);
const caminho = requerer.resolve("vite", {
  paths: [path.dirname(requerer.resolve("vitest/package.json"))],
});
const { createServer } = await import(pathToFileURL(caminho).href);
let servidor: Awaited<ReturnType<typeof createServer>>;
let browser: Browser;
let url: string;
const cache = mkdtempSync(path.join(tmpdir(), "vite-legibilidade-mobile-"));
beforeAll(async () => {
  servidor = await createServer({
    configFile: false,
    cacheDir: cache,
    esbuild: { jsx: "automatic" },
    define: { "process.env": "{}" },
    resolve: {
      alias: {
        "next/navigation": path.resolve("tests/componentes/entrada/navegacao-falsa.ts"),
        "@": path.resolve("src"),
      },
    },
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**/*"] } },
  });
  await servidor.listen();
  const endereco = servidor.httpServer?.address();
  if (!endereco || typeof endereco === "string") throw new Error("Servidor indisponível");
  url = `http://127.0.0.1:${endereco.port}/tests/componentes/entrada/legibilidade.html`;
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
  await servidor?.close();
  expect(servidor.httpServer?.listening).toBe(false);
  rmSync(cache, { recursive: true, force: true });
});

async function aguardarTema(page: Page, tema: string) {
  await expect.poll(() => page.locator("html").getAttribute("data-mui-color-scheme")).toBe(tema);
}
it.each([
  ["light", 320],
  ["dark", 320],
  ["light", 390],
  ["dark", 390],
] as const)("placeholder inteiro e com ambos os formatos em %s a %i px", async (tema, largura) => {
  const page = await browser.newPage({
    viewport: { width: largura, height: 900 },
    colorScheme: tema,
  });
  try {
    await page.route("**/api/**", (rota) => rota.abort());
    await page.goto(url);
    await aguardarTema(page, tema);
    const input = page.getByLabel("E-mail ou identificador");
    const medida = await input.evaluate((el: HTMLInputElement) => {
      const estilo = getComputedStyle(el, "::placeholder");
      const campo = getComputedStyle(el);
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas indisponível");
      ctx.font = `${estilo.fontStyle} ${estilo.fontWeight} ${estilo.fontSize} ${estilo.fontFamily}`;
      return {
        texto: el.placeholder,
        textoPx:
          ctx.measureText(el.placeholder).width +
          Math.max(0, el.placeholder.length - 1) * (parseFloat(estilo.letterSpacing) || 0),
        disponivel: el.clientWidth - parseFloat(campo.paddingLeft) - parseFloat(campo.paddingRight),
        altura: el.getBoundingClientRect().height,
      };
    });
    expect(medida.texto).toMatch(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i);
    expect(medida.texto).toMatch(/\b\d+[a-z]-[a-z]+\b/i);
    expect(medida.altura).toBeGreaterThanOrEqual(44);
    expect(medida.textoPx, JSON.stringify(medida)).toBeLessThanOrEqual(medida.disponivel);
  } finally {
    await page.close();
  }
});

it.each([
  ["light", 320],
  ["dark", 320],
  ["light", 390],
  ["dark", 390],
  ["light", 1280],
  ["dark", 1280],
] as const)("data e dia legíveis, acessíveis e navegáveis em %s a %i px", async (tema, largura) => {
  const page = await browser.newPage({
    viewport: { width: largura, height: 900 },
    colorScheme: tema,
    reducedMotion: "reduce",
  });
  try {
    await page.route("**/api/**", (rota) => rota.abort());
    await page.goto(`${url}?chamada`);
    await aguardarTema(page, tema);
    const seletor = page.locator("#dia-frequencia");
    await seletor.waitFor();
    // O nome acessível começa pelo texto do campo e completa a data.
    expect(await seletor.getAttribute("aria-label")).toBe(
      "Data da chamada: Hoje, 2 nov, 02/11/2026, segunda-feira",
    );
    const caixa = await seletor.boundingBox();
    if (!caixa) throw new Error("Controle invisível");
    expect(caixa.height).toBeGreaterThanOrEqual(43.95);
    expect(caixa.x).toBeGreaterThanOrEqual(0);
    expect(caixa.x + caixa.width).toBeLessThanOrEqual(largura + 0.05);
    const data = await seletor.getByText("Hoje, 2 nov", { exact: true }).evaluate((el) => ({
      largura: el.clientWidth,
      total: el.scrollWidth,
      altura: el.getBoundingClientRect().height,
    }));
    expect(data.total).toBeLessThanOrEqual(data.largura);
    expect(data.altura, "uma linha").toBeLessThanOrEqual(24);
    await page.keyboard.press("Tab");
    await seletor.focus();
    expect(await seletor.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
    expect(
      await seletor.evaluate((el) => {
        const estilo = getComputedStyle(el);
        return estilo.outlineStyle !== "none" || estilo.boxShadow !== "none";
      }),
    ).toBe(true);
    await seletor.click();
    expect(await page.getByRole("dialog", { name: "Data da chamada" }).isVisible()).toBe(true);
    await page.keyboard.press("Escape");
  } finally {
    await page.close();
  }
});

it("troca o dia pelo calendário e mostra a data curta em uma linha", async () => {
  const page = await browser.newPage({
    viewport: { width: 320, height: 900 },
    colorScheme: "dark",
  });
  try {
    await page.route("**/api/**", (rota) => rota.abort());
    await page.goto(`${url}?chamada`);
    const seletor = page.locator("#dia-frequencia");
    await seletor.click();
    const dialogo = page.getByRole("dialog", { name: "Data da chamada" });
    await dialogo.getByRole("button", { name: "Mês anterior" }).click();
    await dialogo.locator('[data-dia="2026-10-31"]').click();
    await expect
      .poll(() => seletor.getAttribute("aria-label"))
      .toBe("Data da chamada: Sáb, 31 out, 31/10/2026, sábado");
    const altura = await seletor
      .getByText("Sáb, 31 out", { exact: true })
      .evaluate((el) => el.getBoundingClientRect().height);
    expect(altura).toBeLessThanOrEqual(24);
  } finally {
    await page.close();
  }
});
