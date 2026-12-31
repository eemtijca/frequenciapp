// Verifica ações contextuais dos cadastros nos componentes reais e nos dois temas.
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  chromium,
  expect as expectTela,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { medirAreaToque } from "../../apoio/area-toque";
import { conferirRegistrosEmpilhados } from "../../apoio/linhas-cadastros";

const requireVitest = createRequire(import.meta.url);
const caminho = requireVitest.resolve("vite", {
  paths: [path.dirname(requireVitest.resolve("vitest/package.json"))],
});
const { createServer } = await import(pathToFileURL(caminho).href);
let servidor: Awaited<ReturnType<typeof createServer>>;
let browser: Browser;
let url: string;
const diretores = [
  {
    id: "diretor-1",
    nome: "Dora Teste",
    identificador: "dora.teste",
    ativo: true,
    estado: "em_uso",
    emitidaEm: null,
    expiraEm: null,
    primeiroUsoEm: null,
    revogadaEm: null,
    motivoRevogacao: null,
    turmas: [],
  },
  {
    id: "diretor-2",
    nome: "Eva Teste",
    identificador: "eva.teste",
    ativo: false,
    estado: "revogada",
    emitidaEm: null,
    expiraEm: null,
    primeiroUsoEm: null,
    revogadaEm: null,
    motivoRevogacao: null,
    turmas: [],
  },
] as const;

