// Marcas F e P da Chamada pelo ponto da tela: o toque e o clique longo do mouse alternam a falta.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { abrirChamada, abrirDiaSeResumo, aguardarHidratacao } from "../helpers/pagina";

test.use({ serviceWorkers: "block" });
test.beforeAll(criarMassaE2E);
test.afterAll(limparMassaE2E);

async function abrirLista(page: Page) {
  const painel = await abrirChamada(page, /^E2E Ano A$/);
  const grupo = painel.getByRole("group", { name: "Marcação de E2E Aluno Um", exact: true });
  const presente = grupo.getByRole("button", { name: "Presente: E2E Aluno Um", exact: true });
  const falta = grupo.getByRole("button", { name: "Falta: E2E Aluno Um", exact: true });
  await expect(presente).toHaveAttribute("aria-pressed", "true");
  // Liberar o sábado troca a barra; a posição só vale com a confirmação fora da tela.
  await expect(page.getByRole("alertdialog", { includeHidden: true })).not.toBeAttached();
  return { painel, presente, falta };
}

async function centro(marca: Locator) {
  await marca.scrollIntoViewIfNeeded();
  await expect(marca).toBeInViewport();
  const caixa = await marca.boundingBox();
  if (!caixa) throw new Error("Marca sem posição na tela.");
  return { x: caixa.x + caixa.width / 2, y: caixa.y + caixa.height / 2 };
}

async function toqueDuplo(page: Page, ponto: { x: number; y: number }) {
  await page.touchscreen.tap(ponto.x, ponto.y);
  await page.touchscreen.tap(ponto.x, ponto.y);
  // O que o segundo toque fechasse sairia da tela nesse tempo.
  await page.waitForTimeout(400);
}

test.describe("toque", () => {
  test.use({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });

  test("o toque em F marca a falta e o toque em P volta a presente", async ({ page }) => {
    const { presente, falta } = await abrirLista(page);
    const pontoF = await centro(falta);
    await page.touchscreen.tap(pontoF.x, pontoF.y);
    await expect(falta).toHaveAttribute("aria-pressed", "true");
    // A justificativa abre abaixo do aluno; o segundo toque usa a posição de agora.
    const pontoP = await centro(presente);
    await page.touchscreen.tap(pontoP.x, pontoP.y);
    await expect(presente).toHaveAttribute("aria-pressed", "true");
    await expect(falta).toHaveAttribute("aria-pressed", "false");
  });

  test("o toque duplo em Salvar abre a revisão e não a confirma", async ({ page }) => {
    const { painel } = await abrirLista(page);
    const envios: string[] = [];
    page.on("request", (pedido) => {
      if (pedido.method() === "POST") envios.push(new URL(pedido.url()).pathname);
    });
    // No celular, a janela abre com Salvar por cima do botão da barra.
    const salvar = painel.getByRole("button", { name: "Salvar chamada", exact: true });
    const caixa = await salvar.boundingBox();
    if (!caixa) throw new Error("Salvar sem posição na tela.");
    const ponto = { x: caixa.x + caixa.width / 2, y: caixa.y + caixa.height - 4 };
    await toqueDuplo(page, ponto);
    const revisao = page.getByRole("alertdialog", { name: "Salvar a chamada?", exact: true });
    await expect(revisao).toBeVisible();
    const confirmar = revisao.getByRole("button", { name: "Salvar", exact: true });
    const alvo = await confirmar.boundingBox();
    if (!alvo) throw new Error("Confirmação sem posição na tela.");
    expect(ponto.x).toBeGreaterThan(alvo.x);
    expect(ponto.x).toBeLessThan(alvo.x + alvo.width);
    expect(ponto.y).toBeGreaterThan(alvo.y);
    expect(ponto.y).toBeLessThan(alvo.y + alvo.height);
    expect(envios).toEqual([]);
  });

  test("o toque duplo na justificativa abre a lista e não escolhe a opção que a cobre", async ({
    page,
  }) => {
    // Sem espaço abaixo do campo, a lista abre por cima dele.
    await page.setViewportSize({ width: 412, height: 420 });
    const { painel, falta } = await abrirLista(page);
    await falta.tap();
    const campo = painel.getByRole("combobox", {
      name: "Justificativa da falta de E2E Aluno Um",
      exact: true,
    });
    const ponto = await centro(campo);
    await toqueDuplo(page, ponto);
    const lista = page.getByRole("listbox");
    await expect(lista).toBeVisible();
    await expect(lista.getByRole("option", { selected: true })).toHaveText("Sem justificativa");
    const caixa = await lista.boundingBox();
    if (!caixa) throw new Error("Lista sem posição na tela.");
    expect(ponto.y).toBeGreaterThan(caixa.y);
    expect(ponto.y).toBeLessThan(caixa.y + caixa.height);
    await lista.getByRole("option", { name: "Dentista", exact: true }).tap();
    await expect(lista).toBeHidden();
    await expect(campo).toHaveText("Dentista");
  });

  test("o toque duplo no seletor com busca deixa a lista aberta, sem escolher uma opção", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 412, height: 420 });
    await page.goto("/?visao=saidas");
    await aguardarHidratacao(page);
    await abrirDiaSeResumo(page);
    const campo = page.locator("#saida-aluno");
    const ponto = await centro(campo);
    await toqueDuplo(page, ponto);
    const lista = page.getByRole("listbox");
    await expect(lista).toBeVisible();
    await expect(campo).toHaveValue("");
    await lista.getByRole("option", { name: /^E2E Aluno Um/ }).tap();
    await expect(lista).toBeHidden();
    await expect(campo).toHaveValue(/^E2E Aluno Um/);
  });
});

test("segurar o mouse em F marca a falta, com a justificativa fechada", async ({ page }) => {
  const { painel, falta } = await abrirLista(page);
  const ponto = await centro(falta);
  await page.mouse.move(ponto.x, ponto.y);
  await page.mouse.down();
  // O clique longo mantém o estado :active sobre a marca.
  await page.waitForTimeout(200);
  await page.mouse.up();
  await expect(falta).toHaveAttribute("aria-pressed", "true");
  await expect(
    painel.getByRole("combobox", { name: "Justificativa da falta de E2E Aluno Um", exact: true }),
  ).toHaveAttribute("aria-expanded", "false");
});
