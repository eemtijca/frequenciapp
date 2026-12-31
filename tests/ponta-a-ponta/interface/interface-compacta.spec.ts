// Chamada em cada tamanho de tela: alunos à vista, teclado, barra de salvar e aviso de falha.
// Também confere a atualização da tela ativa, com rascunho e sem conexão.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { medirAreaToque } from "../../apoio/area-toque";
import {
  abrirConfiguracoesDaGestao,
  barraRascunhoConfiguracoes,
} from "../../helpers/categorias-configuracoes";
import { comBanco, criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { diaDeChamada } from "../helpers/dia";
import {
  abrirChamada,
  abrirMenuConta,
  aguardarHidratacao,
  barraDaChamada,
  confirmarSalvarChamada,
  fecharMenuConta,
  situacaoDaChamada,
  trocarVisao,
} from "../helpers/pagina";

test.use({ serviceWorkers: "block" });

const TURMA = /^E2E Ano A$/;
const TOTAL = 24;

test.beforeAll(async () => {
  await criarMassaE2E();
  await comBanco(async (cliente) => {
    await cliente.query(
      `insert into alunos (nome, turma_id, turma_original_id, ordem, ativo, criado_em)
       select 'E2E Aluno da Lista ' || linha, t.id, t.id, linha, true, $1
       from turmas t join series s on s.id = t.serie_id
       cross join generate_series(3, $2::int) as linhas(linha)
       where s.nome = 'E2E Ano' and t.nome = 'A'`,
      [`${diaDeChamada()}T12:00:00Z`, TOTAL],
    );
  });
});
test.afterAll(limparMassaE2E);

type Caixa = NonNullable<Awaited<ReturnType<Locator["boundingBox"]>>>;

const linhasDaChamada = (chamada: Locator) =>
  chamada.getByRole("list", { name: "Alunos da chamada", exact: true }).getByRole("listitem");
const botaoDaLinha = (linha: Locator) => linha.locator("button[data-marcar-falta]");

async function caixaDe(alvo: Locator): Promise<Caixa> {
  const caixa = await alvo.boundingBox();
  if (!caixa) throw new Error(`Sem posição na tela: ${alvo.toString()}.`);
  return caixa;
}

function sobrepoe(a: Caixa, b: Caixa) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Anda com Tab, ou Shift+Tab, até o botão da linha. */
async function andarAte(page: Page, linha: Locator, tecla: "Tab" | "Shift+Tab"): Promise<void> {
  const alvo = botaoDaLinha(linha);
  for (let passo = 0; passo < 12; passo += 1) {
    await page.keyboard.press(tecla);
    if (await alvo.evaluate((elemento) => elemento === document.activeElement)) break;
  }
  await expect(alvo).toBeFocused();
}

/** O botão em foco fica inteiro entre o topo preso da lista e a barra de salvar. */
async function conferirFocoLivre(chamada: Locator, linha: Locator): Promise<void> {
  const topo = chamada.getByRole("button", { name: "Resumo", exact: true }).locator("..");
  await expect
    .poll(
      async () => {
        const preso = await caixaDe(topo);
        const foco = await caixaDe(botaoDaLinha(linha));
        const barra = await caixaDe(barraDaChamada(chamada));
        return {
          sobOTopo: Math.max(0, Math.round(preso.y + preso.height - foco.y)),
          sobABarra: Math.max(0, Math.round(foco.y + foco.height - barra.y)),
        };
      },
      { message: "Pixels cobertos do botão em foco.", timeout: 5_000 },
    )
    .toEqual({ sobOTopo: 0, sobABarra: 0 });
}

for (const { largura, altura, alunos } of [
  { largura: 1440, altura: 900, alunos: 24 },
  { largura: TOKENS_LAYOUT.breakpoints.lg - 1, altura: 900, alunos: 22 },
  { largura: 390, altura: 844, alunos: 9 },
  { largura: 320, altura: 844, alunos: 8 },
]) {
  test(`a chamada mostra ${alunos} alunos e segue o teclado em ${largura} por ${altura}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: largura, height: altura });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const chamada = await abrirChamada(page, TURMA);
    const linhas = linhasDaChamada(chamada);
    const barra = barraDaChamada(chamada);
    await expect(linhas).toHaveCount(TOTAL);
    await expect(situacaoDaChamada(chamada)).toHaveText("Chamada não iniciada");
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const { y: topoDaBarra } = await caixaDe(barra);
    const inteiras = await linhas.evaluateAll(
      (itens, limite) =>
        itens.filter((item) => item.getBoundingClientRect().bottom <= limite).length,
      topoDaBarra,
    );
    expect(inteiras).toBeGreaterThanOrEqual(alunos);

    // Tab leva até o último aluno, e a volta não o esconde sob a contagem presa no topo.
    const ultima = linhas.last();
    await botaoDaLinha(linhas.nth(TOTAL - 2)).focus();
    await andarAte(page, ultima, "Tab");
    await conferirFocoLivre(chamada, ultima);
    await page.keyboard.press("Space");
    await expect(botaoDaLinha(ultima)).toHaveAttribute("aria-pressed", "true");
    await botaoDaLinha(linhas.nth(2)).focus();
    await andarAte(page, linhas.nth(1), "Shift+Tab");
    await conferirFocoLivre(chamada, linhas.nth(1));

    // A barra vai de lado a lado da área da tela, com as ações inteiras e largas para o toque.
    const secao = await caixaDe(chamada);
    const rodape = await caixaDe(barra);
    expect(rodape.x).toBeCloseTo(secao.x, 0);
    expect(rodape.width).toBeCloseTo(secao.width, 0);
    expect(rodape.x + rodape.width).toBeLessThanOrEqual(largura);
    for (const acao of ["Descartar", "Salvar chamada"]) {
      const area = await medirAreaToque(barra.getByRole("button", { name: acao, exact: true }));
      expect(Math.min(area.width, area.height)).toBeGreaterThanOrEqual(TOKENS_LAYOUT.alvoToque);
      expect(area.recebeToque).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      largura,
    );
  });
}

/** Na tela ampliada, o arredondamento deixa menos de um pixel entre a barra e a navegação. */
async function conferirBarraEncostada(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      const barra = await caixaDe(page.locator('footer[aria-label="Barra de salvamento"]'));
      const navegacao = await caixaDe(page.locator('nav[aria-label="Navegação principal"]').last());
      return Math.abs(navegacao.y - (barra.y + barra.height));
    })
    .toBeLessThan(1);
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
    const chamada = await abrirChamada(page, TURMA);
    if (zoom !== 100) {
      const conta = await abrirMenuConta(page);
      await conta.getByRole("menuitemradio", { name: `${zoom}%` }).click();
      await fecharMenuConta(page);
    }
    const linhas = linhasDaChamada(chamada);
    await expect(linhas).toHaveCount(TOTAL);
    if (areaSegura > 0) {
      const navegacao = await caixaDe(page.locator('nav[aria-label="Navegação principal"]').last());
      expect(navegacao.height).toBe(TOKENS_LAYOUT.barra.inferior + areaSegura);
    }
    const rolagem = page.locator('[data-pager="principal"] > section:not([hidden])');
    for (const fracao of [0, 0.5, 1]) {
      await rolagem.evaluate((alvo, parte) => {
        alvo.scrollTop = (alvo.scrollHeight - alvo.clientHeight) * parte;
      }, fracao);
      await conferirBarraEncostada(page);
    }
    const ultima = await caixaDe(linhas.last());
    expect(ultima.y + ultima.height).toBeLessThanOrEqual(
      (await caixaDe(barraDaChamada(chamada))).y,
    );

    // Lista curta: só um aluno com falta.
    await botaoDaLinha(linhas.first()).click();
    await chamada.getByRole("button", { name: "Resumo", exact: true }).click();
    await expect(linhas).toHaveCount(1);
    await conferirBarraEncostada(page);
  });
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
    let envios = 0;
    await page.route("**/api/frequencias", async (rota) => {
      if (rota.request().method() !== "POST") return rota.continue();
      envios += 1;
      await rota.fulfill({ status: 503, json: { error: mensagem } });
    });

    const chamada = await abrirChamada(page, TURMA);
    const linhas = linhasDaChamada(chamada);
    await expect(linhas).toHaveCount(TOTAL);
    for (let indice = 0; indice < Math.max(1, faltasFiltradas); indice += 1) {
      await botaoDaLinha(linhas.nth(indice)).click();
    }
    if (faltasFiltradas) {
      await chamada.getByRole("button", { name: "Resumo", exact: true }).click();
      await expect(linhas).toHaveCount(faltasFiltradas);
    }
    await confirmarSalvarChamada(chamada);
    const aviso = page.getByRole("alert").filter({
      hasText: mensagem,
      has: page.getByRole("button", { name: "Fechar aviso", exact: true }),
    });
    await expect(aviso).toBeVisible();
    await expect(situacaoDaChamada(chamada)).toHaveText("Falha ao salvar");
    expect(envios).toBe(1);
    // A tela reserva o espaço do aviso no quadro seguinte ao da entrada dele.
    await expect(page.locator("html")).toHaveAttribute("style", /--altura-avisos/);

    const ultima = linhas.last();
    await botaoDaLinha(linhas.nth((await linhas.count()) - 2)).focus();
    await andarAte(page, ultima, "Tab");
    await conferirFocoLivre(chamada, ultima);
    const alerta = await caixaDe(aviso);
    const rodape = await caixaDe(barraDaChamada(chamada));
    expect(sobrepoe(await caixaDe(ultima), alerta)).toBe(false);
    expect(sobrepoe(rodape, alerta)).toBe(false);
    if (largura < TOKENS_LAYOUT.breakpoints.lg) {
      // O aviso fica acima da barra de salvar, que continua encostada na navegação.
      await conferirBarraEncostada(page);
      expect(alerta.y + alerta.height).toBeLessThanOrEqual(rodape.y);
    }
    // A lista segue em uso: o toque marca a falta ou fecha a justificativa aberta na última.
    await page.keyboard.press("Space");
    if (faltasFiltradas)
      await expect(botaoDaLinha(ultima)).toHaveAttribute("aria-expanded", "false");
    else await expect(botaoDaLinha(ultima)).toHaveAttribute("aria-pressed", "true");
  });
}

const atualizarTela = (page: Page) =>
  page.getByRole("button", { name: "Atualizar tela", exact: true }).first().click();

test("na revisão, o teclado para na lista de faltas e rola até o último nome", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 520 });
  const chamada = await abrirChamada(page, TURMA);
  const linhas = linhasDaChamada(chamada);
  for (let indice = 0; indice < TOTAL; indice += 1) await botaoDaLinha(linhas.nth(indice)).click();
  await barraDaChamada(page).getByRole("button", { name: "Salvar chamada", exact: true }).click();
  const lista = page
    .getByRole("alertdialog", { name: "Salvar a chamada?", exact: true })
    .getByRole("list", { name: "Alunos com falta", exact: true });
  const ultimo = lista.getByRole("listitem").last();
  await expect(lista.getByRole("listitem")).toHaveCount(TOTAL);
  await expect(ultimo).not.toBeInViewport();
  await page.keyboard.press("Shift+Tab");
  await expect(lista).toBeFocused();
  await page.keyboard.press("End");
  await expect(ultimo).toBeInViewport();
});

test("o botão global atualiza a tela ativa e não descarta um rascunho", async ({ page }) => {
  await page.goto("/?visao=painel");
  await aguardarHidratacao(page);
  const pedido = page.waitForResponse(
    (item) =>
      new URL(item.url()).pathname === "/api/frequencias" && item.request().method() === "GET",
  );
  await atualizarTela(page);
  expect((await pedido).status()).toBe(200);

  // Em Configurações, o rascunho bloqueia a atualização com uma orientação clara.
  await trocarVisao(page, "Gestão", "gestao");
  await abrirConfiguracoesDaGestao(page);
  await page
    .locator('[data-secao="config-recursos"]')
    .getByRole("switch", { name: "Saídas e Entradas" })
    .click();
  const barra = barraRascunhoConfiguracoes(page);
  await expect(barra).toContainText("Alterações em 1 seção");
  await atualizarTela(page);
  await expect(
    page.getByText("Salve ou descarte as alterações antes de atualizar.", { exact: true }),
  ).toBeVisible();
  await barra.getByRole("button", { name: "Descartar", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "Descartar alterações?", exact: true })
    .getByRole("button", { name: "Descartar", exact: true })
    .click();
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
  await atualizarTela(page);
  await expect(
    page.getByText("Sem conexão. Os dados atuais continuam na tela.", { exact: true }),
  ).toBeVisible();
  expect(pedidos).toHaveLength(antes);
  await context.setOffline(false);
});