beforeAll(async () => {
  servidor = await createServer({
    configFile: false,
    cacheDir: path.join(tmpdir(), "vite-acoes-cadastros"),
    define: { "process.env": "{}" },
    esbuild: { jsx: "automatic" },
    resolve: { alias: { "@": path.resolve("src") } },
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**/*"] } },
  });
  await servidor.listen();
  const endereco = servidor.httpServer?.address();
  if (!endereco || typeof endereco === "string") throw new Error("Servidor indisponível");
  url = `http://127.0.0.1:${endereco.port}/tests/componentes/gestao/acoes-cadastros.html`;
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
  await servidor?.close();
});

async function conferirAcao(botao: Locator) {
  await botao.page().mouse.move(0, 0);
  await botao.waitFor({ state: "visible" });
  const estado = await botao.evaluate((el) => {
    const retangulo = el.getBoundingClientRect();
    const alvo = getComputedStyle(el, "::after");
    return {
      fundo: getComputedStyle(el).backgroundColor,
      largura: retangulo.width,
      altura: retangulo.height,
      alvoLargura: Number.parseFloat(alvo.width) || 0,
      alvoAltura: Number.parseFloat(alvo.height) || 0,
    };
  });
  expect(estado.fundo).toBe("rgba(0, 0, 0, 0)");
  expect(estado.largura).toBeGreaterThanOrEqual(40);
  expect(estado.altura).toBeGreaterThanOrEqual(40);
  if (estado.alvoLargura > 0) expect(estado.alvoLargura).toBeGreaterThanOrEqual(48);
  if (estado.alvoAltura > 0) expect(estado.alvoAltura).toBeGreaterThanOrEqual(48);
}

async function conferirPerigo(botao: Locator) {
  await expect
    .poll(() =>
      botao.evaluate((el) => {
        const amostra = document.createElement("span");
        amostra.style.color = "var(--template-palette-falta-texto)";
        el.appendChild(amostra);
        const resultado = getComputedStyle(el).color === getComputedStyle(amostra).color;
        amostra.remove();
        return resultado;
      }),
    )
    .toBe(true);
}

async function aguardarEsquema(page: Page, tema: "light" | "dark") {
  await expect
    .poll(() => page.locator("html").getAttribute("data-mui-color-scheme"), { timeout: 15000 })
    .toBe(tema);
}

async function conferirTema(botao: Locator, tema: "light" | "dark") {
  await botao.waitFor({ state: "visible" });
  await expect
    .poll(
      () =>
        botao.evaluate((el) =>
          getComputedStyle(el).getPropertyValue("--template-palette-background-default").trim(),
        ),
      { timeout: 15000 },
    )
    .toBe(tema === "dark" ? "#0B0F0C" : "#F7FAF5");
  expect(
    await botao
      .page()
      .evaluate(() => document.documentElement.getAttribute("data-mui-color-scheme")),
  ).toBe(tema);
}

function acoesDiretor(page: Page, nome: string) {
  const rotulo = `Ações de ${nome}`;
  return {
    gatilho: page.getByRole("button", { name: rotulo, exact: true }),
    menu: page.getByRole("menu", { name: rotulo, exact: true }),
  };
}

for (const tema of ["light", "dark"] as const) {
  for (const largura of [390, 1280]) {
    it(`ações de diretores sem fundo em ${tema} e ${largura}px`, async () => {
      const page = await browser.newPage({ viewport: { width: largura, height: 900 } });
      try {
        await page.route("**/api/diretores", (route) => route.fulfill({ json: { diretores } }));
        await page.goto(`${url}?aba=diretores&tema=${tema}`);
        await aguardarEsquema(page, tema);
        const dora = acoesDiretor(page, "Dora Teste");
        const eva = acoesDiretor(page, "Eva Teste");
        await conferirAcao(dora.gatilho);
        await conferirAcao(eva.gatilho);
        await conferirTema(dora.gatilho, tema);
        const principal = page.getByRole("button", { name: "Novo diretor" });
        expect(await principal.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
          "rgba(0, 0, 0, 0)",
        );
        await dora.gatilho.click();
        const itens = dora.menu.getByRole("menuitem");
        await expectTela(itens).toHaveCount(4);
        for (const [i, nome] of [
          "Editar",
          "Desativar",
          "Gerar nova palavra-chave",
          "Revogar palavra-chave",
        ].entries()) {
          await expectTela(itens.nth(i)).toHaveAccessibleName(nome);
        }
        await conferirPerigo(dora.menu.getByRole("menuitem", { name: "Revogar palavra-chave" }));
        for (const item of await itens.all()) {
          await expect
            .poll(async () => (await item.boundingBox())?.height ?? 0)
            .toBeGreaterThanOrEqual(48);
        }
        await page.keyboard.press("Escape");
        await expectTela(dora.gatilho).toBeFocused();
        await eva.gatilho.click();
        const itensEva = eva.menu.getByRole("menuitem");
        await expectTela(itensEva).toHaveCount(3);
        for (const [i, nome] of ["Editar", "Reativar", "Gerar nova palavra-chave"].entries()) {
          await expectTela(itensEva.nth(i)).toHaveAccessibleName(nome);
        }
        await expectTela(
          eva.menu.getByRole("menuitem", { name: "Gerar nova palavra-chave" }),
        ).toBeDisabled();
      } finally {
        await page.close();
      }
    });
    it(`ações de alunos sem fundo em ${tema} e ${largura}px`, async () => {
      const page = await browser.newPage({ viewport: { width: largura, height: 900 } });
      try {
        await page.goto(`${url}?aba=alunos&tema=${tema}`);
        await aguardarEsquema(page, tema);
        for (const nome of ["Ana Teste", "Bia Teste", "Caio Teste"]) {
          await conferirAcao(page.getByRole("button", { name: `Ações de ${nome}`, exact: true }));
        }
        await conferirTema(page.getByRole("button", { name: "Ações de Ana Teste" }), tema);
        await page.getByRole("button", { name: "Ações de Ana Teste", exact: true }).click();
        const menuAna = page.getByRole("menu", { name: "Ações de Ana Teste", exact: true });
        const itens = menuAna.getByRole("menuitem");
        await expect.poll(() => itens.count()).toBe(3);
        for (const [indice, nome] of ["Editar", "Desativar", "Excluir"].entries()) {
          expect(
            await itens
              .nth(indice)
              .and(menuAna.getByRole("menuitem", { name: nome, exact: true }))
              .count(),
          ).toBe(1);
        }
        await conferirPerigo(menuAna.getByRole("menuitem", { name: "Excluir", exact: true }));
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Ações de Caio Teste", exact: true }).click();
        const menuCaio = page.getByRole("menu", { name: "Ações de Caio Teste", exact: true });
        expect(
          await menuCaio
            .getByRole("menuitem", { name: "Reativar", exact: true })
            .getAttribute("aria-disabled"),
        ).toBe("true");
        await page.keyboard.press("Escape");
        const principal = page.getByRole("button", { name: "Novo aluno" });
        expect(await principal.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
          "rgba(0, 0, 0, 0)",
        );
      } finally {
        await page.close();
      }
    });
    it(`ações de séries sem fundo em ${tema} e ${largura}px`, async () => {
      const page = await browser.newPage({ viewport: { width: largura, height: 900 } });
      try {
        await page.goto(`${url}?tema=${tema}`);
        await aguardarEsquema(page, tema);
        const gatilho = page.getByRole("button", { name: "Ações de 1º ano", exact: true });
        await conferirAcao(gatilho);
        await conferirTema(gatilho, tema);
        await gatilho.click();
        const menu = page.getByRole("menu", { name: "Ações de 1º ano", exact: true });
        const itens = menu.getByRole("menuitem");
        await expectTela(itens).toHaveCount(2);
        await expectTela(itens.nth(0)).toHaveAccessibleName("Editar");
        await expectTela(itens.nth(1)).toHaveAccessibleName("Excluir");
        await conferirPerigo(menu.getByRole("menuitem", { name: "Excluir", exact: true }));
        await page.keyboard.press("Escape");
        await expectTela(gatilho).toBeFocused();
        const principal = page.getByRole("button", { name: "Nova série" });
        expect(await principal.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
          "rgba(0, 0, 0, 0)",
        );
      } finally {
        await page.close();
      }
    });
  }
}

