// Barra de salvamento e foco da Chamada, além da atualização global da tela ativa.
import { abrirConfiguracoesDaGestao } from "../../helpers/categorias-configuracoes";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { comBanco, criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { diaDeChamada } from "../helpers/dia";
import {
  abrirDiaSeResumo,
  abrirMenuConta,
  aguardarHidratacao,
  escolherTurmaNaChamada,
  fecharMenuConta,
  liberarSabadoSeNecessario,
  trocarVisao,
} from "../helpers/pagina";

test.use({ serviceWorkers: "block" });

test.beforeAll(async () => {
  await criarMassaE2E();
  await comBanco(async (cliente) => {
    await cliente.query(
      `insert into alunos (nome, turma_id, turma_original_id, ordem, ativo, criado_em)
       select 'E2E Aluno da Lista ' || linha, t.id, t.id, linha, true, $1
       from turmas t join series s on s.id = t.serie_id
       cross join generate_series(3, 24) as linhas(linha)
       where s.nome = 'E2E Ano' and t.nome = 'A'`,
      [`${diaDeChamada()}T12:00:00Z`],
    );
  });
});
test.afterAll(limparMassaE2E);

async function abrirChamadaDoDia(page: Page) {
  await page.goto("/?visao=chamada");
  await aguardarHidratacao(page);
  await abrirDiaSeResumo(page);
  const chamada = page.getByRole("region", { name: "Fazer chamada", exact: true });
  const turmas = chamada.getByRole("group", { name: "Turma atual", exact: true });
  if (await turmas.count()) {
    await escolherTurmaNaChamada(chamada, /E2E Ano A/);
    const seletor = turmas.getByRole("button", { name: "Turmas", exact: true });
    if ((await seletor.getAttribute("aria-expanded")) === "true") await seletor.click();
  }
  await liberarSabadoSeNecessario(chamada);
  return chamada;
}

for (const [nome, largura, altura] of [
  ["desktop", 1440, 900],
  ["logo antes das duas colunas", TOKENS_LAYOUT.breakpoints.lg - 1, 900],
  ["tablet", 905, 900],
  ["tablet estreito", 768, 900],
  ["celular", 390, 844],
  ["celular estreito", 320, 844],
] as const) {
  test(`rodapé de salvamento no ${nome}`, async ({ page }) => {
    await page.setViewportSize({ width: largura, height: altura });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const chamada = await abrirChamadaDoDia(page);

    const lista = chamada.getByRole("list", { name: "Alunos da chamada" });
    const linhas = lista.getByRole("listitem");
    await expect(linhas).toHaveCount(24);
    const aluno = lista.getByRole("button", { name: /^E2E Aluno Um\b/ });
    const salvar = chamada.getByRole("button", { name: "Salvar", exact: true });
    await expect(salvar).toBeEnabled();
    const iniciar = chamada
      .getByRole("region", { name: "Situação da chamada", exact: true })
      .getByRole("button", { name: "Iniciar", exact: true });
    await expect(iniciar).toBeEnabled();
    expect((await iniciar.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await chamada.evaluate((elemento) => elemento.closest('section[role="group"]')?.scrollTo(0, 0));
    const barra = chamada.locator('footer[aria-label="Barra de salvamento"]');
    await expect(barra).toHaveCount(1);
    await expect(barra).toBeVisible();
    // No celular a barra fica ancorada à tela; nas duas colunas, é o rodapé do
    // cartão Resumo da turma, como na referência.
    const duasColunas = largura >= TOKENS_LAYOUT.breakpoints.lg;
    await expect(barra).toHaveCSS("border-radius", "0px");
    const caixaInicial = await barra.boundingBox();
    const primeira = await linhas.first().boundingBox();
    const referencia = await linhas.nth(largura <= 320 ? 2 : 5).boundingBox();
    if (!caixaInicial || !primeira || !referencia)
      throw new Error("A barra ou a lista não apareceu.");
    expect(primeira.height).toBeGreaterThanOrEqual(48);
    // Linha da referência: 72 px no desktop (avatar ao lado de nome e subtítulo) e
    // 64 px no celular; a 320 px o nome pode quebrar.
    expect(primeira.height).toBeLessThanOrEqual(largura <= 320 ? 80 : duasColunas ? 72 : 64);
    expect(primeira.y).toBeLessThan(altura / 2 + 64);
    if (duasColunas) {
      const cartao = chamada.getByRole("region", { name: "Resumo da turma", exact: true });
      await expect(cartao.locator('footer[aria-label="Barra de salvamento"]')).toHaveCount(1);
      const caixaCartao = await cartao.boundingBox();
      const alunos = await lista.boundingBox();
      if (!caixaCartao || !alunos) throw new Error("O contexto da Chamada não apareceu.");
      expect(caixaInicial.x).toBeGreaterThan(alunos.x + alunos.width);
      expect(caixaInicial.x).toBeGreaterThan(caixaCartao.x);
      expect(caixaInicial.y + caixaInicial.height).toBeLessThanOrEqual(
        caixaCartao.y + caixaCartao.height,
      );
      expect(referencia.y + referencia.height).toBeLessThanOrEqual(altura);
    } else {
      // No sábado o botão de liberação ocupa uma linha sobre a lista; a
      // referência desce na mesma medida sem ficar sob a barra de salvamento.
      const sabado = chamada.getByRole("button", {
        name: /^Desbloquear sábado letivo$|^Sábado letivo$/,
      });
      const alturaSabado = (await sabado.isVisible().catch(() => false))
        ? ((await sabado.boundingBox())?.height ?? 0) + 8
        : 0;
      expect(referencia.y + referencia.height).toBeLessThanOrEqual(caixaInicial.y + alturaSabado);
    }
    // No desktop o rodapé reúne a situação e o Salvar em largura total.
    expect(caixaInicial.height).toBeLessThan(duasColunas ? 136 : 84);
    // Com uma só turma não há seletor: o nome da turma aparece no título da lista.
    await expect(
      chamada.getByRole("heading", { level: 2, name: "E2E Ano A", exact: true }),
    ).toBeVisible();
    await expect(chamada.getByRole("button", { name: /^Data da chamada:/ })).toBeVisible();

    await expect(aluno).toBeEnabled();
    await aluno.click();
    await expect(aluno).toHaveAttribute("aria-pressed", "true");
    const descartar = barra.getByRole("button", { name: "Descartar" });
    await expect(descartar).toBeVisible();

    if (largura === 1440) {
      const lateral = chamada.locator('[data-coluna="painel"] footer');
      await salvar.focus();
      await page.setViewportSize({ width: TOKENS_LAYOUT.breakpoints.lg - 1, height: altura });
      await expect(lateral).toHaveCount(0);
      await expect(salvar).toBeFocused();
      await page.keyboard.press("Enter");
      const revisao = page.getByRole("alertdialog", { name: "Salvar chamada?", exact: true });
      await expect(revisao).toBeVisible();
      await page.setViewportSize({ width: largura, height: altura });
      // O fundo do diálogo fica fora da árvore de acessibilidade enquanto ele está aberto.
      await expect(page.locator('[data-coluna="painel"] footer')).toHaveCount(1);
      await revisao.getByRole("button", { name: "Continuar revisando" }).click();
      await expect(salvar).toBeFocused();
      await expect(aluno).toHaveAttribute("aria-pressed", "true");
    }

    const ultima = linhas.last();
    const ultimoAluno = ultima.locator("button[data-marcar-falta]");
    await linhas.nth(22).locator("button[data-marcar-falta]").focus();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      if (await ultimoAluno.evaluate((el) => el === document.activeElement)) break;
    }
    await expect(ultimoAluno).toBeFocused();
    await expect
      .poll(async () => {
        const linha = await ultima.boundingBox();
        const rodape = await barra.boundingBox();
        return Boolean(
          linha &&
          rodape &&
          linha.y >= 0 &&
          linha.y + linha.height <= altura &&
          (largura >= 1200 ? !sobrepoe(linha, rodape) : linha.y + linha.height <= rodape.y),
        );
      })
      .toBe(true);
    const rodape = await barra.boundingBox();
    const secao = await chamada.boundingBox();
    if (!rodape || !secao) throw new Error("A barra saiu da área da chamada.");
    if (!duasColunas) {
      // Abaixo de 1024 px a barra sangra até as bordas da tela, como na referência móvel.
      expect(Math.abs(rodape.x)).toBeLessThan(2);
      expect(Math.abs(rodape.width - largura)).toBeLessThan(2);
      expect(rodape.x + 2).toBeLessThan(secao.x);
    }
    expect(rodape.x).toBeGreaterThanOrEqual(0);
    expect(rodape.x + rodape.width).toBeLessThanOrEqual(largura);
    expect(rodape.y + rodape.height).toBeLessThanOrEqual(altura);
    await page.keyboard.press("Space");
    await expect(ultima.locator("button[data-marcar-falta]")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await salvar.click();
    const confirmacao = page.getByRole("alertdialog", { name: "Salvar chamada?", exact: true });
    await confirmacao.getByRole("button", { name: "Continuar revisando" }).click();
    await expect(confirmacao).toBeHidden();
    await descartar.click();
    const dialogo = page.getByRole("alertdialog", { name: "Descartar alterações?" });
    await dialogo.getByRole("button", { name: "Descartar", exact: true }).click();
    await expect(descartar).toHaveCount(0);
  });
}

/** Distância vertical entre a barra de salvar e a navegação inferior; zero é encostada. */
async function vaoAteNavegacao(page: Page): Promise<number> {
  const barra = await page.locator('footer[aria-label="Barra de salvamento"]').boundingBox();
  const navegacao = await page
    .locator('nav[aria-label="Navegação principal"]')
    .last()
    .boundingBox();
  if (!barra || !navegacao) throw new Error("Barra de salvar ou navegação sem posição.");
  return Math.round(navegacao.y - (barra.y + barra.height));
}

for (const [largura, areaSegura, zoom] of [
  [320, 0, 100],
  [390, 34, 100],
  [768, 0, 100],
  [390, 0, 125],
  [390, 34, 125],
] as const) {
  test(`a barra de salvar encosta na navegação a ${largura} px com área segura de ${areaSegura} px e zoom de ${zoom}%`, async ({
    page,
    browserName,
  }) => {
    test.skip(areaSegura > 0 && browserName !== "chromium", "A área segura é simulada por CDP.");
    await page.setViewportSize({ width: largura, height: 844 });
    if (areaSegura > 0) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: areaSegura } });
    }
    const chamada = await abrirChamadaDoDia(page);
    if (zoom !== 100) {
      const conta = await abrirMenuConta(page);
      await conta.getByRole("menuitemradio", { name: `${zoom}%` }).click();
      await fecharMenuConta(page);
    }
    const linhas = chamada.getByRole("list", { name: "Alunos da chamada" }).getByRole("listitem");
    await expect(linhas).toHaveCount(24);
    const rolagem = page.locator('[data-pager="principal"] > section:not([hidden])');
    if (areaSegura > 0) {
      const navegacao = page.locator('nav[aria-label="Navegação principal"]').last();
      expect((await navegacao.boundingBox())?.height).toBe(
        TOKENS_LAYOUT.barra.inferior + areaSegura,
      );
    }
    for (const fracao of [0, 0.5, 1]) {
      await rolagem.evaluate((alvo, parte) => {
        alvo.scrollTop = (alvo.scrollHeight - alvo.clientHeight) * parte;
      }, fracao);
      await expect.poll(() => vaoAteNavegacao(page)).toBe(0);
    }
    const ultima = await linhas.last().boundingBox();
    const barra = await chamada.locator('footer[aria-label="Barra de salvamento"]').boundingBox();
    if (!ultima || !barra) throw new Error("Última linha ou barra sem posição.");
    expect(ultima.y + ultima.height).toBeLessThanOrEqual(barra.y);

    // Lista curta: um aluno com falta e o filtro Faltas.
    await linhas.first().locator("button[data-marcar-falta]").click();
    await chamada.getByRole("button", { name: /^Resumo (de hoje|do dia)$/ }).click();
    await chamada
      .getByRole("group", { name: "Filtrar alunos" })
      .getByRole("button", { name: /Faltas/ })
      .click();
    await expect(linhas).toHaveCount(1);
    await expect.poll(() => vaoAteNavegacao(page)).toBe(0);
  });
}

