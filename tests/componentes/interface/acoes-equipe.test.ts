// Verifica a apresentação e a confirmação das ações da equipe no navegador.
import { chromium, expect as expectTela, type Browser } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { medirAreaToque } from "../../apoio/area-toque";
import { conferirRegistrosEmpilhados } from "../../apoio/linhas-cadastros";
import { criarServidorFixture, type ServidorFixture } from "../../apoio/vite";

let servidor: ServidorFixture;
let browser: Browser;
beforeAll(async () => {
  servidor = await criarServidorFixture("tests/componentes/interface/acoes-equipe.html");
  browser = await chromium.launch({ headless: true });
}, 120000);
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    await servidor?.fechar();
  }
});

it.each([320, 390])("Revisão 5C: registros consecutivos da Equipe a %i px", async (width) => {
  const page = await browser.newPage({ viewport: { width, height: 1000 } });
  const usuarios = [
    {
      id: "coord",
      nome: "Coordenadora".repeat(7),
      email: `${"equipe".repeat(9)}@escola.exemplo`,
      papel: "COORDENACAO",
      ativo: true,
    },
    { id: "admin", nome: "Direção", email: "direcao@escola.exemplo", papel: "ADMIN", ativo: true },
  ];
  try {
    await page.route("**/api/usuarios", (rota) =>
      rota.request().method() === "GET" ? rota.fulfill({ json: { usuarios } }) : rota.abort(),
    );
    await page.goto(servidor.url);
    const registros = usuarios.map(({ nome, email }) => {
      const linha = page.getByRole("row").filter({ hasText: email });
      return {
        linha,
        editar: linha.getByRole("button", {
          name: nome === "Direção" ? `Editar conta de ${nome}` : `Ações de ${nome}`,
          exact: true,
        }),
      };
    });
    for (const { editar } of registros) await editar.waitFor();
    await conferirRegistrosEmpilhados(registros);
  } finally {
    await page.close();
  }
});