it("edição, teclado e confirmação de exclusão de série são preservados", async () => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 900 },
    reducedMotion: "reduce",
  });
  const chamadas: string[] = [];
  try {
    await page.route("**/api/**", async (route) => {
      chamadas.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      await route.fulfill({ json: { ok: true } });
    });
    await page.goto(url);
    const gatilho = page.getByRole("button", { name: "Ações de 1º ano", exact: true });
    const menu = page.getByRole("menu", { name: "Ações de 1º ano", exact: true });
    const excluir = menu.getByRole("menuitem", { name: "Excluir", exact: true });
    await gatilho.focus();
    expect(await gatilho.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
    expect(
      await gatilho.evaluate((el) => {
        const estilo = getComputedStyle(el);
        return estilo.outlineStyle !== "none" || estilo.boxShadow !== "none";
      }),
    ).toBe(true);
    await page.keyboard.press("Enter");
    await expectTela(menu.getByRole("menuitem", { name: "Editar", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expectTela(page.getByRole("dialog", { name: "Editar série" })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();
    await expectTela(gatilho).toBeFocused();
    await gatilho.click();
    await excluir.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar" }).click();
    await expectTela(gatilho).toBeFocused();
    expect(chamadas).toEqual([]);
    await gatilho.click();
    await excluir.click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Excluir", exact: true })
      .click();
    await expect.poll(() => chamadas).toEqual(["DELETE /api/series/serie-1"]);
  } finally {
    await page.close();
  }
});

it("alunos mantêm edição, seleção e confirmações antes de alterar ou excluir", async () => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 900 },
    reducedMotion: "reduce",
  });
  const chamadas: { metodo: string; caminho: string; corpo: unknown }[] = [];
  const alteracao = Promise.withResolvers<void>();
  try {
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      chamadas.push({
        metodo: request.method(),
        caminho: new URL(request.url()).pathname,
        corpo: request.postDataJSON(),
      });
      if (request.method() === "PATCH" && request.url().endsWith("/api/alunos/aluno-1")) {
        await alteracao.promise;
      }
      await route.fulfill({ json: { ok: true } });
    });
    await page.goto(`${url}?aba=alunos`);
    async function acao(nome: string, item: string) {
      await page.getByRole("button", { name: `Ações de ${nome}`, exact: true }).click();
      await page
        .getByRole("menu", { name: `Ações de ${nome}`, exact: true })
        .getByRole("menuitem", { name: item, exact: true })
        .click();
    }
    await acao("Ana Teste", "Editar");
    await expect
      .poll(() => page.getByRole("dialog", { name: "Editar Ana Teste" }).isVisible())
      .toBe(true);
    await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();
    await acao("Ana Teste", "Desativar");
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar" }).click();
    expect(chamadas).toEqual([]);
    await acao("Ana Teste", "Desativar");
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Desativar", exact: true })
      .click();
    await expect
      .poll(() => chamadas)
      .toEqual([{ metodo: "PATCH", caminho: "/api/alunos/aluno-1", corpo: { ativo: false } }]);
    const gatilhoAna = page.getByRole("button", { name: "Ações de Ana Teste", exact: true });
    const menuAna = page.getByRole("menu", { name: "Ações de Ana Teste", exact: true });
    await gatilhoAna.click();
    await expectTela(menuAna.getByRole("menuitem", { name: "Editar", exact: true })).toBeFocused();
    await expectTela(
      menuAna.getByRole("menuitem", { name: "Desativar", exact: true }),
    ).toBeDisabled();
    await expectTela(
      menuAna.getByRole("menuitem", { name: "Excluir", exact: true }),
    ).toBeDisabled();
    await page.keyboard.press("ArrowDown");
    await expectTela(menuAna.getByRole("menuitem", { name: "Editar", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expectTela(gatilhoAna).toBeFocused();
    expect(chamadas).toHaveLength(1);
    alteracao.resolve();
    await gatilhoAna.click();
    await expectTela(
      menuAna.getByRole("menuitem", { name: "Desativar", exact: true }),
    ).toBeEnabled();
    await menuAna.getByRole("menuitem", { name: "Excluir", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar" }).click();
    expect(chamadas).toHaveLength(1);
    await acao("Ana Teste", "Excluir");
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Excluir", exact: true })
      .click();
    await expect.poll(() => chamadas.length).toBe(2);
    expect(chamadas[1]).toMatchObject({ metodo: "DELETE", caminho: "/api/alunos/aluno-1" });
    await acao("Bia Teste", "Reativar");
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar" }).click();
    expect(chamadas).toHaveLength(2);
    await acao("Bia Teste", "Reativar");
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Reativar", exact: true })
      .click();
    await expect.poll(() => chamadas.length).toBe(3);
    expect(chamadas[2]).toEqual({
      metodo: "PATCH",
      caminho: "/api/alunos/aluno-2",
      corpo: { ativo: true },
    });
    await page.getByRole("button", { name: "Definir origem" }).click();
    expect(await page.getByRole("button", { name: "Ações de Ana Teste" }).count()).toBe(0);
    await page.getByRole("button", { name: "Selecionar Ana Teste" }).click();
    expect(
      await page.getByRole("button", { name: "Selecionar Ana Teste" }).getAttribute("aria-pressed"),
    ).toBe("true");
  } finally {
    alteracao.resolve();
    await page.close();
  }
});

it("diretores mantêm acesso contextual e confirmação de revogação com motivo", async () => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 900 },
    reducedMotion: "reduce",
  });
  const chamadas: { metodo: string; caminho: string; corpo: unknown }[] = [];
  try {
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      if (request.method() === "GET") {
        await route.fulfill({ json: { diretores } });
        return;
      }
      chamadas.push({
        metodo: request.method(),
        caminho: new URL(request.url()).pathname,
        corpo: request.postDataJSON(),
      });
      await route.fulfill({ json: { ok: true } });
    });
    await page.goto(`${url}?aba=diretores`);
    const { gatilho, menu } = acoesDiretor(page, "Dora Teste");
    await gatilho.click();
    await menu.getByRole("menuitem", { name: "Editar", exact: true }).click();
    const edicao = page.getByRole("dialog", { name: "Editar Dora Teste" });
    await expectTela(edicao).toBeVisible();
    await edicao.getByRole("button", { name: "Cancelar" }).click();
    await expectTela(gatilho).toBeFocused();
    await gatilho.click();
    await menu.getByRole("menuitem", { name: "Revogar palavra-chave", exact: true }).click();
    const dialogo = page.getByRole("dialog", {
      name: "Revogar a palavra-chave de Dora Teste?",
    });
    await dialogo.waitFor();
    expect(await dialogo.getByRole("button", { name: "Revogar", exact: true }).isDisabled()).toBe(
      true,
    );
    await dialogo.getByLabel("Motivo").fill("Teste");
    await dialogo.getByRole("button", { name: "Cancelar" }).click();
    expect(chamadas).toEqual([]);
    await expectTela(gatilho).toBeFocused();
    await gatilho.click();
    await menu.getByRole("menuitem", { name: "Revogar palavra-chave", exact: true }).click();
    expect(await dialogo.getByLabel("Motivo").inputValue()).toBe("");
    await dialogo.getByLabel("Motivo").fill("Teste de revogação");
    await dialogo.getByRole("button", { name: "Revogar", exact: true }).click();
    await expect
      .poll(() => chamadas)
      .toEqual([
        {
          metodo: "POST",
          caminho: "/api/diretores/diretor-1/revogar",
          corpo: { motivo: "Teste de revogação" },
        },
      ]);
    await expect.poll(() => dialogo.isVisible()).toBe(false);
    await gatilho.click();
    await menu.getByRole("menuitem", { name: "Desativar", exact: true }).click();
    await expect.poll(() => chamadas.length).toBe(2);
    expect(chamadas[1]).toEqual({
      metodo: "PATCH",
      caminho: "/api/diretores/diretor-1",
      corpo: { ativo: false },
    });
  } finally {
    await page.close();
  }
});

