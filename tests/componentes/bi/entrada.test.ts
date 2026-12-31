// Preserva a entrada pública do BI e verifica a composição em temas e larguras distintos.
import { join } from "node:path";
import { chromium, expect, type Browser } from "@playwright/test";
import { afterAll, beforeAll, it } from "vitest";
import { medirAreaToque } from "../../apoio/area-toque";
import { criarServidorFixture, type ServidorFixture } from "../../apoio/vite";
import { RECURSOS_BI } from "@/domain/bi";

let servidor: ServidorFixture;
let navegador: Browser;
beforeAll(async () => {
  servidor = await criarServidorFixture("tests/componentes/bi/atualizacao.html");
  navegador = await chromium.launch();
});
afterAll(async () => {
  await navegador?.close();
  await servidor?.fechar();
});

it.each([
  [320, "light"],
  [390, "dark"],
  [1440, "light"],
  [1440, "dark"],
] as const)(
  "entrada do BI cabe em %i px (%s) e preserva o acesso por chave",
  async (width, colorScheme) => {
    const page = await navegador.newPage({
      viewport: { width, height: width < 640 ? 844 : 900 },
      colorScheme,
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    const erros: string[] = [];
    page.on("pageerror", (erro) => erros.push(erro.name));
    const chaveSintetica = `fbi_${"z".repeat(43)}`;
    const consultas: { metodo: string; credencialCorreta: boolean }[] = [];
    try {
      await page.route("**/api/bi?*", async (rota) => {
        const pedido = rota.request();
        consultas.push({
          metodo: pedido.method(),
          credencialCorreta: pedido.headers().authorization === `Bearer ${chaveSintetica}`,
        });
        const parametros = new URL(pedido.url()).searchParams;
        await rota.fulfill({
          json: {
            recurso: parametros.get("recurso"),
            linhas: [],
            pagina: 1,
            proximaPagina: null,
            consultadoEm: "2026-10-09T12:00:00Z",
            escopo: {},
            recursos: RECURSOS_BI,
          },
        });
      });
      const fontes = process.env.FONTES_BI_ENTRADA;
      if (fontes) {
        for (const arquivo of ["instrument", "wix"]) {
          await page.route(`**/fonte-qa-${arquivo}.woff2`, (rota) =>
            rota.fulfill({ path: join(fontes, `${arquivo}.woff2`), contentType: "font/woff2" }),
          );
        }
      }
      await page.goto(servidor.url);
      if (fontes) {
        // Na aplicação, next/font fornece as mesmas fontes ao layout raiz.
        await page.addStyleTag({
          content: `
          @font-face { font-family: InstrumentQA; src: url('/fonte-qa-instrument.woff2'); font-weight: 400 700; }
          @font-face { font-family: WixQA; src: url('/fonte-qa-wix.woff2'); font-weight: 600 700; }
          html { --font-instrument: InstrumentQA; --font-wix: WixQA; }
        `,
        });
      }
      await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", colorScheme);
      const regiao = page.getByRole("region", { name: "Abrir análises da escola", exact: true });
      const titulo = regiao.getByRole("heading", { name: "Abrir análises da escola", exact: true });
      const form = regiao.getByRole("form", { name: "Acesso com chave", exact: true });
      const entrada = form.getByLabel("Chave de acesso", { exact: true });
      const entrar = form.getByRole("button", { name: "Testar e entrar", exact: true });
      const offline = form.getByRole("checkbox", { name: /^Guardar chave e consultas/ });
      await expect(entrada).toBeEnabled();
      await expect(entrada).toHaveAccessibleDescription(/Gestão.*FrequenciBI/);
      await expect(offline).not.toBeChecked();
      await expect(offline).toHaveAccessibleDescription(
        /até sete dias.*dispositivo compartilhado/i,
      );
      await expect(entrar).toBeDisabled();
      await expect(page.getByRole("link", { name: "Voltar ao FrequenciApp" })).toHaveAttribute(
        "href",
        "/",
      );
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      if (fontes) {
        const prontas = await page.evaluate(async () => {
          const [instrument, wix] = await Promise.all([
            document.fonts.load("400 14px InstrumentQA"),
            document.fonts.load("700 24px WixQA"),
          ]);
          return instrument[0]?.status === "loaded" && wix[0]?.status === "loaded";
        });
        expect(prontas).toBe(true);
      }
      const [painel, formulario, chamada, botao] = await Promise.all(
        [regiao, form, titulo, entrar].map((alvo) => alvo.boundingBox()),
      );
      if (!painel || !formulario || !chamada || !botao) throw new Error("Entrada incompleta");
      expect(painel.x).toBeGreaterThanOrEqual(0);
      expect(painel.x + painel.width).toBeLessThanOrEqual(width);
      expect((await medirAreaToque(entrar)).height).toBeGreaterThanOrEqual(48);
      if (width >= 768) {
        expect(painel.width).toBeGreaterThanOrEqual(900);
        expect(painel.x * 2 + painel.width).toBeCloseTo(width, 0);
        expect(chamada.x + chamada.width).toBeLessThan(formulario.x + 1);
      } else {
        expect(chamada.y + chamada.height).toBeLessThan(formulario.y);
        expect(botao.y + botao.height).toBeLessThanOrEqual(844);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      if (process.env.CAPTURAS_BI_ENTRADA) {
        await page.screenshot({
          path: join(process.env.CAPTURAS_BI_ENTRADA, `entrada-${width}-${colorScheme}.png`),
        });
      }

      await entrada.fill(chaveSintetica);
      await expect(entrada).toHaveAttribute("type", "password");
      await form.getByRole("button", { name: "Mostrar chave de acesso" }).click();
      await expect(entrada).toHaveAttribute("type", "text");
      await form.getByRole("button", { name: "Ocultar chave de acesso" }).click();
      await expect(entrada).toHaveAttribute("type", "password");
      expect(consultas).toEqual([]);
      await entrada.press("Enter");
      await expect(page.getByRole("button", { name: "Atualizar dados" })).toBeVisible();
      await expect(form).toHaveCount(0);
      expect(consultas.length).toBeGreaterThan(0);
      expect(consultas.every((q) => q.metodo === "GET" && q.credencialCorreta)).toBe(true);
      expect(new URL(page.url()).search).not.toContain(chaveSintetica);
      const persistiu = await page.evaluate(
        (chave) => Object.values(localStorage).some((v) => v.includes(chave)),
        chaveSintetica,
      );
      expect(persistiu).toBe(false);
      expect(erros).toEqual([]);
    } finally {
      await page.close();
    }
  },
);