it("5C: a 320 px a conta longa e suas ações cabem e cancelar não grava", async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 760 } });
  const nome = "Coordenadora".repeat(7);
  const email = `${"frequencia".repeat(6)}@escola.exemplo`;
  const chamadas: string[] = [];
  try {
    await page.route("**/api/**", async (route) => {
      const pedido = route.request();
      const chamada = `${pedido.method()} ${new URL(pedido.url()).pathname}`;
      chamadas.push(chamada);
      if (chamada !== "GET /api/usuarios") {
        await route.abort();
        return;
      }
      await route.fulfill({
        json: {
          usuarios: [
            { id: "coord", nome, email, papel: "COORDENACAO", ativo: false },
            {
              id: "admin",
              nome: "Direção",
              email: "direcao@escola.exemplo",
              papel: "ADMIN",
              ativo: true,
            },
          ],
        },
      });
    });
    await page.goto(servidor.url);
    const gatilho = page.getByRole("button", { name: `Ações de ${nome}`, exact: true });
    await expectTela(gatilho).toBeVisible();
    const painel = page.getByRole("main");
    const conta = page.getByRole("row").filter({ hasText: email });
    expect(await conta.getByText("Coordenação", { exact: true }).isVisible()).toBe(true);
    expect(await conta.getByText("desativada", { exact: true }).isVisible()).toBe(true);
    expect(await page.getByText("Você", { exact: true }).isVisible()).toBe(true);
    const propria = page.getByRole("row").filter({ hasText: "direcao@escola.exemplo" });
    await expectTela(propria.getByRole("button")).toHaveCount(1);
    await expectTela(
      propria.getByRole("button", { name: "Editar conta de Direção" }),
    ).toBeVisible();
    for (const texto of [nome, email]) {
      const leitura = await conta.getByText(texto, { exact: true }).evaluate((el) => {
        const faixa = document.createRange();
        faixa.selectNodeContents(el);
        const quadro = faixa.getBoundingClientRect();
        const caixa = el.getBoundingClientRect();
        return (
          quadro.left >= 0 &&
          quadro.right <= document.documentElement.clientWidth &&
          quadro.right <= caixa.right + 1 &&
          el.scrollWidth <= el.clientWidth + 1
        );
      });
      expect(leitura, "texto integral sem rolagem").toBe(true);
    }
    const tabela = painel.getByRole("table");
    expect(
      await tabela.evaluate((el) => {
        const area = el.parentElement;
        return area !== null && area.scrollWidth === area.clientWidth;
      }),
    ).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await expectTela(conta.getByRole("button")).toHaveCount(1);
    const toque = await medirAreaToque(gatilho);
    expect(toque.width).toBeGreaterThanOrEqual(48);
    expect(toque.height).toBeGreaterThanOrEqual(48);
    const caixa = await gatilho.boundingBox();
    expect(caixa && caixa.x >= 0 && caixa.x + caixa.width <= 320).toBe(true);
    await gatilho.focus();
    expect(await gatilho.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: `Ações de ${nome}`, exact: true });
    const itens = menu.getByRole("menuitem");
    await expectTela(itens).toHaveCount(3);
    for (const [i, nome] of ["Editar", "Reativar", "Excluir"].entries()) {
      await expectTela(itens.nth(i)).toHaveAccessibleName(nome);
    }
    await expectTela(menu.getByRole("menuitem", { name: "Editar", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expectTela(gatilho).toBeFocused();
    await page.keyboard.press("Enter");
    await expectTela(menu.getByRole("menuitem", { name: "Editar", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    const dialogo = page.getByRole("dialog", { name: `Editar ${nome}` });
    const campo = dialogo.getByLabel("E-mail de acesso");
    expect(await campo.inputValue()).toBe(email);
    await campo.fill("mudanca@escola.exemplo");
    await page.keyboard.press("Escape");
    await expectTela(gatilho).toBeFocused();
    expect(chamadas).toEqual(["GET /api/usuarios"]);
  } finally {
    await page.close();
  }
});
for (const tema of ["light", "dark"] as const) {
  it(`ações de contas sem fundos repetidos em ${tema}`, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      let alteracoes = 0;
      await page.route("**/api/usuarios**", async (route) => {
        if (route.request().method() !== "GET") alteracoes += 1;
        await route.fulfill({
          json: {
            usuarios: [
              {
                id: "admin",
                nome: "Direção",
                email: "direcao@escola.exemplo",
                papel: "ADMIN",
                ativo: true,
              },
              {
                id: "coord",
                nome: "Demo",
                email: "demo@escola.exemplo",
                papel: "COORDENACAO",
                ativo: true,
              },
            ],
          },
        });
      });
      await page.goto(servidor.url);
      await page.evaluate(
        (valor) => document.documentElement.setAttribute("data-mui-color-scheme", valor),
        tema,
      );
      const gatilho = page.getByRole("button", { name: "Ações de Demo", exact: true });
      await gatilho.waitFor({ timeout: 90000 });
      await page.mouse.move(0, 0);
      await expectTela(gatilho).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      const toque = await medirAreaToque(gatilho);
      expect(toque.width).toBeGreaterThanOrEqual(48);
      expect(toque.height).toBeGreaterThanOrEqual(48);
      const principal = page.getByRole("button", { name: "Nova conta" });
      expect(await principal.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
        "rgba(0, 0, 0, 0)",
      );
      await gatilho.focus();
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu", { name: "Ações de Demo", exact: true });
      const itens = menu.getByRole("menuitem");
      await expectTela(itens).toHaveCount(3);
      for (const [i, nome] of ["Editar", "Desativar", "Excluir"].entries()) {
        await expectTela(itens.nth(i)).toHaveAccessibleName(nome);
      }
      const excluir = menu.getByRole("menuitem", { name: "Excluir", exact: true });
      await page.keyboard.press("End");
      await expectTela(excluir).toBeFocused();
      await page.keyboard.press("Enter");
      const dialogo = page.getByRole("alertdialog", { name: "Excluir a conta de Demo?" });
      const cancelar = dialogo.getByRole("button", { name: "Cancelar" });
      await expectTela(cancelar).toBeFocused();
      await cancelar.click();
      expect(alteracoes).toBe(0);
      await expectTela(gatilho).toBeFocused();
    } finally {
      await page.close();
    }
  }, 120000);
}

it("o último administrador ativo não pode ser desativado ou excluído pelo menu", async () => {
  const page = await browser.newPage();
  try {
    await page.route("**/api/usuarios", (rota) =>
      rota.fulfill({
        json: {
          usuarios: [
            {
              id: "outro-admin",
              nome: "Outro admin",
              email: "outro@escola.exemplo",
              papel: "ADMIN",
              ativo: true,
            },
          ],
        },
      }),
    );
    await page.goto(servidor.url);
    await page.getByRole("button", { name: "Ações de Outro admin", exact: true }).click();
    const menu = page.getByRole("menu", { name: "Ações de Outro admin", exact: true });
    await expectTela(menu.getByRole("menuitem", { name: "Editar", exact: true })).toBeEnabled();
    for (const nome of ["Desativar", "Excluir"]) {
      const item = menu.getByRole("menuitem", { name: nome, exact: true });
      await expectTela(item).toBeDisabled();
      await expectTela(item).toHaveAccessibleDescription(
        "A escola precisa de ao menos um administrador ativo.",
      );
    }
  } finally {
    await page.close();
  }
});

it("bloqueia as ações de estado da conta ocupada e preserva o foco na releitura", async () => {
  const page = await browser.newPage();
  const pausa = Promise.withResolvers<void>();
  const conta = { id: "coord", nome: "Demo", email: "demo@escola.exemplo", papel: "COORDENACAO" };
  let ativo = true;
  const alteracoes: unknown[] = [];
  try {
    await page.route("**/api/usuarios", (rota) =>
      rota.fulfill({ json: { usuarios: [{ ...conta, ativo }] } }),
    );
    await page.route("**/api/usuarios/coord", async (rota) => {
      const pedido = rota.request();
      alteracoes.push({ metodo: pedido.method(), corpo: pedido.postDataJSON() });
      await pausa.promise;
      ativo = false;
      await rota.fulfill({ json: { usuario: { ...conta, ativo } } });
    });
    await page.goto(servidor.url);
    const gatilho = page.getByRole("button", { name: "Ações de Demo", exact: true });
    const menu = page.getByRole("menu", { name: "Ações de Demo", exact: true });
    await gatilho.click();
    await menu.getByRole("menuitem", { name: "Desativar", exact: true }).click();
    await expect.poll(() => alteracoes).toEqual([{ metodo: "PATCH", corpo: { ativo: false } }]);
    await expectTela(gatilho).toBeFocused();
    await page.keyboard.press("Enter");
    for (const nome of ["Desativar", "Excluir"]) {
      await expectTela(menu.getByRole("menuitem", { name: nome, exact: true })).toBeDisabled();
    }
    await expectTela(menu.getByRole("menuitem", { name: "Editar", exact: true })).toBeEnabled();
    await page.keyboard.press("Escape");
    await expectTela(gatilho).toBeFocused();
    pausa.resolve();
    await expectTela(page.getByText("desativada", { exact: true })).toBeVisible();
    await expectTela(gatilho).toBeFocused();
    await page.keyboard.press("Enter");
    await expectTela(menu.getByRole("menuitem", { name: "Reativar", exact: true })).toBeEnabled();
    expect(alteracoes).toHaveLength(1);
  } finally {
    pausa.resolve();
    await page.close();
  }
});