it.each([320, 390])("Revisão 5C: registros consecutivos de Diretores a %i px", async (width) => {
  const page = await browser.newPage({ viewport: { width, height: 1000 } });
  const registrosLongos = [
    {
      ...diretores[0],
      nome: "Diretora".repeat(10),
      identificador: "acompanhamento".repeat(2),
      turmas: [
        {
          id: "vinculo-1",
          turmaId: "turma-1",
          turma: "Turma de referência do acompanhamento no contraturno",
          inicio: "2026-03-10",
          fim: null,
        },
      ],
    },
    diretores[1],
  ];
  try {
    await page.route("**/api/diretores", (rota) =>
      rota.request().method() === "GET"
        ? rota.fulfill({ json: { diretores: registrosLongos } })
        : rota.abort(),
    );
    await page.goto(`${url}?aba=diretores`);
    const registros = registrosLongos.map(({ nome, identificador }) => {
      const linha = page.getByRole("row").filter({ hasText: identificador });
      return {
        linha,
        editar: linha.getByRole("button", { name: `Ações de ${nome}`, exact: true }),
      };
    });
    for (const { editar } of registros) await editar.waitFor();
    await conferirRegistrosEmpilhados(registros);
  } finally {
    await page.close();
  }
});

it("a emissão e a reemissão usam os menus contextuais e a reemissão pede confirmação", async () => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 900 },
    reducedMotion: "reduce",
  });
  const chamadas: string[] = [];
  try {
    await page.route("**/api/**", (rota) => {
      const pedido = rota.request();
      const chamada = `${pedido.method()} ${new URL(pedido.url()).pathname}`;
      chamadas.push(chamada);
      return chamada === "GET /api/diretores"
        ? rota.fulfill({
            json: {
              diretores: [diretores[0], { ...diretores[1], ativo: true, estado: "sem_palavra" }],
            },
          })
        : rota.abort();
    });
    await page.goto(`${url}?aba=diretores`);
    const dora = page.getByRole("row").filter({ hasText: "dora.teste" });
    const eva = page.getByRole("row").filter({ hasText: "eva.teste" });
    const doraAcoes = acoesDiretor(page, "Dora Teste");
    const evaAcoes = acoesDiretor(page, "Eva Teste");
    await expectTela(dora.getByRole("button", { name: "Ações de Dora Teste" })).toBeVisible();
    await expectTela(eva.getByRole("button", { name: "Ações de Eva Teste" })).toBeVisible();
    await doraAcoes.gatilho.focus();
    await page.keyboard.press("Enter");
    await doraAcoes.menu.getByRole("menuitem", { name: "Gerar nova palavra-chave" }).press("Enter");
    const confirmacao = page.getByRole("alertdialog", {
      name: "Gerar nova palavra-chave para Dora Teste?",
    });
    const cancelar = confirmacao.getByRole("button", { name: "Cancelar" });
    await expectTela(cancelar).toBeFocused();
    await cancelar.click();
    await expectTela(doraAcoes.gatilho).toBeFocused();
    await evaAcoes.gatilho.click();
    await expectTela(
      evaAcoes.menu.getByRole("menuitem", { name: "Gerar palavra-chave", exact: true }),
    ).toBeEnabled();
    await expectTela(
      evaAcoes.menu.getByRole("menuitem", { name: "Revogar palavra-chave", exact: true }),
    ).toHaveCount(0);
    expect(chamadas).toEqual(["GET /api/diretores"]);
  } finally {
    await page.close();
  }
});

