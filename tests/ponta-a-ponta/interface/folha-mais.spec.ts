// Folha "Mais" do celular: foco, teclado, gesto de fechar, conta e rascunho da Chamada.
import { expect, test, type Locator } from "@playwright/test";
import { ADMIN_E2E, COORD_E2E, criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { definirProvasNaNavegacao } from "../helpers/configuracoes";
import { entrarAdmin } from "../helpers/auth";
import { TOKENS_LAYOUT } from "@/theme/layout";
import {
  abrirFolhaMais,
  abrirMenuConta,
  abrirNavegacao,
  aguardarHidratacao,
  liberarSabadoSeNecessario,
  trocarVisao,
} from "../helpers/pagina";

async function conferirFocoNoDialogo(dialogo: Locator): Promise<void> {
  await expect
    .poll(() => dialogo.evaluate((elemento) => elemento.contains(document.activeElement)))
    .toBe(true);
}

const botaoMais = (page: import("@playwright/test").Page) =>
  page
    .getByRole("navigation", { name: "Navegação principal" })
    .getByRole("button", { name: /^Mais/ });

test.describe("folha Mais", () => {
  for (const forcedColors of ["none", "active"] as const) {
    test(`devolve foco sem contorno após ponteiro e preserva teclado (cores forçadas: ${forcedColors})`, async ({
      page,
      hasTouch,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce", forcedColors });
      await page.addInitScript(() => localStorage.setItem("theme", "system"));
      await page.goto("/");
      await aguardarHidratacao(page);
      const abrir = botaoMais(page);
      const menu = page.getByRole("dialog", { name: "Mais", exact: true });
      const fechar = menu.getByRole("button", { name: "Fechar menu", exact: true });
      const acionar = async (alvo: Locator, position?: { x: number; y: number }) => {
        if (hasTouch) await alvo.tap({ position });
        else await alvo.click({ position });
      };
      const indicadores = () =>
        abrir.evaluate((elemento) => {
          const estilo = getComputedStyle(elemento);
          return {
            contorno: estilo.outlineStyle,
            largura: estilo.outlineWidth,
            sombra: estilo.boxShadow,
          };
        });
      const semFoco = await indicadores();
      const conferirRetorno = async (visivel: boolean) => {
        await expect(menu).toBeHidden();
        await expect(abrir).toBeFocused();
        await expect(abrir).toHaveAttribute("aria-expanded", "false");
        if (visivel) {
          await expect(abrir).toHaveCSS("outline-style", "solid");
          // Anel do tema com 2 px; em cores forçadas, o do sistema com 3 px.
          await expect(abrir).toHaveCSS(
            "outline-width",
            forcedColors === "active" ? "3px" : `${TOKENS_LAYOUT.controle.foco}px`,
          );
        } else {
          await expect.poll(indicadores).toEqual(semFoco);
        }
      };

      for (const destino of ["botao", "veu"] as const) {
        await acionar(abrir);
        await expect(menu).toBeVisible();
        if (destino === "botao") await acionar(fechar);
        else {
          await acionar(page.getByRole("dialog", { name: "Mais", exact: true }), { x: 195, y: 8 });
        }
        await conferirRetorno(false);
      }

      await page.keyboard.press("Enter");
      await expect(menu).toBeVisible();
      await page.keyboard.press("Escape");
      await conferirRetorno(true);

      await acionar(abrir);
      await expect(menu).toBeVisible();
      await page.keyboard.press("Escape");
      await conferirRetorno(true);

      await page.keyboard.press("Enter");
      await expect(menu).toBeVisible();
      await acionar(fechar);
      await conferirRetorno(false);

      const atualizar = page.getByRole("banner").getByRole("button", { name: "Atualizar tela" });
      for (
        let tentativa = 0;
        tentativa < 40 &&
        !(await atualizar.evaluate((elemento) => elemento === document.activeElement));
        tentativa++
      ) {
        await page.keyboard.press("Tab");
      }
      await expect(atualizar).toBeFocused();
      await expect(atualizar).toHaveCSS("outline-style", "solid");
      await expect(atualizar).toHaveCSS(
        "outline-width",
        forcedColors === "active" ? "3px" : `${TOKENS_LAYOUT.controle.foco}px`,
      );

      await acionar(abrir);
      await page.keyboard.press("Escape");
      await page
        .getByRole("navigation", { name: "Navegação principal" })
        .getByRole("button", { name: "Chamada", exact: true })
        .click();
      await expect(menu).toBeHidden();
      await expect(
        page.getByRole("heading", { name: "Chamada", level: 1, exact: true, includeHidden: true }),
      ).toBeFocused();
    });
  }

  test("abre pelo teclado, contém o foco e devolve o foco ao fechar", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await aguardarHidratacao(page);
    const abrir = botaoMais(page);
    const menu = page.getByRole("dialog", { name: "Mais", exact: true });
    await expect(abrir).toHaveAttribute("aria-haspopup", "dialog");
    await expect(abrir).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("navigation", { name: "Seções do aplicativo" })).toHaveCount(0);
    await expect(page.locator('[data-indicador="inferior"]')).toHaveCount(0);
    await expect(page.getByRole("banner").getByRole("button", { name: "Gestão" })).toHaveCount(0);

    await abrir.focus();
    await page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    expect(await menu.evaluate((no) => no.matches(":modal"))).toBe(true);
    await conferirFocoNoDialogo(menu);
    for (let indice = 0; indice < 12; indice++) {
      await page.keyboard.press("Tab");
      await conferirFocoNoDialogo(menu);
    }
    for (let indice = 0; indice < 3; indice++) {
      await page.keyboard.press("Shift+Tab");
      await conferirFocoNoDialogo(menu);
    }
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(abrir).toBeFocused();
    await expect(abrir).toHaveAttribute("aria-expanded", "false");

    await abrir.click();
    await menu.getByRole("button", { name: "Fechar menu", exact: true }).click();
    await expect(menu).toBeHidden();
    await expect(abrir).toBeFocused();

    await abrir.click();
    await expect(menu).toBeVisible();
    await page.mouse.click(195, 8);
    await expect(menu).toBeHidden();
    await expect(abrir).toBeFocused();
  });

  test("escolhe cadastros da Gestão na mesma folha e foca o título ao destino", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const folha = await abrirFolhaMais(page);
    await folha.getByRole("button", { name: "Séries", exact: true }).press("Enter");
    await expect(page.getByRole("dialog", { name: "Mais" })).toBeHidden();
    const tituloSeries = page.getByRole("heading", { name: "Séries", level: 1, exact: true });
    await expect(tituloSeries).toBeVisible();
    await expect(page.locator("main").first()).toHaveAttribute("data-visao", "gestao");

    const folhaDeNovo = await abrirFolhaMais(page);
    await folhaDeNovo.getByRole("button", { name: "Turmas", exact: true }).press("Space");
    await expect(page.getByRole("dialog", { name: "Mais" })).toBeHidden();
    const tituloTurmas = page.getByRole("heading", { name: "Turmas", level: 1, exact: true });
    await expect(tituloTurmas).toBeVisible();

    await abrirFolhaMais(page);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Mais" })).toBeHidden();
    await expect(botaoMais(page)).toBeFocused();
  });

  test("abre e fecha sem trava de rolagem, desfoque ou bloqueio herdado pela tela", async ({
    page,
    browserName,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await aguardarHidratacao(page);
    const raiz = page.locator('[data-raiz="aplicacao"]');
    await abrirFolhaMais(page);
    const menu = page.getByRole("dialog", { name: "Mais", exact: true });
    await expect(page.getByRole("dialog", { name: "Mais", exact: true })).toBeVisible();
    const estado = await menu.evaluate((folha) => {
      const corpo = getComputedStyle(document.body);
      const raizDocumento = getComputedStyle(document.documentElement);
      return {
        desfoque: getComputedStyle(folha).backdropFilter,
        travaDeRolagem: corpo.overflow === "hidden" || raizDocumento.overflow === "hidden",
        variavelHerdada: document.body.style
          .getPropertyValue("--removed-body-scroll-bar-size")
          .trim(),
      };
    });
    expect(estado).toEqual({ desfoque: "none", travaDeRolagem: false, variavelHerdada: "" });
    await expect(menu).toHaveCSS("overscroll-behavior", "contain");
    const painel = page
      .getByRole("main")
      .locator('section[data-distante]:not([hidden]), section[role="group"]:not([hidden])')
      .first();
    const antes = await painel.evaluate((el) => el.scrollTop);
    // O Playwright não oferece roda do mouse no WebKit móvel; a ausência de
    // trava já foi conferida pelas propriedades de overflow acima.
    if (browserName !== "webkit") {
      await page.mouse.move(195, 8);
      await page.mouse.wheel(0, 380);
      await expect.poll(() => painel.evaluate((el) => el.scrollTop)).toBe(antes);
    }
    await expect(raiz).toHaveAttribute("data-gaveta-aberta", "");
    await expect(raiz).toHaveCSS("pointer-events", "auto");

    await page.mouse.click(195, 8);
    await expect(menu).toBeHidden();
    await expect(raiz).not.toHaveAttribute("data-gaveta-aberta");
    expect(await page.evaluate(() => document.body.style.pointerEvents)).toBe("");
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).overflow))
      .not.toBe("hidden");
  });

  test("preserva destinos e nomes ao trocar o layout e lembra a escolha ao recarregar", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    let folha = await abrirFolhaMais(page);
    const nomes = () =>
      folha
        .locator("section")
        .locator("button, a")
        .evaluateAll((nos) => nos.map((no) => no.getAttribute("aria-label")));
    const naLista = await nomes();
    expect(naLista).toContain("Escola: Calendário");
    expect(naLista).toContain("FrequenciBI, nova aba");
    await folha.getByRole("radio", { name: "Grade", exact: true }).click();
    await expect(folha.getByRole("radiogroup", { name: "Colunas da grade" })).toBeVisible();
    expect(await nomes()).toEqual(naLista);

    await page.reload();
    await aguardarHidratacao(page);
    folha = await abrirFolhaMais(page);
    await expect(folha.getByRole("radio", { name: "Grade", exact: true })).toBeChecked();
    await folha.getByRole("button", { name: "Séries", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Séries", level: 1, exact: true }),
    ).toBeVisible();
  });

  test("usa as seções do desktop e fecha ao ampliar a tela para 1024 px", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await definirProvasNaNavegacao(false);
    let navegacao = await abrirNavegacao(page);
    const secoes = await navegacao.getByRole("button").allTextContents();
    expect(secoes).not.toContain("Provas");
    expect(secoes.indexOf("Relatórios")).toBeLessThan(secoes.indexOf("Gestão"));
    await expect(navegacao.getByRole("button", { name: "Gestão", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Abrir menu" })).toBeHidden();

    await page.setViewportSize({ width: 1023, height: 800 });
    const folha = await abrirFolhaMais(page);
    await expect(folha.getByRole("button", { name: "Provas", exact: true })).toHaveCount(0);
    await expect(folha.getByRole("button", { name: "Séries", exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(page.getByRole("dialog", { name: "Mais" })).toBeHidden();
    await expect(botaoMais(page)).toBeHidden();
    await expect(
      page.getByRole("heading", { name: /^(?:Painel|Resumo da escola)$/, level: 1 }),
    ).toBeFocused();
    await expect(page.getByRole("navigation", { name: "Seções do aplicativo" })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("dialog", { name: "Mais" })).toBeHidden();
    await expect(botaoMais(page)).toHaveAttribute("aria-expanded", "false");
    navegacao = await abrirNavegacao(page);
    await expect(navegacao.getByRole("button", { name: "Painel", exact: true })).toBeVisible();
  });

  test("as ações da conta fecham a folha e abrem o próprio diálogo", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await abrirFolhaMais(page);
    const menu = page.getByRole("dialog", { name: "Mais", exact: true });
    await expect(menu.getByText(ADMIN_E2E.email, { exact: true })).toBeVisible();
    await expect(
      menu.getByText(`${ADMIN_E2E.nome} / Administração`, { exact: true }),
    ).toBeVisible();
    let conta = await abrirMenuConta(page, menu);
    await conta.getByRole("menuitem", { name: "Trocar senha", exact: true }).click();
    const senha = page.getByRole("dialog", { name: /Trocar minha senha/ });
    await expect(menu).toBeHidden();
    await expect(senha).toBeVisible();
    await conferirFocoNoDialogo(senha);
    await page.keyboard.press("Escape");
    await expect(senha).toBeHidden();
    await expect(botaoMais(page)).toBeFocused();

    await abrirFolhaMais(page);
    conta = await abrirMenuConta(page, menu);
    await conta.getByRole("menuitem", { name: "Notificações", exact: true }).click();
    const notificacoes = page.getByRole("dialog", { name: /Notificações/ });
    await expect(menu).toBeHidden();
    await expect(notificacoes).toBeVisible();
    await conferirFocoNoDialogo(notificacoes);
    await page.keyboard.press("Escape");
    await expect(notificacoes).toBeHidden();
    await expect(botaoMais(page)).toBeFocused();
    const cabecalho = page.getByRole("banner");
    await cabecalho.getByRole("button", { name: "Configurar notificações", exact: true }).click();
    await expect(notificacoes).toBeVisible();
  });

  test.describe("com rascunho da Chamada", () => {
    test.use({ storageState: { cookies: [], origins: [] } });
    test.beforeAll(criarMassaE2E);
    test.afterAll(limparMassaE2E);

    test("preserva as marcações e confirma antes de sair da conta", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await entrarAdmin(page);
      await trocarVisao(page, "Chamada", "chamada");
      const chamada = page.getByRole("region", { name: "Fazer chamada", exact: true });
      await liberarSabadoSeNecessario(chamada);
      const aluno = chamada.getByRole("button", {
        name: /^E2E Aluno Um(?:, turma original .*?)?:/,
      });
      await expect(aluno).toBeVisible();
      await aluno.click();
      await expect(aluno).toHaveAttribute("aria-pressed", "true");
      await trocarVisao(page, "Painel", "painel");
      await expect(
        page.getByRole("button", { name: "Mais, alterações não salvas", exact: true }),
      ).toBeVisible();
      await trocarVisao(page, "Chamada", "chamada");
      await expect(aluno).toHaveAttribute("aria-pressed", "true");

      let pedidosDeSaida = 0;
      page.on("request", (pedido) => {
        if (new URL(pedido.url()).pathname === "/api/auth/sair") pedidosDeSaida++;
      });
      const menu = page.getByRole("dialog", { name: "Mais", exact: true });
      await abrirFolhaMais(page);
      let conta = await abrirMenuConta(page, menu);
      await conta.getByRole("menuitem", { name: "Sair da conta", exact: true }).click();
      const confirmar = page.getByRole("alertdialog", { name: "Há alterações não salvas" });
      await expect(menu).toBeHidden();
      await expect(confirmar).toBeVisible();
      await conferirFocoNoDialogo(confirmar);
      expect(pedidosDeSaida).toBe(0);
      await confirmar.getByRole("button", { name: "Continuar aqui", exact: true }).click();
      await expect(confirmar).toBeHidden();
      await expect(botaoMais(page)).toBeFocused();
      await expect(page.locator("main").first()).toHaveAttribute("data-visao", "chamada");
      await expect(aluno).toHaveAttribute("aria-pressed", "true");

      await abrirFolhaMais(page);
      conta = await abrirMenuConta(page, menu);
      await conta.getByRole("menuitem", { name: "Sair da conta", exact: true }).click();
      await confirmar.getByRole("button", { name: "Sair mesmo assim", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Entrar no sistema", exact: true }),
      ).toBeVisible();
      expect(pedidosDeSaida).toBe(1);
    });
  });
});

test.describe("folha da coordenação", () => {
  test.use({ storageState: "tests/ponta-a-ponta/.auth/coordenacao.json" });

  test("mostra as seções permitidas e as ações da conta sem Gestão", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await definirProvasNaNavegacao(false);
    const barra = await abrirNavegacao(page);
    await expect(barra.getByRole("button", { name: "Chamada", exact: true })).toBeVisible();
    await expect(barra.getByRole("button", { name: "Chamada Parcial" })).toBeVisible();
    const folha = await abrirFolhaMais(page);
    await expect(folha.getByRole("button", { name: "Séries", exact: true })).toHaveCount(0);
    const botoes = await folha.getByRole("button").allTextContents();
    expect(botoes.some((texto) => texto.includes("Provas"))).toBe(false);
    expect(botoes.some((texto) => texto.includes("Alunos"))).toBe(true);
    const menu = page.getByRole("dialog", { name: "Mais", exact: true });
    await expect(menu.getByText(COORD_E2E.email, { exact: true })).toBeVisible();
    await expect(menu.getByText(`${COORD_E2E.nome} / Coordenação`, { exact: true })).toBeVisible();
    const conta = await abrirMenuConta(page, menu);
    await expect(conta.getByRole("menuitem", { name: "Trocar senha", exact: true })).toBeVisible();
    await expect(conta.getByRole("menuitem", { name: "Sair da conta", exact: true })).toBeVisible();
  });
});
