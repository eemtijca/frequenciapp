// Fumaça do shell: troca de visão pela navegação e tema.
import { expect, test } from "@playwright/test";
import { criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import {
  selecionarRelatorio,
  abrirFolhaMais,
  abrirNavegacao,
  aguardarHidratacao,
  trocarVisao,
} from "../helpers/pagina";

test.describe("navegação", () => {
  test("troca de visão pela navegação", async ({ page }) => {
    await page.goto("/");
    await aguardarHidratacao(page);
    await expect(
      page.getByRole("heading", { name: /^(?:Painel|Resumo da escola)$/, level: 1 }),
    ).toBeVisible();
    await trocarVisao(page, "Chamada", "chamada");
    await expect(page.getByRole("region", { name: "Fazer chamada", exact: true })).toBeVisible();
    await trocarVisao(page, "Horários", "horarios");
    await expect(
      page.getByRole("region", { name: "Horários semanais", exact: true }),
    ).toBeVisible();
    await trocarVisao(page, "Relatórios", "relatorios");
    await expect(
      page.getByRole("region", { name: "Resumo dos relatórios", exact: true }),
    ).toBeVisible();
    await selecionarRelatorio(page, "Grade");
    await expect(page.getByRole("heading", { name: "Grade" })).toBeVisible();
    await trocarVisao(page, "Gestão", "gestao");
    await expect(page.getByRole("heading", { name: "Séries", level: 1 })).toBeVisible();
  });

  test("troca de visão só pelos botões, sem gesto horizontal", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await aguardarHidratacao(page);
    await trocarVisao(page, "Chamada", "chamada");
    await expect(page.getByRole("region", { name: "Fazer chamada", exact: true })).toBeVisible();
    await trocarVisao(page, "Painel", "painel");
    await expect(
      page.getByRole("heading", { name: /^(?:Painel|Resumo da escola)$/, level: 1 }),
    ).toBeVisible();
  });

  test("a troca de visão é instantânea", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await aguardarHidratacao(page);
    await page.getByRole("button", { name: "Chamada", exact: true }).click();
    await expect(page.locator("main").first()).toHaveAttribute("data-visao", "chamada");
    await expect(page.getByRole("region", { name: "Fazer chamada", exact: true })).toBeVisible();
  });

  test("alterna o tema pelo menu de três opções", async ({ page, isMobile }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await aguardarHidratacao(
      page,
      isMobile ? 'button[aria-label="Mais"]' : 'button[aria-label*="tema" i]',
    );
    await expect(
      page.getByRole("heading", { name: /^(?:Painel|Resumo da escola)$/, level: 1 }),
    ).toBeVisible();
    const inicioEscuro = await page
      .locator("html")
      .evaluate((el) => el.getAttribute("data-mui-color-scheme") === "dark");
    const alvo = inicioEscuro ? "Claro" : "Escuro";
    if (isMobile) {
      const folha = await abrirFolhaMais(page);
      await folha.getByRole("button", { name: /^Conta de / }).tap();
      const perfil = page.getByRole("dialog", { name: "Menu do perfil", exact: true });
      const conta = perfil.getByRole("menu", { name: "Conta", exact: true });
      const temas = conta.getByRole("group", { name: "Tema", exact: true });
      await expect(temas.getByRole("menuitemradio")).toHaveText(["Sistema", "Claro", "Escuro"]);
      const opcao = temas.getByRole("menuitemradio", { name: alvo, exact: true });
      await opcao.tap();
      await expect(opcao).toHaveAttribute("aria-checked", "true");
      await perfil.getByRole("button", { name: "Fechar menu", exact: true }).tap();
      await expect(perfil).not.toBeAttached();
      await folha.getByRole("button", { name: "Fechar menu", exact: true }).tap();
      await expect(folha).not.toBeAttached();
    } else {
      await page
        .getByRole("banner")
        .getByRole("button", { name: /Alterar tema$/ })
        .click();
      const temas = page.getByRole("radiogroup", { name: "Tema do aplicativo", exact: true });
      await expect(temas.getByRole("radio")).toHaveCount(3);
      await temas.getByRole("radio", { name: alvo, exact: true }).click();
      await expect(temas).toBeHidden();
    }
    await expect(page.locator("html")).toHaveAttribute(
      "data-mui-color-scheme",
      inicioEscuro ? "light" : "dark",
    );
    await info.attach(`menu-tema-${alvo.toLocaleLowerCase("pt-BR")}`, {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
  });

  test("o menu marca a visão ativa e fecha após a seleção no celular", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await aguardarHidratacao(page);
    await expect(page.locator('[data-indicador="inferior"]')).toHaveCount(0);
    await trocarVisao(page, "Chamada", "chamada");
    const titulo = page.getByRole("heading", {
      name: "Chamada",
      level: 1,
      exact: true,
      includeHidden: true,
    });
    await expect(page.getByRole("dialog", { name: "Mais" })).toBeHidden();
    await expect(titulo).toBeFocused();
    const navegacao = await abrirNavegacao(page);
    await expect(navegacao.getByRole("button", { name: "Chamada", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await navegacao.getByRole("button", { name: "Chamada", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Mais" })).toBeHidden();
    await expect(titulo).toBeFocused();
  });

  test("um link direto para Gestão mantém o painel ativo no celular", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?visao=gestao");
    await aguardarHidratacao(page);
    await expect(page.locator("main").first()).toHaveAttribute("data-visao", "gestao");
    await expect(
      page.getByRole("heading", { name: "Séries", level: 1, exact: true }),
    ).toBeVisible();
    const folha = await abrirFolhaMais(page);
    await expect(folha.getByRole("button", { name: "Séries", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
  // A massa permite conferir os registros ao alternar entre as seções.
  test.describe("com turmas cadastradas", () => {
    test.beforeAll(criarMassaE2E);
    test.afterAll(limparMassaE2E);

    test("no celular, Gestão fica no menu e segue acessível entre as visões", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/");
      await aguardarHidratacao(page);
      let navegacao = await abrirNavegacao(page);
      await expect(navegacao.getByRole("button", { name: "Chamada", exact: true })).toBeVisible();
      await expect(page.locator("header").getByRole("button", { name: "Gestão" })).toHaveCount(0);
      let folha = await abrirFolhaMais(page);
      await expect(folha.getByRole("button", { name: "Séries", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");

      await trocarVisao(page, "Gestão", "gestao");
      await expect(
        page.getByRole("heading", { name: "Séries", level: 1, exact: true }),
      ).toBeVisible();
      folha = await abrirFolhaMais(page);
      await expect(folha.getByRole("button", { name: "Séries", exact: true })).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(page.locator("main").locator("[aria-current=page]")).toHaveCount(0);
      await expect(page.locator('[data-indicador="inferior"]')).toHaveCount(0);
      await page.keyboard.press("Escape");

      await trocarVisao(page, "Chamada Parcial", "chamada-parcial");
      navegacao = await abrirNavegacao(page);
      const gestao = folha.getByRole("button", { name: "Séries", exact: true });
      await expect(gestao).toHaveCount(0);
      await expect(
        navegacao.getByRole("button", { name: "Chamada", exact: true }),
      ).not.toHaveAttribute("aria-current", "page");
      await expect(
        navegacao.getByRole("button", { name: "Chamada Parcial", exact: true }),
      ).toHaveAttribute("aria-current", "page");
      await trocarVisao(page, "Gestão", "gestao");
      await expect(
        page.getByRole("heading", { name: "Séries", level: 1, exact: true }),
      ).toBeVisible();
    });

    test("a Chamada Parcial vem logo depois da Chamada na navegação", async ({ page }, info) => {
      for (const largura of [1280, 390, 360]) {
        await page.setViewportSize({ width: largura, height: 844 });
        await page.goto("/");
        await aguardarHidratacao(page);
        let navegacao = await abrirNavegacao(page);
        const caixaChamada = await navegacao
          .getByRole("button", { name: "Chamada", exact: true })
          .boundingBox();
        const caixaParcial = await navegacao
          .getByRole("button", { name: "Chamada Parcial", exact: true })
          .boundingBox();
        expect(caixaChamada).not.toBeNull();
        expect(caixaParcial).not.toBeNull();
        if (largura >= 905) {
          expect(caixaParcial?.y ?? 0).toBeGreaterThan(caixaChamada?.y ?? 0);
          const caixaSaidas = await navegacao
            .getByRole("button", { name: "Saídas e Entradas", exact: true })
            .boundingBox();
          expect(caixaSaidas).not.toBeNull();
          expect(caixaSaidas?.y ?? 0).toBeGreaterThan(caixaParcial?.y ?? 0);
        } else {
          expect(caixaParcial?.x ?? 0).toBeGreaterThan(caixaChamada?.x ?? 0);
        }
        await trocarVisao(page, "Chamada", "chamada");
        await expect(
          page
            .locator('section[aria-label="Fazer chamada"]')
            .getByRole("button", { name: "Chamada Parcial", exact: true }),
        ).toHaveCount(0);
        await trocarVisao(page, "Chamada Parcial", "chamada-parcial");
        await expect(page.getByRole("dialog", { name: "Mais" })).toBeHidden();
        navegacao = await abrirNavegacao(page);
        await expect(
          navegacao.getByRole("button", { name: "Chamada Parcial", exact: true }),
        ).toHaveAttribute("aria-current", "page");
        await expect(
          navegacao.getByRole("button", { name: "Chamada", exact: true }),
        ).not.toHaveAttribute("aria-current", "page");
        await expect(navegacao.locator("[aria-current=page]")).toHaveCount(1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await info.attach(`chamada-parcial-menu-${largura}`, {
          body: await page.screenshot({ animations: "disabled" }),
          contentType: "image/png",
        });
        await trocarVisao(page, "Chamada", "chamada");
      }
    });
  });
});
