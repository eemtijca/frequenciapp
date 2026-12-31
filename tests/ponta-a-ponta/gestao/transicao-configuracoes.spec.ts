// Navegação móvel de Configurações e disponibilidade de Salvar durante a troca de seção.
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  acaoSalvarConfiguracoes,
  exporConfiguracoes,
  menuMovel,
  selecionarCategoriaConfiguracoes,
} from "../../helpers/categorias-configuracoes";
import { aguardarHidratacao, trocarVisao } from "../helpers/pagina";

test.use({ serviceWorkers: "block", viewport: { width: 320, height: 844 }, hasTouch: true });

async function abrirGestao(page: Page) {
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Gestão", "gestao");
}

function inteiroNaFaixa(guia: Locator) {
  return guia.evaluate((elemento) => {
    const faixa = elemento.closest("nav")?.getBoundingClientRect();
    const alvo = elemento.getBoundingClientRect();
    return !!faixa && alvo.left >= faixa.left - 0.5 && alvo.right <= faixa.right + 0.5;
  });
}

test("revela Dados ao entrar e Escola ao voltar, sem rolar o documento", async ({ page }) => {
  await abrirGestao(page);
  const posicaoDoDocumento = () => page.evaluate(() => [window.scrollX, window.scrollY]);
  const antes = await posicaoDoDocumento();
  await selecionarCategoriaConfiguracoes(page, "Dados");
  const faixa = page.getByRole("navigation", { name: "Seções de configurações", exact: true });
  const dados = faixa.getByRole("button", { name: "Dados", exact: true });
  const escola = faixa.getByRole("button", { name: "Escola", exact: true });
  await expect(dados).toHaveAttribute("aria-current", "page");
  await expect.poll(() => inteiroNaFaixa(dados)).toBe(true);
  expect(await inteiroNaFaixa(escola)).toBe(false);
  expect(await posicaoDoDocumento()).toEqual(antes);

  await selecionarCategoriaConfiguracoes(page, "Escola", "Geral");
  await expect(escola).toHaveAttribute("aria-current", "page");
  await expect.poll(() => inteiroNaFaixa(escola)).toBe(true);
  expect(await posicaoDoDocumento()).toEqual(antes);
});

test("tira Salvar do alcance enquanto Planilhas carrega e retoma a revisão", async ({ page }) => {
  const liberarLeitura = Promise.withResolvers<void>();
  await page.route("**/api/planilha", async (rota) => {
    await liberarLeitura.promise;
    await rota.fulfill({ status: 503, json: { error: "Leitura de teste indisponível." } });
  });
  let gravacoes = 0;
  await page.route("**/api/configuracoes/lote", async (rota) => {
    gravacoes++;
    await rota.abort();
  });
  try {
    await abrirGestao(page);
    await selecionarCategoriaConfiguracoes(page, "Escola", "Geral");
    const salvar = acaoSalvarConfiguracoes(page);
    await expect(salvar).toHaveCount(0);
    await page.getByRole("switch", { name: "Saídas e Entradas", exact: true }).tap();
    await expect(salvar).toBeEnabled();

    const menu = await exporConfiguracoes(page);
    await menu.getByRole("button", { name: "Configurações: Planilhas", exact: true }).tap();
    await expect(menuMovel(page)).toBeHidden();
    const painel = page.locator('[data-pager="principal"]');
    // A barra faz parte do conteúdo: inerte, ela sai do alcance do toque e do leitor de tela.
    await expect(painel).toHaveAttribute("inert", "");
    await expect(salvar).toHaveCount(0);

    liberarLeitura.resolve();
    await expect(painel).not.toHaveAttribute("inert", "");
    await expect(salvar).toBeEnabled();
    await salvar.tap();
    const revisao = page.getByRole("alertdialog", { name: "Salvar configurações?", exact: true });
    await expect(revisao).toContainText("Recursos da escola");
    await revisao.getByRole("button", { name: "Continuar revisando", exact: true }).tap();
    expect(gravacoes).toBe(0);
  } finally {
    liberarLeitura.resolve();
  }
});
