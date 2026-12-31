// Responsividade: navegação, largura de leitura no desktop e formulários
// centralizados em telas pequenas.
import { expect, test } from "@playwright/test";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import {
  abrirFolhaMais,
  abrirMenuConta,
  aguardarHidratacao,
  fecharMenuConta,
  painelAtivoDaVisao,
  trocarVisao,
} from "../helpers/pagina";

test.describe("responsividade", () => {
  test("no celular usa a barra inferior e centraliza os formulários", async ({ page }, info) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto("/");
    await aguardarHidratacao(page);
    await expect(page.getByRole("navigation", { name: "Seções do aplicativo" })).toHaveCount(0);
    await expect(page.locator("aside")).toBeHidden();
    const cabecalho = page.getByRole("banner");
    const abrir = page
      .getByRole("navigation", { name: "Navegação principal" })
      .getByRole("button", { name: /^Mais/ });
    const notificacoes = cabecalho.getByRole("button", {
      name: "Configurar notificações",
      exact: true,
    });
    const atualizar = cabecalho.getByRole("button", { name: "Atualizar tela", exact: true });
    const caixaAbrir = await abrir.boundingBox();
    const caixaNotificacoes = await notificacoes.boundingBox();
    expect(caixaAbrir).not.toBeNull();
    expect(caixaNotificacoes).not.toBeNull();
    // A referência mantém a atualização no cabeçalho do celular, com alvo de toque completo.
    await expect(atualizar).toBeVisible();
    expect((await atualizar.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
      TOKENS_LAYOUT.alvoToque,
    );
    const marca = cabecalho.getByText("FrequenciApp", { exact: true });
    await expect(marca).toBeVisible();
    expect(await marca.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

    const semEstouro = await cabecalho.evaluate(
      (elemento) => elemento.scrollWidth <= elemento.clientWidth + 1,
    );
    expect(semEstouro).toBe(true);
    // O tema e as animações continuam no menu da conta.
    await expect(cabecalho.getByRole("button", { name: /tema/i })).toHaveCount(0);
    const caixaAtualizar = await atualizar.boundingBox();
    expect((caixaAtualizar?.x ?? 0) + (caixaAtualizar?.width ?? 0)).toBeLessThanOrEqual(
      caixaNotificacoes?.x ?? 0,
    );
    await expect(cabecalho.getByRole("button")).toHaveCount(2);
    await expect(page.locator("main").first().locator("+ nav")).toHaveCount(0);
    await info.attach("conteudo-mobile-320", {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
    const folha = await abrirFolhaMais(page);
    await expect(folha.getByRole("button", { name: "Séries", exact: true })).toBeVisible();
    // A folha não repete as ações do cabeçalho.
    await expect(
      page.getByRole("dialog", { name: "Mais" }).getByRole("button", {
        name: "Atualizar tela",
        exact: true,
      }),
    ).toHaveCount(0);
    await info.attach("menu-mobile-320", {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });

    await trocarVisao(page, "Gestão", "gestao");
    await page.getByRole("button", { name: "Nova série" }).click();
    const dialogo = page.getByRole("dialog", { name: "Nova série", exact: true });
    await expect(dialogo).toBeVisible();
    // O formulário fica centralizado nos dois eixos, não no canto do cartão que o abriu.
    await expect
      .poll(async () => {
        const caixa = await dialogo.boundingBox();
        return caixa ? Math.abs(caixa.y + caixa.height / 2 - 422) : Infinity;
      })
      .toBeLessThan(30);
    const caixa = await dialogo.boundingBox();
    expect(caixa && Math.abs(caixa.x + caixa.width / 2 - 160)).toBeLessThanOrEqual(1);
  });

  for (const largura of [320, 390, 1024]) {
    test(`ajusta o zoom pelo menu da conta e guarda a escolha a ${largura} px`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width: largura, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/");
      await aguardarHidratacao(page);
      const painel = await painelAtivoDaVisao(page);
      const cabecalho = page.getByRole("banner");
      const alturaDoCabecalho = (await cabecalho.boundingBox())?.height;
      const conta = await abrirMenuConta(page);
      const opcoes = conta.getByRole("group", { name: "Tamanho do conteúdo" });
      const padrao = opcoes.getByRole("menuitemradio", { name: "100%" });

      await expect(padrao).toBeChecked();
      await info.attach("opcoes-de-zoom", {
        body: await page.screenshot({ animations: "disabled" }),
        contentType: "image/png",
      });
      await padrao.focus();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      const ampliado = opcoes.getByRole("menuitemradio", { name: "125%" });
      await expect(ampliado).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(ampliado).toBeChecked();
      await fecharMenuConta(page);
      await expect(painel).toHaveCSS("zoom", "1.25");
      expect((await cabecalho.boundingBox())?.height).toBe(alturaDoCabecalho);
      expect(await painel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

      const data = painel.locator("#dia-painel");
      await data.click();
      const calendario = page.getByRole("dialog", { name: /Dia do painel|Resumo da semana/ });
      await expect(calendario).toBeInViewport({ ratio: 0.99 });
      await page.keyboard.press("Escape");
      await expect(calendario).toBeHidden();
      await expect(data).toBeFocused();

      if (largura === 320) {
        await trocarVisao(page, "Gestão", "gestao");
        await page.getByRole("button", { name: "Nova série" }).click();
        const dialogo = page.getByRole("dialog", { name: "Nova série", exact: true });
        await expect(dialogo).toHaveCSS("zoom", "0.8");
        await expect(dialogo).toBeInViewport({ ratio: 0.99 });
        await page.keyboard.press("Escape");
        await expect(dialogo).toBeHidden();
      }

      await trocarVisao(page, "Chamada", "chamada");
      await expect(await painelAtivoDaVisao(page)).toHaveCSS("zoom", "1.25");
      await page.reload();
      await aguardarHidratacao(page);
      await expect(await painelAtivoDaVisao(page)).toHaveCSS("zoom", "1.25");

      await abrirMenuConta(page);
      await expect(ampliado).toBeChecked();
      await opcoes.getByRole("menuitemradio", { name: "90%" }).click();
      await expect(painel).toHaveCSS("zoom", "0.9");
      await padrao.click();
      await fecharMenuConta(page);
      await expect(painel).toHaveCSS("zoom", "1");
    });
  }

  for (const armazenamento of ["inválido", "bloqueado"]) {
    test(`usa zoom padrão com armazenamento ${armazenamento} e permite ajustar`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 844 });
      await page.addInitScript((condicao) => {
        const chave = "frequenciapp:zoom";
        if (condicao === "inválido") {
          localStorage.setItem(chave, "150");
          return;
        }
        const ler = Storage.prototype.getItem;
        const gravar = Storage.prototype.setItem;
        Storage.prototype.getItem = function (nome) {
          if (nome === chave) throw new Error("Armazenamento indisponível");
          return ler.call(this, nome);
        };
        Storage.prototype.setItem = function (nome, valor) {
          if (nome === chave) throw new Error("Armazenamento indisponível");
          gravar.call(this, nome, valor);
        };
      }, armazenamento);
      await page.goto("/");
      await aguardarHidratacao(page);
      const painel = await painelAtivoDaVisao(page);
      await expect(painel).toHaveCSS("zoom", "1");
      const conta = await abrirMenuConta(page);
      const opcoes = conta.getByRole("group", { name: "Tamanho do conteúdo" });
      await expect(opcoes.getByRole("menuitemradio", { name: "100%" })).toBeChecked();
      await opcoes.getByRole("menuitemradio", { name: "110%" }).click();
      await fecharMenuConta(page);
      await expect(painel).toHaveCSS("zoom", "1.1");
    });
  }

  test("o trilho substitui a barra inferior sem deixar larguras sem navegação", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 860 });
    await page.goto("/");
    await aguardarHidratacao(page);
    const barra = page.getByRole("navigation", { name: "Navegação principal" });
    const trilho = page.getByRole("navigation", { name: "Seções do aplicativo" });
    for (const largura of [640, 767, 768, 905, 1023, 1024, 1280]) {
      await page.setViewportSize({ width: largura, height: 860 });
      if (largura < 1024) {
        await expect(barra, `barra a ${largura} px`).toBeVisible();
        await expect(trilho).toBeHidden();
      } else {
        await expect(trilho, `trilho a ${largura} px`).toBeVisible();
        await expect(barra).toBeHidden();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
  });

  test("no desktop usa a barra lateral", async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await aguardarHidratacao(page);
    const barra = page.getByRole("complementary", {
      name: "Navegação do aplicativo",
      exact: true,
    });
    await expect(barra).toHaveCount(1);
    await expect(barra).toBeVisible();
    await expect(barra.getByRole("navigation", { name: "Seções do aplicativo" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Abrir menu" })).toBeHidden();
    await expect(page.getByRole("dialog", { name: "Mais" })).toHaveCount(0);

    // As ações da conta cabem na barra lateral, sem estourar a largura.
    const semEstouro = await barra.evaluate(
      (elemento) => elemento.scrollWidth <= elemento.clientWidth + 1,
    );
    expect(semEstouro).toBe(true);
    const asideCaixa = await barra.boundingBox();
    const conteudoCaixa = await page.getByRole("main").boundingBox();
    expect(asideCaixa).not.toBeNull();
    expect(conteudoCaixa).not.toBeNull();
    const fimDaGaveta = (asideCaixa?.x ?? 0) + (asideCaixa?.width ?? 0);
    expect(Math.abs((conteudoCaixa?.x ?? 0) - fimDaGaveta)).toBeLessThanOrEqual(1);
    const sairCaixa = await barra.getByRole("button", { name: /^Conta de / }).boundingBox();
    expect(sairCaixa).not.toBeNull();
    expect((sairCaixa?.x ?? 0) + (sairCaixa?.width ?? 0)).toBeLessThanOrEqual(
      (asideCaixa?.x ?? 0) + (asideCaixa?.width ?? 0) + 1,
    );

    // Como na referência, o símbolo fica a 24 px da borda do trilho, no recuo do cabeçalho.
    const marca = await barra.locator('img[src$="icon.svg"]').first().boundingBox();
    expect(marca).not.toBeNull();
    expect(Math.abs((marca?.x ?? 0) - (asideCaixa?.x ?? 0) - 24)).toBeLessThanOrEqual(1);
    await info.attach("barra-lateral-desktop", {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
  });

  for (const [largura, altura] of [
    [320, 568],
    [800, 600],
    [844, 390],
  ] as const) {
    test(`em ${largura} por ${altura} px, o menu permite alcançar todas as ações`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width: largura, height: altura });
      await page.goto("/");
      await abrirFolhaMais(page);
      const menu = page.getByRole("dialog", { name: "Mais", exact: true });
      await expect.poll(async () => (await menu.boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0);
      await expect
        .poll(async () => {
          const atual = await menu.boundingBox();
          return (atual?.y ?? 0) + (atual?.height ?? Infinity);
        })
        .toBeLessThanOrEqual(altura + 1);
      const caixa = await menu.boundingBox();
      expect(caixa).not.toBeNull();
      expect(caixa?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect((caixa?.x ?? 0) + (caixa?.width ?? Infinity)).toBeLessThanOrEqual(largura + 1);
      expect((caixa?.y ?? 0) + (caixa?.height ?? Infinity)).toBeLessThanOrEqual(altura + 1);
      expect(
        await menu.evaluate((elemento) => elemento.scrollWidth <= elemento.clientWidth + 1),
      ).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      const fechar = menu.getByRole("button", { name: "Fechar menu", exact: true });
      await expect(fechar).toBeInViewport();
      await expect(menu.getByRole("button", { name: /tema/i })).toHaveCount(0);
      expect(caixa?.width ?? Infinity).toBeLessThanOrEqual(largura + 1);
      for (const nome of ["Séries"]) {
        const acao = menu.getByRole("button", { name: nome, exact: true });
        await acao.scrollIntoViewIfNeeded();
        await expect(acao).toBeInViewport();
        const tamanho = await acao.boundingBox();
        expect(tamanho?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      const perfil = menu.getByRole("button", { name: /^Conta de / });
      await perfil.scrollIntoViewIfNeeded();
      await expect(perfil).toBeInViewport();
      expect((await perfil.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await perfil.click();
      const conta = page.getByRole("menu", { name: "Conta", exact: true });
      // No celular, o Tema fica no menu da conta, já que o cabeçalho segue a referência.
      const tema = conta.getByRole("group", { name: "Tema", exact: true });
      await tema.scrollIntoViewIfNeeded();
      await expect(tema).toBeInViewport();
      await expect(tema.getByRole("menuitemradio")).toHaveCount(3);
      for (const nome of ["Trocar senha", "Sair da conta"]) {
        const acao = conta.getByRole("menuitem", { name: nome, exact: true });
        // Em paisagem baixa, a folha da conta rola até as últimas ações.
        await acao.scrollIntoViewIfNeeded();
        await expect(acao).toBeInViewport();
        // O popover abre com zoom; tolera arredondamento subpixel do navegador,
        // mas exige que a altura mínima configurada continue em 44 pixels.
        await expect
          .poll(async () => (await acao.boundingBox())?.height ?? 0)
          .toBeGreaterThanOrEqual(43.99);
        expect(
          await acao.evaluate((elemento) => parseFloat(getComputedStyle(elemento).minHeight)),
        ).toBeGreaterThanOrEqual(44);
      }
      await page.keyboard.press("Escape");
      await expect(conta).toBeHidden();
      await info.attach(`menu-${largura}-${altura}`, {
        body: await page.screenshot({ animations: "disabled" }),
        contentType: "image/png",
      });
      await fechar.click();
      await expect(menu).toBeHidden();
      await expect(
        page
          .getByRole("navigation", { name: "Navegação principal" })
          .getByRole("button", { name: /^Mais/ }),
      ).toBeFocused();
      const cabecalho = page.getByRole("banner");
      expect(
        await cabecalho.evaluate((elemento) => elemento.scrollWidth <= elemento.clientWidth + 1),
      ).toBe(true);
    });
  }

  test("as metades do login são simétricas", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.context().clearCookies();
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Acessar painel" })).toBeVisible();
    const aside = await page.locator("aside").boundingBox();
    const principal = await page.locator("main").boundingBox();
    expect(Math.abs((aside?.width ?? 0) - (principal?.width ?? 0))).toBeLessThanOrEqual(1);
  });

  test("no celular os campos do login têm margem confortável", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.context().clearCookies();
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "A frequência da escola em um só lugar." }),
    ).toBeVisible();
    await aguardarHidratacao(page, "form button");
    const campo = await page.locator("#email").boundingBox();
    expect(campo?.width ?? 0).toBeLessThanOrEqual(330);
    expect(campo?.x ?? 0).toBeGreaterThanOrEqual(28);

    // O cartão sobrepõe o cabeçalho verde sem estourar a largura útil.
    const cartao = await page
      .locator('main section[aria-labelledby="titulo-entrada"]')
      .boundingBox();
    expect(cartao).not.toBeNull();
    expect(cartao?.x ?? 0).toBeGreaterThanOrEqual(8);
  });
  // A massa permite conferir a largura das listas de frequência.
  test.describe("com turmas cadastradas", () => {
    test.beforeAll(criarMassaE2E);
    test.afterAll(limparMassaE2E);

    test("em monitor largo, cada visão centraliza o conteúdo na largura prevista", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1920, height: 1080 });
      await page.goto("/");
      await aguardarHidratacao(page);
      for (const [rotulo, visao, largura] of [
        ["Painel", "painel", TOKENS_LAYOUT.largura.gestao],
        ["Chamada", "chamada", TOKENS_LAYOUT.largura.gestao],
        ["Chamada Parcial", "chamada-parcial", TOKENS_LAYOUT.largura.gestao],
        ["Relatórios", "relatorios", TOKENS_LAYOUT.largura.excepcional],
        ["Gestão", "gestao", TOKENS_LAYOUT.largura.gestao],
      ] as const) {
        await trocarVisao(page, rotulo, visao);
        const painel = await painelAtivoDaVisao(page);
        await expect(painel).toHaveAttribute("aria-label", rotulo);
        // A calha da rolagem fica reservada e não entra no centro do painel.
        const centroPainel = await painel.evaluate(
          (elemento) =>
            elemento.getBoundingClientRect().x + elemento.clientLeft + elemento.clientWidth / 2,
        );
        // A coluna do conteúdo é a primeira caixa da tela com largura máxima.
        const conteudo = await painel.evaluate((elemento) => {
          const coluna = [...elemento.querySelectorAll("div")].find(
            (caixa) => getComputedStyle(caixa).maxWidth !== "none",
          );
          const { x = 0, width = 0 } = coluna?.getBoundingClientRect() ?? {};
          return { largura: width, centro: x + width / 2 };
        });
        expect(conteudo.largura, rotulo).toBe(largura);
        expect(Math.abs(centroPainel - conteudo.centro), rotulo).toBeLessThanOrEqual(1);
      }
    });
  });
});