type Caixa = NonNullable<Awaited<ReturnType<Locator["boundingBox"]>>>;

function sobrepoe(a: Caixa, b: Caixa) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

for (const [largura, altura, tema, faltasFiltradas] of [
  [320, 844, "dark", 0],
  [390, 844, "light", 0],
  [390, 844, "light", 3],
  [1440, 900, "light", 0],
] as const) {
  const recorte = faltasFiltradas ? ` com ${faltasFiltradas} faltas filtradas` : "";
  test(`a falha de salvamento não cobre o último aluno focado a ${largura} px${recorte}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: largura, height: altura });
    await page.emulateMedia({ colorScheme: tema, reducedMotion: "reduce" });
    const mensagem = "Falha simulada na gravação da chamada.";
    let enviosSimulados = 0;
    await page.route("**/api/frequencias", async (rota) => {
      if (rota.request().method() !== "POST") return rota.continue();
      enviosSimulados += 1;
      await rota.fulfill({ status: 503, json: { error: mensagem } });
    });

    const chamada = await abrirChamadaDoDia(page);
    const lista = chamada.getByRole("list", { name: "Alunos da chamada" });
    const linhas = lista.getByRole("listitem");
    await expect(linhas).toHaveCount(24);
    await lista.getByRole("button", { name: /^E2E Aluno Um\b/ }).click();
    if (faltasFiltradas) {
      for (let i = 1; i < faltasFiltradas; i++) {
        await linhas.nth(i).locator("button[data-marcar-falta]").click();
      }
      const resumo = chamada.getByRole("button", { name: /^Resumo (de hoje|do dia)$/ });
      await resumo.click();
      await chamada
        .getByRole("region", { name: /^Resumo (de hoje|do dia)$/ })
        .getByRole("button", { name: /Faltas\b/ })
        .click();
      await resumo.click();
      await expect(linhas).toHaveCount(faltasFiltradas);
    }
    await chamada.getByRole("button", { name: "Salvar", exact: true }).click();
    const confirmar = page.getByRole("alertdialog", { name: "Salvar chamada?", exact: true });
    await confirmar.getByRole("button", { name: "Salvar", exact: true }).click();
    const aviso = page.getByRole("alert").filter({
      hasText: mensagem,
      has: page.getByRole("button", { name: "Fechar aviso", exact: true }),
    });
    await expect(aviso).toBeVisible();
    expect(enviosSimulados).toBe(1);

    const ultima = linhas.last();
    const ultimoAluno = ultima.locator("button[data-marcar-falta]");
    await linhas
      .nth((await linhas.count()) - 2)
      .locator("button[data-marcar-falta]")
      .focus();
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      if (await ultimoAluno.evaluate((elemento) => elemento === document.activeElement)) break;
    }
    await expect(ultimoAluno).toBeFocused();
    const barra = chamada.locator('footer[aria-label="Barra de salvamento"]');
    await expect
      .poll(
        async () => {
          const [linha, alerta, rodape] = await Promise.all([
            ultima.boundingBox(),
            aviso.boundingBox(),
            barra.boundingBox(),
          ]);
          return Boolean(
            linha &&
            alerta &&
            rodape &&
            linha.y >= (largura >= 905 ? 64 : 56) &&
            linha.y + linha.height <= altura &&
            (largura >= 1200 ? !sobrepoe(linha, rodape) : linha.y + linha.height <= rodape.y) &&
            !sobrepoe(linha, alerta) &&
            !sobrepoe(rodape, alerta),
          );
        },
        { timeout: 2_000, message: "A linha focada e o rodapé ficam livres com o aviso visível." },
      )
      .toBe(true);
    if (largura < TOKENS_LAYOUT.breakpoints.lg) {
      // O aviso fica acima da barra de salvar, que continua encostada na navegação.
      expect(await vaoAteNavegacao(page)).toBe(0);
      const [alerta, rodape] = await Promise.all([aviso.boundingBox(), barra.boundingBox()]);
      if (!alerta || !rodape) throw new Error("Aviso ou barra sem posição.");
      expect(alerta.y + alerta.height).toBeLessThanOrEqual(rodape.y);
    }
    if (process.env.CAPTURAS_AVISO)
      await page.screenshot({
        path: `${process.env.CAPTURAS_AVISO}/aviso-${largura}-${faltasFiltradas}.png`,
      });
    await expect(ultimoAluno).toBeFocused();
    await page.keyboard.press("Space");
    if (faltasFiltradas) {
      await expect(linhas).toHaveCount(faltasFiltradas - 1);
    } else {
      await expect(ultima.locator("button[data-marcar-falta]")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    }
  });
}

test("o botão global atualiza a tela ativa e não descarta um rascunho", async ({ page }) => {
  await page.goto("/?visao=painel");
  await aguardarHidratacao(page);
  const pedido = page.waitForResponse(
    (item) =>
      new URL(item.url()).pathname === "/api/frequencias" && item.request().method() === "GET",
  );
  await page.getByRole("button", { name: "Atualizar tela", exact: true }).first().click();
  expect((await pedido).status()).toBe(200);

  // Em Configurações, o rascunho bloqueia a atualização com uma orientação clara.
  await trocarVisao(page, "Gestão", "gestao");
  await abrirConfiguracoesDaGestao(page);
  const recursos = page.locator('[data-secao="config-recursos"]');
  await recursos.getByRole("switch", { name: "Saídas e Entradas" }).click();
  const barra = page.getByRole("region", { name: "Rascunho de configurações", exact: true });
  await expect(barra).toBeVisible();

  // A barra segue a largura do conteúdo e não invade a coluna das categorias.
  const caixaBarra = await barra.boundingBox();
  const caixaConteudo = await page.locator("#config-grupo-escola").boundingBox();
  if (!caixaBarra || !caixaConteudo) throw new Error("O rascunho ou o conteúdo não apareceu.");
  expect(Math.abs(caixaBarra.x - caixaConteudo.x)).toBeLessThan(2);
  expect(Math.abs(caixaBarra.width - caixaConteudo.width)).toBeLessThan(2);

  await page.getByRole("button", { name: "Atualizar tela", exact: true }).first().click();
  await expect(
    page.getByText("Salve ou descarte as alterações antes de atualizar.", { exact: true }),
  ).toBeVisible();
  await expect(barra).toBeVisible();
  await page.getByRole("button", { name: "Descartar", exact: true }).click();
  const dialogo = page.getByRole("alertdialog", { name: "Descartar alterações?" });
  await dialogo.getByRole("button", { name: "Descartar", exact: true }).click();
  await expect(barra).toHaveCount(0);
});

test("sem conexão preserva os dados e não dispara a atualização", async ({ page, context }) => {
  await page.goto("/?visao=painel");
  await aguardarHidratacao(page);
  const pedidos: string[] = [];
  page.on("request", (pedido) => {
    if (pedido.url().includes("/api/frequencias")) pedidos.push(pedido.url());
  });
  await page.waitForTimeout(800);
  const antes = pedidos.length;
  await context.setOffline(true);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
  });
  await page.getByRole("button", { name: "Atualizar tela", exact: true }).first().click();
  await expect(
    page.getByText("Sem conexão. Os dados atuais continuam na tela.", { exact: true }),
  ).toBeVisible();
  expect(pedidos).toHaveLength(antes);
  await context.setOffline(false);
});
