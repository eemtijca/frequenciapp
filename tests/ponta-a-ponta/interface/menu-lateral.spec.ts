// Menu lateral do celular: foco, redimensionamento, conta e rascunho da Chamada.
import { expect, test, type Locator } from "@playwright/test";
import { ADMIN_E2E, criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { definirProvasNaNavegacao } from "../helpers/configuracoes";
import { entrarAdmin } from "../helpers/auth";
import {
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

test.describe("menu lateral", () => {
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
      const abrir = page.getByRole("button", { name: "Abrir menu", exact: true });
      const menu = page.getByRole("dialog", { name: "Menu do aplicativo", exact: true });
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
            sombraDepois: getComputedStyle(elemento, "::after").boxShadow,
          };
        });
      const semFoco = await indicadores();
      const conferirRetorno = async (visivel: boolean) => {
        await expect(menu).toBeHidden();
        await expect(abrir).toBeFocused();
        await expect(abrir).toHaveAttribute("aria-expanded", "false");
        if (visivel) {
          await expect(abrir).toHaveCSS("outline-style", "solid");
          await expect(abrir).toHaveCSS("outline-width", "3px");
        } else {
          await expect.poll(indicadores).toEqual(semFoco);
        }
      };

      for (const destino of ["botao", "veu"] as const) {
        await acionar(abrir);
        await expect(menu).toBeVisible();
        if (destino === "botao") await acionar(fechar);
        else {
          await acionar(page.locator(".MuiDrawer-root .MuiBackdrop-root"), { x: 387, y: 422 });
        }
        await conferirRetorno(false);
      }

      await page.keyboard.press("Enter");
      await expect(menu).toBeVisible();
      await page.keyboard.press("Escape");
      await conferirRetorno(true);

      // A última interação determina o contorno, mesmo quando a abertura foi por outra via.
      await acionar(abrir);
      await expect(menu).toBeVisible();
      await page.keyboard.press("Escape");
      await conferirRetorno(true);

      await page.keyboard.press("Enter");
      await expect(menu).toBeVisible();
      await acionar(fechar);
      await conferirRetorno(false);

      await page.keyboard.press("Tab");
      const atualizar = page.getByRole("banner").getByRole("button", { name: "Atualizar tela" });
      await expect(atualizar).toBeFocused();
      await expect(atualizar).toHaveCSS("outline-style", "solid");
      await expect(atualizar).toHaveCSS("outline-width", "3px");

      await acionar(abrir);
      await acionar(menu.getByRole("button", { name: "Chamada", exact: true }));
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
    const abrir = page.getByRole("button", { name: "Abrir menu", exact: true });
    const menu = page.getByRole("dialog", { name: "Menu do aplicativo", exact: true });
    await expect(abrir).toHaveAttribute("aria-haspopup", "dialog");
    await expect(abrir).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("navigation", { name: "Seções do aplicativo" })).toHaveCount(0);
    await expect(page.locator('[data-indicador="inferior"]')).toHaveCount(0);
    await expect(page.getByRole("banner").getByRole("button", { name: "Gestão" })).toHaveCount(0);

    await abrir.focus();
    await page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute("aria-modal", "true");
    // O gatilho fica fora da árvore acessível enquanto o diálogo é modal.
    const gatilho = page.locator('button[aria-label="Abrir menu"]');
    await expect(gatilho).toHaveAttribute("aria-expanded", "true");
    expect(await gatilho.getAttribute("aria-controls")).toBe(await menu.getAttribute("id"));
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
    await page.locator(".MuiDrawer-root .MuiBackdrop-root").click({ position: { x: 387, y: 422 } });
    await expect(menu).toBeHidden();
    await expect(abrir).toBeFocused();
  });

  test("percorre Gestão no mesmo modal e foca o cadastro ao escolher um destino", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const nav = await abrirNavegacao(page);
    await nav.getByRole("button", { name: "Gestão", exact: true }).press("Enter");
    const voltar = nav.getByRole("button", { name: "Voltar ao menu principal", exact: true });
    await expect(voltar).toBeFocused();
    await expect(nav.getByRole("button", { name: "Séries", exact: true })).not.toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.locator("main").first()).toHaveAttribute("data-visao", "painel");
    await nav.getByRole("button", { name: "Turmas", exact: true }).press("Space");
    await expect(page.getByRole("dialog", { name: "Menu do aplicativo" })).toBeHidden();
    const titulo = page.getByRole("heading", { name: "Turmas", level: 1, exact: true });
    await expect(titulo).toBeFocused();
    await abrirNavegacao(page);
    await voltar.press("Enter");
    const gestao = nav.getByRole("button", { name: "Gestão", exact: true });
    await expect(gestao).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(titulo).toBeVisible();
    await expect(page.getByRole("button", { name: "Abrir menu" })).toBeFocused();
  });

  test("abre e fecha sem trava de rolagem, desfoque ou bloqueio herdado pela tela", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await aguardarHidratacao(page);
    const raiz = page.locator('[data-raiz="aplicacao"]');
    await abrirNavegacao(page);
    const menu = page.getByRole("dialog", { name: "Menu do aplicativo", exact: true });
    await expect(page.locator(".MuiDrawer-root .MuiBackdrop-root")).toBeVisible();
    // Cada uma dessas mudanças obrigaria o navegador a recalcular o estilo do app inteiro.
    const estado = await menu.evaluate((gaveta) => {
      const corpo = getComputedStyle(document.body);
      const raizDocumento = getComputedStyle(document.documentElement);
      return {
        desfoque: getComputedStyle(gaveta).backdropFilter,
        travaDeRolagem: corpo.overflow === "hidden" || raizDocumento.overflow === "hidden",
        variavelHerdada: document.body.style
          .getPropertyValue("--removed-body-scroll-bar-size")
          .trim(),
      };
    });
    expect(estado).toEqual({ desfoque: "none", travaDeRolagem: true, variavelHerdada: "" });
    await expect(raiz).toHaveAttribute("data-gaveta-aberta", "");
    await expect(raiz).toHaveCSS("pointer-events", "auto");

    // O véu continua recebendo o toque fora da gaveta e fechando o menu.
    await page.locator(".MuiDrawer-root .MuiBackdrop-root").click({ position: { x: 387, y: 422 } });
    await expect(menu).toBeHidden();
    await expect(raiz).not.toHaveAttribute("data-gaveta-aberta");
    expect(await page.evaluate(() => document.body.style.pointerEvents)).toBe("");
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).overflow))
      .not.toBe("hidden");
  });

  test("usa as seções do desktop e fecha ao ampliar a tela para 905 px", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await definirProvasNaNavegacao(false);
    let navegacao = await abrirNavegacao(page);
    const secoes = await navegacao.getByRole("button").allTextContents();
    expect(secoes).not.toContain("Provas");
    expect(secoes.indexOf("Relatórios")).toBeLessThan(secoes.indexOf("Gestão"));
    await expect(navegacao.getByRole("button", { name: "Gestão", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Abrir menu" })).toBeHidden();

    await page.setViewportSize({ width: 904, height: 800 });
    navegacao = await abrirNavegacao(page);
    expect(await navegacao.getByRole("button").allTextContents()).toEqual(secoes);
    await expect(navegacao.getByRole("button", { name: "Chamada Parcial" })).toBeVisible();
    await page.setViewportSize({ width: 905, height: 800 });
    await expect(page.getByRole("dialog", { name: "Menu do aplicativo" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Abrir menu" })).toBeHidden();
    await expect(
      page.getByRole("heading", { name: "Painel", level: 1, exact: true }),
    ).toBeFocused();
    await expect(page.getByRole("navigation", { name: "Seções do aplicativo" })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("dialog", { name: "Menu do aplicativo" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Abrir menu" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  test("as ações da conta fecham o menu e abrem o próprio diálogo", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await abrirNavegacao(page);
    const menu = page.getByRole("dialog", { name: "Menu do aplicativo", exact: true });
    await expect(menu.getByText(ADMIN_E2E.nome, { exact: true })).toBeVisible();
    await expect(menu.getByText("Administração", { exact: true })).toBeVisible();
    let conta = await abrirMenuConta(page, menu);
    await conta.getByRole("menuitem", { name: "Trocar senha", exact: true }).click();
    const senha = page.getByRole("dialog", { name: /Trocar minha senha/ });
    await expect(menu).toBeHidden();
    await expect(senha).toBeVisible();
    await conferirFocoNoDialogo(senha);
    await page.keyboard.press("Escape");
    await expect(senha).toBeHidden();
    await expect(page.getByRole("button", { name: "Abrir menu" })).toBeFocused();

    await abrirNavegacao(page);
    conta = await abrirMenuConta(page, menu);
    await conta.getByRole("menuitem", { name: "Notificações", exact: true }).click();
    const notificacoes = page.getByRole("dialog", { name: /Notificações/ });
    await expect(menu).toBeHidden();
    await expect(notificacoes).toBeVisible();
    await conferirFocoNoDialogo(notificacoes);
    await page.keyboard.press("Escape");
    await expect(notificacoes).toBeHidden();
    await expect(page.getByRole("button", { name: "Abrir menu" })).toBeFocused();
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
      const navegacao = await abrirNavegacao(page);
      await expect(
        navegacao.getByRole("button", { name: "Chamada Alterações não salvas", exact: true }),
      ).toBeVisible();
      await trocarVisao(page, "Chamada", "chamada");
      await expect(aluno).toHaveAttribute("aria-pressed", "true");

      let pedidosDeSaida = 0;
      page.on("request", (pedido) => {
        if (new URL(pedido.url()).pathname === "/api/auth/sair") pedidosDeSaida++;
      });
      const menu = page.getByRole("dialog", { name: "Menu do aplicativo", exact: true });
      await abrirNavegacao(page);
      let conta = await abrirMenuConta(page, menu);
      await conta.getByRole("menuitem", { name: "Sair da conta", exact: true }).click();
      const confirmar = page.getByRole("alertdialog", { name: "Há alterações não salvas" });
      await expect(menu).toBeHidden();
      await expect(confirmar).toBeVisible();
      await conferirFocoNoDialogo(confirmar);
      expect(pedidosDeSaida).toBe(0);
      await confirmar.getByRole("button", { name: "Continuar aqui", exact: true }).click();
      await expect(confirmar).toBeHidden();
      await expect(page.getByRole("button", { name: "Abrir menu" })).toBeFocused();
      await expect(page.locator("main").first()).toHaveAttribute("data-visao", "chamada");
      await expect(aluno).toHaveAttribute("aria-pressed", "true");

      await abrirNavegacao(page);
      conta = await abrirMenuConta(page, menu);
      await conta.getByRole("menuitem", { name: "Sair da conta", exact: true }).click();
      await confirmar.getByRole("button", { name: "Sair mesmo assim", exact: true }).click();
      await expect(page.getByRole("button", { name: "Entrar", exact: true })).toBeVisible();
      expect(pedidosDeSaida).toBe(1);
    });
  });
});

test.describe("menu da coordenação", () => {
  test.use({ storageState: "tests/ponta-a-ponta/.auth/coordenacao.json" });

  test("mostra as seções permitidas e as ações da conta sem Gestão", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await definirProvasNaNavegacao(false);
    const navegacao = await abrirNavegacao(page);
    await expect(navegacao.getByRole("button", { name: "Chamada", exact: true })).toBeVisible();
    await expect(navegacao.getByRole("button", { name: "Gestão", exact: true })).toHaveCount(0);
    await expect(navegacao.getByRole("button", { name: "Chamada Parcial" })).toBeVisible();
    const secoes = await navegacao.getByRole("button").allTextContents();
    expect(secoes).not.toContain("Provas");
    expect(secoes.indexOf("Relatórios")).toBeLessThan(secoes.indexOf("Alunos"));
    const menu = page.getByRole("dialog", { name: "Menu do aplicativo", exact: true });
    await expect(menu.getByText("Demo", { exact: true })).toBeVisible();
    const conta = await abrirMenuConta(page, menu);
    await expect(conta.getByRole("menuitem", { name: "Trocar senha", exact: true })).toBeVisible();
    await expect(conta.getByRole("menuitem", { name: "Sair da conta", exact: true })).toBeVisible();
  });
});
