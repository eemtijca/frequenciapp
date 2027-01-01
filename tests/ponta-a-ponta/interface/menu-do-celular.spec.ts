// Menu lateral no celular, escolhido na conta no lugar da barra inferior: troca, primeira
// pintura, foco, níveis, fim da tela e rascunho da Chamada.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { CHAVE_NAVEGACAO } from "@/theme/preferencia-navegacao";
import { entrarAdmin } from "../helpers/auth";
import { criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import {
  abrirDiaSeResumo,
  abrirFolhaMais,
  abrirMenuConta,
  abrirNavegacao,
  aguardarHidratacao,
  barraDaChamada,
  liberarSabadoSeNecessario,
  trocarVisao,
} from "../helpers/pagina";

const TELA = { width: 390, height: 844 };

test.use({ viewport: TELA });

const barraInferior = (page: Page) =>
  page.getByRole("navigation", { name: "Navegação principal", exact: true });

const botaoDoMenu = (page: Page) => page.getByRole("button", { name: /^Abrir menu/ });

const menu = (page: Page) => page.getByRole("dialog", { name: "Menu", exact: true });

const itemDoMenu = (page: Page, nome: string) =>
  menu(page).getByRole("button", { name: nome, exact: true });

const tituloDaTela = (page: Page, nome: string | RegExp) =>
  page.getByRole("heading", { name: nome, level: 1, exact: true });

async function escolherMenuLateral(page: Page): Promise<void> {
  await page.addInitScript((chave) => localStorage.setItem(chave, "lateral"), CHAVE_NAVEGACAO);
}

async function abrirMenu(page: Page): Promise<void> {
  await botaoDoMenu(page).click();
  // Recém-aberta, a janela ainda desliza e ignora toques, contra o toque duplo no botão.
  await expect(menu(page)).toHaveCSS("pointer-events", "auto");
}

async function conferirFocoNaJanela(janela: Locator): Promise<void> {
  await expect
    .poll(() => janela.evaluate((elemento) => elemento.contains(document.activeElement)))
    .toBe(true);
}

test("a conta troca a barra inferior pelo menu lateral e de volta, e o aparelho lembra", async ({
  page,
}) => {
  await page.goto("/");
  await aguardarHidratacao(page);
  await expect(barraInferior(page)).toBeVisible();
  await expect(botaoDoMenu(page)).toBeHidden();

  const escolher = async (nome: "Barra inferior" | "Menu lateral") => {
    const conta = await abrirMenuConta(page);
    const opcoes = conta.getByRole("group", { name: "Navegação", exact: true });
    await expect(opcoes.getByRole("menuitemradio")).toHaveCount(2);
    const opcao = opcoes.getByRole("menuitemradio", { name: nome, exact: true });
    await expect(opcao).not.toBeChecked();
    await opcao.click();
    await expect(opcao).toBeChecked();
    // A troca vale na hora, e as janelas abertas continuam até a pessoa fechar.
    await page.keyboard.press("Escape");
    await expect(conta).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // O botão que abriu a navegação saiu da tela: o foco vai ao título.
    await expect(tituloDaTela(page, /^(?:Painel|Resumo da escola)$/)).toBeFocused();
  };

  await abrirFolhaMais(page);
  await escolher("Menu lateral");
  await expect(barraInferior(page)).toBeHidden();
  await expect(botaoDoMenu(page)).toBeVisible();

  await page.reload();
  await aguardarHidratacao(page);
  await expect(barraInferior(page)).toBeHidden();
  await abrirMenu(page);
  await escolher("Barra inferior");
  await expect(barraInferior(page)).toBeVisible();
  await expect(botaoDoMenu(page)).toBeHidden();

  await page.reload();
  await expect(barraInferior(page)).toBeVisible();
});

for (const lateral of [false, true]) {
  test(`a primeira pintura já traz ${lateral ? "o menu lateral" : "a barra inferior"}`, async ({
    page,
  }) => {
    if (lateral) await escolherMenuLateral(page);
    // Sem os arquivos do aplicativo, fica na tela só o que veio do servidor.
    await page.route("**/_next/static/**/*.js", (rota) => rota.abort());
    await page.goto("/");
    await expect(lateral ? botaoDoMenu(page) : barraInferior(page)).toBeVisible();
    await expect(lateral ? barraInferior(page) : botaoDoMenu(page)).toBeHidden();
  });
}

test("contém o foco e o devolve ao botão ao fechar por Escape, botão ou véu", async ({ page }) => {
  await escolherMenuLateral(page);
  await page.goto("/");
  await aguardarHidratacao(page);
  const abrir = botaoDoMenu(page);
  await expect(abrir).toHaveAttribute("aria-haspopup", "dialog");
  const conferirFechado = async () => {
    await expect(menu(page)).toBeHidden();
    await expect(abrir).toBeFocused();
    await expect(abrir).toHaveAttribute("aria-expanded", "false");
  };

  await abrir.press("Enter");
  await expect(menu(page)).toBeVisible();
  await expect(abrir).toHaveAttribute("aria-expanded", "true");
  const fechar = itemDoMenu(page, "Fechar menu");
  await expect(fechar).toBeFocused();
  const paradas = (await menu(page).getByRole("button").count()) + 2;
  for (const tecla of ["Tab", "Shift+Tab"]) {
    for (let parada = 0; parada < paradas; parada++) {
      await page.keyboard.press(tecla);
      await conferirFocoNaJanela(menu(page));
    }
  }
  await page.keyboard.press("Escape");
  await conferirFechado();

  await abrirMenu(page);
  await fechar.click();
  await conferirFechado();

  await abrirMenu(page);
  await page.mouse.click(TELA.width - 20, TELA.height / 2);
  await conferirFechado();
});

test("percorre os níveis, leva o foco ao título da tela e recomeça pelos principais", async ({
  page,
}) => {
  await escolherMenuLateral(page);
  await page.goto("/");
  await aguardarHidratacao(page);
  await abrirMenu(page);
  await itemDoMenu(page, "Gestão").press("Enter");
  await expect(itemDoMenu(page, "Voltar ao menu principal")).toBeFocused();
  await itemDoMenu(page, "Voltar ao menu principal").press("Enter");
  await expect(itemDoMenu(page, "Gestão")).toBeFocused();
  await itemDoMenu(page, "Gestão").press("Enter");
  await itemDoMenu(page, "Séries").press("Enter");
  await expect(menu(page)).toBeHidden();
  await expect(tituloDaTela(page, "Séries")).toBeFocused();

  await abrirMenu(page);
  await expect(itemDoMenu(page, "Painel")).toBeVisible();
  await expect(itemDoMenu(page, "Gestão")).toHaveAttribute("aria-current", "page");
  await itemDoMenu(page, "Gestão").click();
  await itemDoMenu(page, "Configurações").click();
  await itemDoMenu(page, "Calendário").click();
  await expect(menu(page)).toBeHidden();
  await expect(tituloDaTela(page, "Configurações")).toBeVisible();
  // O botão do menu ocupa o lugar de Voltar para Mais.
  await expect(botaoDoMenu(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Voltar para Mais", exact: true })).toBeHidden();
});

for (const papel of ["administração", "coordenação"] as const) {
  test.describe(`destinos da ${papel}`, () => {
    if (papel === "coordenação") {
      test.use({ storageState: "tests/ponta-a-ponta/.auth/coordenacao.json" });
    }

    test("são os da coluna do computador, e a janela fecha ao ampliar para 1024 px", async ({
      page,
    }) => {
      await escolherMenuLateral(page);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto("/");
      const coluna = await abrirNavegacao(page);
      const destinos = await coluna.getByRole("button").allTextContents();
      expect(destinos.includes("Gestão")).toBe(papel === "administração");
      await expect(botaoDoMenu(page)).toBeHidden();

      await page.setViewportSize({ width: 1023, height: 800 });
      await abrirMenu(page);
      await expect(menu(page).getByRole("navigation").getByRole("button")).toHaveText(destinos);
      await page.setViewportSize({ width: 1024, height: 800 });
      await expect(menu(page)).toBeHidden();
      await expect(botaoDoMenu(page)).toBeHidden();
      await expect(coluna).toBeVisible();
      await expect(tituloDaTela(page, /^(?:Painel|Resumo da escola)$/)).toBeFocused();
    });
  });
}

test.describe("na Chamada", () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test.beforeAll(criarMassaE2E);
  test.afterAll(limparMassaE2E);

  test("a barra de salvar e os avisos descem até a borda, e o rascunho pede confirmação ao sair", async ({
    page,
    browserName,
  }) => {
    const areaSegura = browserName === "chromium" ? 34 : 0;
    if (areaSegura) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: areaSegura } });
    }
    await escolherMenuLateral(page);
    await entrarAdmin(page);
    await abrirMenu(page);
    await itemDoMenu(page, "Chamada").click();
    await abrirDiaSeResumo(page);
    const chamada = page.getByRole("region", { name: "Fazer chamada", exact: true });
    await liberarSabadoSeNecessario(chamada);
    const aluno = chamada.getByRole("button", {
      name: /^E2E Aluno Um(?:, turma original .*?)?:/,
    });
    await aluno.click();
    await expect(aluno).toHaveAttribute("aria-pressed", "true");
    await expect(botaoDoMenu(page)).toHaveAccessibleName("Abrir menu, alterações não salvas");

    await page.getByRole("button", { name: "Atualizar tela", exact: true }).click();
    const avisos = page.locator(".Toastify__toast-container");
    await expect(avisos).toContainText("Salve ou descarte");
    const barra = barraDaChamada(chamada);
    const limites = (alvo: Locator) => alvo.evaluate((no) => no.getBoundingClientRect().toJSON());
    await expect.poll(async () => (await limites(barra)).bottom).toBe(TELA.height - areaSegura);
    await expect
      .poll(async () => (await limites(barra)).top - (await limites(avisos)).bottom)
      .toBe(8);
    // O fundo da barra cobre a área segura: nenhum toque ali alcança a lista.
    expect(
      await barra.evaluate((no) =>
        no.contains(document.elementFromPoint(window.innerWidth / 2, window.innerHeight - 2)),
      ),
    ).toBe(true);

    await abrirMenu(page);
    const conta = await abrirMenuConta(page);
    await conta.getByRole("menuitem", { name: "Sair da conta", exact: true }).click();
    await expect(menu(page)).toBeHidden();
    const confirmar = page.getByRole("alertdialog", { name: "Há alterações não salvas" });
    await conferirFocoNaJanela(confirmar);
    await confirmar.getByRole("button", { name: "Continuar aqui", exact: true }).click();
    await expect(botaoDoMenu(page)).toBeFocused();
    await expect(aluno).toHaveAttribute("aria-pressed", "true");

    // Com a barra inferior de volta, a de salvar sobe para cima dela.
    await abrirMenu(page);
    await (
      await abrirMenuConta(page)
    )
      .getByRole("menuitemradio", { name: "Barra inferior", exact: true })
      .click();
    await expect
      .poll(async () => (await limites(barra)).bottom)
      .toBe(TELA.height - areaSegura - TOKENS_LAYOUT.barra.inferior);
  });

  test("o ponto de alterações não salvas continua ao recarregar em outra tela, até descartar", async ({
    page,
  }) => {
    await entrarAdmin(page);
    await trocarVisao(page, "Chamada", "chamada");
    const chamada = page.getByRole("region", { name: "Fazer chamada", exact: true });
    await liberarSabadoSeNecessario(chamada);
    const aluno = chamada.getByRole("button", {
      name: /^E2E Aluno Um(?:, turma original .*?)?:/,
    });
    await aluno.click();
    await expect(aluno).toHaveAttribute("aria-pressed", "true");
    await trocarVisao(page, "Painel", "painel");

    // No Painel recarregado a Chamada ainda não montou: só a cópia da aba acusa o rascunho.
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Mais, alterações não salvas", exact: true }),
    ).toBeVisible();
    await escolherMenuLateral(page);
    await page.reload();
    await expect(botaoDoMenu(page)).toHaveAccessibleName("Abrir menu, alterações não salvas");
    await page.setViewportSize({ width: 1280, height: 800 });
    const coluna = await abrirNavegacao(page);
    await expect(
      coluna.getByRole("button", { name: "Chamada Alterações não salvas", exact: true }),
    ).toBeVisible();

    await trocarVisao(page, "Chamada", "chamada");
    await expect(aluno).toHaveAttribute("aria-pressed", "true");
    await barraDaChamada(chamada).getByRole("button", { name: "Descartar", exact: true }).click();
    await page
      .getByRole("alertdialog", { name: "Descartar as alterações?", exact: true })
      .getByRole("button", { name: "Descartar", exact: true })
      .click();
    await expect(coluna.getByRole("button", { name: "Chamada", exact: true })).toBeVisible();
  });
});
