// Percorre a navegação no desktop (rail) e no celular (barra inferior e folha "Mais").
import { expect, type Locator, type Page } from "@playwright/test";

export const menuMovel = (page: Page) => page.getByRole("dialog", { name: "Mais", exact: true });

/** A barra de salvar de Configurações só existe enquanto há rascunho. */
export const barraRascunhoConfiguracoes = (page: Page) =>
  page.getByRole("region", { name: "Rascunho de configurações", exact: true });

export const acaoSalvarConfiguracoes = (page: Page) =>
  barraRascunhoConfiguracoes(page).getByRole("button", { name: "Salvar", exact: true });

const navegacaoDesktop = (page: Page) =>
  page
    .getByRole("navigation", { name: "Seções do aplicativo", exact: true })
    .locator("visible=true");

const barraInferior = (page: Page) =>
  page
    .getByRole("navigation", { name: "Navegação principal", exact: true })
    .locator("visible=true");

export async function abrirFolhaMais(page: Page): Promise<Locator> {
  const folha = menuMovel(page);
  if (await folha.isVisible().catch(() => false)) {
    // Uma folha em saída ainda conta como visível; espera a transição terminar antes de decidir.
    await page.waitForTimeout(350);
    if (await folha.isVisible().catch(() => false)) return folha;
  }
  await page.getByRole("button", { name: /^Mais(?:, alterações não salvas)?$/ }).click();
  await expect(folha).toBeVisible();
  // Com a folha ainda subindo, o toque começa em um item, termina no vizinho e não aciona nenhum.
  await expect(folha.locator(":scope > div").first()).toHaveCSS(
    "transform",
    "matrix(1, 0, 0, 1, 0, 0)",
  );
  return folha;
}

export async function exporNavegacao(page: Page) {
  const desktop = navegacaoDesktop(page);
  const barra = barraInferior(page);
  await expect(desktop.or(barra).first()).toBeVisible();
  if ((await desktop.count()) > 0) return desktop.first();
  return barra.first();
}

export async function fecharNavegacaoMovel(page: Page) {
  const modal = menuMovel(page);
  if (await modal.isVisible().catch(() => false)) {
    // Uma folha em saída ainda conta como visível; espera a transição terminar antes de clicar.
    await page.waitForTimeout(350);
    if (await modal.isVisible().catch(() => false))
      await modal.getByRole("button", { name: "Fechar menu", exact: true }).click();
  }
  await expect(modal).toBeHidden();
}

export async function voltarAoMenuPrincipal(nav: Locator) {
  const painel = nav.getByRole("button", { name: "Painel", exact: true });
  const gestao = nav.getByRole("button", { name: "Voltar para Gestão", exact: true });
  const principal = nav.getByRole("button", { name: "Voltar ao menu principal", exact: true });
  await expect(painel.or(gestao).or(principal).first()).toBeVisible();
  if (await gestao.isVisible()) {
    await gestao.click();
    await expect(principal).toBeVisible();
  }
  if (await principal.isVisible()) await principal.click();
  await expect(painel).toBeVisible();
}

export async function exporNivelGestao(page: Page) {
  const desktop = navegacaoDesktop(page);
  if ((await desktop.count()) > 0) {
    const nav = desktop.first();
    const voltar = nav.getByRole("button", { name: "Voltar para Gestão", exact: true });
    const resumo = nav.getByRole("button", { name: "Resumo", exact: true });
    const series = nav.getByRole("button", { name: "Séries", exact: true });
    const painel = nav.getByRole("button", { name: "Painel", exact: true });
    await expect(voltar.or(resumo).or(series).or(painel).first()).toBeVisible();
    if (await voltar.isVisible()) await voltar.click();
    else if (await resumo.isVisible()) await voltarAoMenuPrincipal(nav);
    const gestao = nav.getByRole("button", { name: /^Gestão(?: Alterações não salvas)?$/ });
    if (await gestao.isVisible()) await gestao.click();
    return nav;
  }
  return abrirFolhaMais(page);
}

export async function selecionarCadastroGestao(page: Page, rotulo: string) {
  const nav = await exporNivelGestao(page);
  await nav
    .getByRole("button", { name: new RegExp(`^${rotulo}(?:\\. Alterações não salvas)?$`) })
    .click();
  await expect(menuMovel(page)).toBeHidden();
  await expect(page.getByRole("heading", { name: rotulo, level: 1, exact: true })).toBeVisible();
}

export async function exporConfiguracoes(page: Page) {
  const desktop = navegacaoDesktop(page);
  if (!((await desktop.count()) > 0)) {
    return abrirFolhaMais(page);
  }
  const nav = desktop.first();
  const voltar = nav.getByRole("button", { name: "Voltar para Gestão", exact: true });
  if (!(await voltar.isVisible())) {
    await exporNivelGestao(page);
    await nav.getByRole("button", { name: /^Configurações(?: Alterações não salvas)?$/ }).click();
  }
  await expect(voltar).toBeVisible();
  return nav;
}

export async function abrirConfiguracoesDaGestao(page: Page) {
  const titulo = page.getByRole("heading", { name: "Configurações", level: 1, exact: true });
  if (!(await titulo.isVisible())) {
    await selecionarCategoriaConfiguracoes(page, "Escola", "Geral");
  }
  await expect(titulo).toBeVisible();
}

/** Escola: Geral se apresenta como Recursos da escola; as demais seções usam o nome da categoria. */
function tituloDaSecao(categoria: string, secao = "Geral") {
  return categoria === "Escola" && secao === "Geral" ? "Recursos da escola" : categoria;
}

export async function conferirCategoriaConfiguracoes(
  page: Page,
  categoria: string,
  secao?: string,
) {
  await expect(
    page.getByRole("heading", { name: tituloDaSecao(categoria, secao), level: 2, exact: true }),
  ).toBeVisible({ timeout: 30_000 });
}

const PRIMEIRA_SECAO_MAIS: Record<string, string> = {
  Escola: "Escola: Geral",
  Horários: "Horários: Aulas",
  Planilhas: "Configurações: Planilhas",
  "Acesso e avisos": "Acesso e avisos: Diretores",
  Dados: "Configurações: Dados",
};

export async function selecionarCategoriaConfiguracoes(
  page: Page,
  categoria: string,
  secao?: string,
) {
  const desktop = navegacaoDesktop(page);
  if (!((await desktop.count()) > 0)) {
    const folha = await exporConfiguracoes(page);
    const comSecoes = ["Escola", "Horários", "Acesso e avisos"].includes(categoria);
    const alvo = secao
      ? comSecoes
        ? `${categoria}: ${secao}`
        : `Configurações: ${categoria}`
      : PRIMEIRA_SECAO_MAIS[categoria];
    await folha
      .getByRole("button", { name: new RegExp(`^${alvo}(?:\\. Alterações não salvas)?$`) })
      .click();
    await expect(menuMovel(page)).toBeHidden();
    await conferirCategoriaConfiguracoes(page, categoria, secao);
    return;
  }
  const nav = await exporConfiguracoes(page);
  const primeiraSecao: Record<string, string> = {
    Escola: "Geral",
    Horários: "Aulas",
    "Acesso e avisos": "Diretores",
  };
  const alvo = secao ?? primeiraSecao[categoria] ?? categoria;
  await nav
    .getByRole("button", { name: new RegExp(`^${alvo}(?:\\.? Alterações não salvas)?$`) })
    .click();
  await expect(menuMovel(page)).toBeHidden();
  await conferirCategoriaConfiguracoes(page, categoria, alvo);
}