it("5C: a 320 px o vínculo e a situação ficam legíveis antes das ações", async () => {
  const page = await browser.newPage({
    viewport: { width: 320, height: 760 },
    timezoneId: "UTC",
    reducedMotion: "reduce",
  });
  const nome = "Diretora".repeat(10);
  const identificador = "acompanhamento".repeat(2) + "estudantes";
  const motivo = "Fim de acompanhamento na turma de referência do período anterior.";
  const turma = "Turma de referência do acompanhamento no contraturno";
  const chamadas: string[] = [];
  try {
    await page.route("**/api/**", async (route) => {
      const pedido = route.request();
      const chamada = `${pedido.method()} ${new URL(pedido.url()).pathname}`;
      chamadas.push(chamada);
      if (chamada !== "GET /api/diretores") {
        await route.abort();
        return;
      }
      await route.fulfill({
        json: {
          diretores: [
            {
              ...diretores[0],
              nome,
              identificador,
              estado: "revogada",
              motivoRevogacao: motivo,
              turmas: [
                { id: "vinculo-1", turmaId: "turma-1", turma, inicio: "2026-03-10", fim: null },
              ],
            },
            {
              ...diretores[1],
              ativo: true,
              estado: "emitida",
              expiraEm: "2026-04-10T12:00:00.000Z",
            },
          ],
        },
      });
    });
    await page.goto(`${url}?aba=diretores&tema=dark`);
    const registro = page.getByRole("row").filter({ hasText: identificador });
    const { gatilho, menu } = acoesDiretor(page, nome);
    await expectTela(gatilho).toBeVisible();
    expect(await registro.getByText("Revogada", { exact: true }).isVisible()).toBe(true);
    expect(await page.getByText(/palavra válida até 10\/04\/2026/i).isVisible()).toBe(true);
    for (const texto of [nome, identificador, turma, motivo]) {
      const leitura = await registro
        .getByText(texto, { exact: texto === nome || texto === identificador })
        .evaluate((el) => {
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
    const tabela = page.getByRole("table");
    expect(
      await tabela.evaluate((el) => {
        const area = el.parentElement;
        return area !== null && area.scrollWidth === area.clientWidth;
      }),
    ).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    const toque = await medirAreaToque(gatilho);
    expect(toque.width).toBeGreaterThanOrEqual(48);
    expect(toque.height).toBeGreaterThanOrEqual(48);
    expect(toque.recebeToque).toBe(true);
    const caixa = await gatilho.boundingBox();
    expect(caixa && caixa.x >= 0 && caixa.x + caixa.width <= 320).toBe(true);
    await gatilho.focus();
    await page.keyboard.press("Enter");
    await expectTela(menu).toBeVisible();
    const quadros = await menu.boundingBox();
    expect(quadros && quadros.x >= 0 && quadros.x + quadros.width <= 320).toBe(true);
    await menu.getByRole("menuitem", { name: "Gerar nova palavra-chave" }).press("Enter");
    const confirmacao = page.getByRole("alertdialog", {
      name: `Gerar nova palavra-chave para ${nome}?`,
    });
    await confirmacao.getByRole("button", { name: "Cancelar" }).click();
    await expectTela(gatilho).toBeFocused();
    await page.keyboard.press("Enter");
    await menu.getByRole("menuitem", { name: "Editar", exact: true }).press("Enter");
    const dialogo = page.getByRole("dialog", { name: `Editar ${nome}` });
    expect(await dialogo.getByLabel("Identificador de acesso").isDisabled()).toBe(true);
    const turmaMarcada = dialogo.getByRole("checkbox", { name: "1º ano A" });
    expect(await turmaMarcada.isChecked()).toBe(true);
    await turmaMarcada.focus();
    await page.keyboard.press("Space");
    expect(await turmaMarcada.isChecked()).toBe(false);
    const data = dialogo.getByRole("button", { name: /^Data de início do acompanhamento/ });
    await data.focus();
    await page.keyboard.press("Enter");
    const dia = page.getByRole("button", { name: "9 de março de 2026", exact: true });
    await dia.focus();
    await page.keyboard.press("Enter");
    expect(await data.getAttribute("aria-label")).toContain("09/03/2026");
    await dialogo.getByRole("button", { name: "Cancelar" }).click();
    await expectTela(gatilho).toBeFocused();

    // Simula a largura que o trilho de 240 px subtrai do painel a partir de 1024 px, sem montar o shell.
    // Com 16 px de margem de cada lado, o conteúdo fica abaixo de 640 px até 671 px de tela.
    await page.addStyleTag({
      content: "@media (min-width: 1024px) { main { margin-inline-start: 240px; } }",
    });
    const medidas = [
      { tela: 390, empilha: true },
      { tela: 640, empilha: true },
      { tela: 671, empilha: true },
      { tela: 672, empilha: false },
      { tela: 1023, empilha: false },
      { tela: 1024, empilha: false },
      { tela: 1440, empilha: false },
    ];
    for (const { tela, empilha } of medidas) {
      await page.setViewportSize({ width: tela, height: 760 });
      const identidade = await registro.getByRole("rowheader").boundingBox();
      const acoes = await registro.getByRole("cell").boundingBox();
      expect(identidade && acoes && acoes.y >= identidade.y + identidade.height - 1).toBe(empilha);
      await expectTela(gatilho).toHaveCount(1);
      await expectTela(gatilho).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(tela);
    }
    expect(chamadas).toEqual(["GET /api/diretores"]);
  } finally {
    await page.close();
  }
});
