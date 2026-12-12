// Identidade visual compartilhada: tipografia carregada, enquadramento,
// superfícies planas e alternativas acessíveis, com capturas sintéticas.
import {
  abrirConfiguracoesDaGestao,
  selecionarCadastroGestao,
} from "../../helpers/categorias-configuracoes";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { contraste, type Rgb } from "../../helpers/cor";
import { comBanco, criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { tituloResumoDoDia } from "../helpers/dia";
import {
  selecionarRelatorio,
  aguardarHidratacao,
  escolherTurmaNaChamada,
  painelAtivoDaVisao,
  trocarVisao,
} from "../helpers/pagina";

test.use({ serviceWorkers: "block", actionTimeout: 15_000 });

async function conferirEnquadramento(page: Page, autenticado: boolean): Promise<void> {
  const alvos = [page.locator("html"), page.locator("body")];
  if (autenticado) alvos.push(await painelAtivoDaVisao(page));
  for (const alvo of alvos) {
    const medidas = await alvo.evaluate((elemento) => ({
      elemento: elemento.tagName,
      largura: elemento.clientWidth,
      conteudo: elemento.scrollWidth,
    }));
    expect(medidas.conteudo, `Rolagem horizontal em ${medidas.elemento}`).toBeLessThanOrEqual(
      medidas.largura + 1,
    );
  }
}

async function conferirFonte(page: Page, elementos: Locator[]): Promise<void> {
  const fonte = await page.evaluate(async () => {
    await document.fonts.ready;
    return {
      corpo: getComputedStyle(document.body).fontFamily,
      carregada: Array.from(document.fonts).some(
        (face) =>
          /instrument/i.test(face.family) &&
          !/fallback/i.test(face.family) &&
          face.status === "loaded",
      ),
    };
  });
  expect(fonte.corpo).toMatch(/instrument/i);
  expect(fonte.carregada).toBe(true);
  for (const elemento of elementos) {
    await expect(elemento).toBeVisible();
    expect(await elemento.evaluate((no) => getComputedStyle(no).fontFamily)).toBe(fonte.corpo);
  }
}

async function capturar(
  page: Page,
  info: TestInfo,
  nome: string,
  autenticado = true,
): Promise<void> {
  await conferirEnquadramento(page, autenticado);
  const caminho = info.outputPath(`${nome}.png`);
  await page.screenshot({ path: caminho, animations: "disabled" });
  await info.attach(nome, { path: caminho, contentType: "image/png" });
}

async function abrirFormulario(page: Page): Promise<Locator> {
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Gestão", "gestao");
  await page.getByRole("button", { name: "Nova série", exact: true }).click();
  const dialogo = page.getByRole("dialog", { name: "Nova série", exact: true });
  await expect(dialogo).toBeVisible();
  return dialogo;
}

async function conferirSemDesfoque(page: Page): Promise<void> {
  const camadas = await page.evaluate(() =>
    Array.from(document.querySelectorAll("*"))
      .map((elemento) => {
        const css = getComputedStyle(elemento);
        return {
          elemento: elemento.tagName.toLowerCase(),
          classe: elemento.getAttribute("class") ?? "",
          filtro: css.backdropFilter || css.getPropertyValue("-webkit-backdrop-filter"),
        };
      })
      .filter((item) => item.filtro && item.filtro !== "none"),
  );
  expect(camadas).toEqual([]);
}

async function conferirSuperficieSolida(elemento: Locator): Promise<void> {
  const estilo = await elemento.evaluate((no) => {
    const css = getComputedStyle(no);
    const tela = document.createElement("canvas");
    tela.width = tela.height = 1;
    const desenho = tela.getContext("2d");
    if (!desenho) throw new Error("Não foi possível analisar as cores.");
    function cor(valor: string): number[] {
      if (!desenho) return [];
      desenho.clearRect(0, 0, 1, 1);
      desenho.fillStyle = valor;
      desenho.fillRect(0, 0, 1, 1);
      return Array.from(desenho.getImageData(0, 0, 1, 1).data);
    }
    return {
      filtro: css.backdropFilter || css.getPropertyValue("-webkit-backdrop-filter"),
      imagem: css.backgroundImage,
      fundo: cor(css.backgroundColor),
      texto: cor(css.color),
    };
  });
  expect(estilo.filtro).toBe("none");
  expect(estilo.imagem).toBe("none");
  expect(estilo.fundo[3]).toBe(255);
  const rgb = (cor: number[]): Rgb => [
    (cor[0] ?? 0) / 255,
    (cor[1] ?? 0) / 255,
    (cor[2] ?? 0) / 255,
  ];
  expect(contraste(rgb(estilo.texto), rgb(estilo.fundo))).toBeGreaterThanOrEqual(4.5);
}

test.describe("interface compartilhada", () => {
  test.beforeAll(async () => {
    await criarMassaE2E();
    await comBanco(async (cliente) => {
      await cliente.query(
        "insert into turmas (serie_id, nome) select id, 'B' from series where nome = 'E2E Ano'",
      );
      await cliente.query(
        `insert into alunos (nome, turma_id, turma_original_id, ordem, ativo)
         select 'E2E Aluno Três', t.id, t.id, 1, true
         from turmas t join series s on s.id = t.serie_id
         where s.nome = 'E2E Ano' and t.nome = 'B'`,
      );
    });
  });
  test.afterAll(limparMassaE2E);

  for (const tema of ["light", "dark"] as const) {
    test(`visões e entrada preservam fonte e largura no tema ${tema}`, async ({ page }, info) => {
      test.setTimeout(90_000);
      await page.emulateMedia({ colorScheme: tema, reducedMotion: "reduce" });
      await page.addInitScript(() => localStorage.setItem("theme", "system"));
      await page.goto("/");
      await aguardarHidratacao(page);
      await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", tema);

      for (const [rotulo, visao] of [
        ["Painel", "painel"],
        ["Chamada", "chamada"],
        ["Chamada Parcial", "chamada-parcial"],
        ["Saídas e Entradas", "saidas"],
        ["Relatórios", "relatorios"],
        ["Gestão", "gestao"],
      ] as const) {
        await trocarVisao(page, rotulo, visao);
        if (visao === "chamada") {
          const chamada = page.getByRole("region", { name: "Fazer chamada", exact: true });
          const grupoTurma = chamada.getByRole("group", { name: "Turma atual", exact: true });
          await expect.poll(async () => grupoTurma.count()).toBeGreaterThan(0);
          await escolherTurmaNaChamada(chamada, /E2E Ano A/);
          await expect(chamada.getByText("E2E Aluno Um", { exact: true })).toBeVisible();
          await conferirFonte(page, [
            chamada.getByRole("button", { name: tituloResumoDoDia(), exact: true }),
          ]);
          const data = chamada
            .getByRole("button", { name: /^Data da chamada:/ })
            .getByText(/^\d{2}\/\d{2}\/\d{4}$/);
          await expect(data).toBeVisible();
          expect(
            await data.evaluate((elemento) => {
              const limite = elemento.closest("button")?.getBoundingClientRect();
              const caixa = elemento.getBoundingClientRect();
              return Boolean(
                limite &&
                elemento.scrollWidth <= elemento.clientWidth + 1 &&
                caixa.left >= limite.left &&
                caixa.right <= limite.right,
              );
            }),
          ).toBe(true);
        }
        if (visao === "chamada-parcial") {
          await page.locator("#parcial-turma").click();
          await page.getByRole("option", { name: "E2E Ano A", exact: true }).click();
          await expect(
            page.getByRole("button", {
              name: "Registrar frequência parcial de E2E Aluno Um",
              exact: true,
            }),
          ).toBeVisible();
        }
        if (visao === "relatorios") await selecionarRelatorio(page, "Resumo");
        if (visao === "gestao") await abrirConfiguracoesDaGestao(page);
        await capturar(page, info, `${visao}-${tema}`);
      }

      await selecionarCadastroGestao(page, "Séries");
      await page.getByRole("button", { name: "Nova série", exact: true }).click();
      const dialogo = page.getByRole("dialog", { name: "Nova série", exact: true });
      await conferirFonte(page, [
        dialogo.getByRole("heading", { name: "Nova série", exact: true }),
        dialogo.getByLabel("Nome", { exact: true }),
        dialogo.getByRole("button", { name: "Cancelar", exact: true }),
      ]);
      await capturar(page, info, `formulario-${tema}`);
      await page.keyboard.press("Escape");
      await expect(dialogo).toBeHidden();

      await page.context().clearCookies();
      await page.goto("/");
      await aguardarHidratacao(page, "form button");
      await conferirFonte(page, [
        page.getByLabel("E-mail ou identificador"),
        page.getByRole("button", { name: "Entrar no sistema", exact: true }),
      ]);
      await capturar(page, info, `entrada-${tema}`, false);
    });
  }

  test("nenhuma camada usa desfoque em telas, menus e diálogos", async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await aguardarHidratacao(page);
    await conferirSemDesfoque(page);

    await trocarVisao(page, "Chamada", "chamada");
    await conferirSemDesfoque(page);

    await page.getByRole("button", { name: /^Mais/ }).first().click();
    await expect(page.getByRole("dialog", { name: "Mais" })).toBeVisible();
    await conferirSemDesfoque(page);
    await page.keyboard.press("Escape");

    const dialogo = await abrirFormulario(page);
    await conferirSemDesfoque(page);
    await conferirSuperficieSolida(dialogo);
    await capturar(page, info, "interface-plana");
    await page.keyboard.press("Escape");
    await expect(dialogo).toBeHidden();
  });

  test("as cores forçadas preservam leitura, foco e operação por teclado", async ({
    page,
    browserName,
  }, info) => {
    test.skip(browserName !== "chromium", "Cores forçadas verificadas no Chromium.");
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    const dialogo = await abrirFormulario(page);
    await conferirSuperficieSolida(dialogo);
    const nome = dialogo.getByLabel("Nome", { exact: true });
    await expect(nome).toBeFocused();
    expect(await nome.evaluate((elemento) => getComputedStyle(elemento).outlineStyle)).toBe("none");
    await page.keyboard.press("Shift+Tab");
    await expect(nome).not.toBeFocused();
    await page.keyboard.press("Tab");
    await expect(nome).toBeFocused();
    const foco = await nome.evaluate((elemento) => {
      const css = getComputedStyle(elemento);
      return { largura: Number.parseFloat(css.outlineWidth), estilo: css.outlineStyle };
    });
    expect(foco.largura).toBeGreaterThanOrEqual(2);
    expect(foco.estilo).toBe("solid");
    await capturar(page, info, "cores-forcadas");
    await page.keyboard.press("Escape");
    await expect(dialogo).toBeHidden();
  });
});
