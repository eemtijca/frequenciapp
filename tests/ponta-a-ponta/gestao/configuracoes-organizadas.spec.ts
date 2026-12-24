// Navegação das configurações no celular, preservando o rascunho e a revisão antes de gravar.
import {
  abrirConfiguracoesDaGestao,
  exporConfiguracoes,
  menuMovel,
  selecionarCategoriaConfiguracoes,
} from "../../helpers/categorias-configuracoes";
import { expect, test, type Page } from "@playwright/test";
import { aguardarHidratacao, trocarVisao } from "../helpers/pagina";
import { descartarConfiguracoes, selecionarAcaoConfiguracoes } from "../helpers/configuracoes";

test.use({ serviceWorkers: "block", viewport: { width: 320, height: 844 }, hasTouch: true });

async function abrir(page: Page) {
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Gestão", "gestao");
  await abrirConfiguracoesDaGestao(page);
}

test("troca tarefas por toque e teclado sem perder o cadastro pendente ou gravar antes da revisão", async ({
  page,
}) => {
  const gravacoes: unknown[] = [];
  let importacoes = 0;
  page.on("request", (pedido) => {
    if (new URL(pedido.url()).pathname === "/api/backup" && pedido.method() === "POST") {
      importacoes++;
    }
  });
  await page.route("**/api/configuracoes/lote", (rota) => {
    gravacoes.push(rota.request().postDataJSON());
    return rota.fulfill({ status: 500, json: { error: "E2E Gravação inesperada." } });
  });
  await abrir(page);
  const cabecalho = page.getByRole("banner");
  const salvarCabecalho = cabecalho.getByRole("button", { name: "Salvar", exact: true });
  await expect(salvarCabecalho).toBeDisabled();
  const alvoSalvar = await salvarCabecalho.boundingBox();
  expect(alvoSalvar?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(alvoSalvar?.width ?? 0).toBeGreaterThanOrEqual(44);
  const areaToque = await salvarCabecalho.evaluate((botao) => {
    const alvo = getComputedStyle(botao, "::after");
    return {
      largura: Number.parseFloat(alvo.width) || 0,
      altura: Number.parseFloat(alvo.height) || 0,
    };
  });
  expect(areaToque.largura).toBeGreaterThanOrEqual(48);
  expect(areaToque.altura).toBeGreaterThanOrEqual(48);
  const tituloCabecalho = cabecalho.getByRole("paragraph").filter({ hasText: /^Configurações$/ });
  await expect(tituloCabecalho).toBeVisible();
  expect(await tituloCabecalho.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
  await selecionarCategoriaConfiguracoes(page, "Escola", "Cadastros");
  await expect(menuMovel(page)).toBeHidden();
  const justificativas = page.locator('[data-secao="config-justificativas"]');
  await expect(
    justificativas.getByRole("heading", { name: "Justificativas", exact: true }),
  ).toBeVisible();
  await expect(justificativas.getByLabel("Código", { exact: true })).toBeHidden();
  await justificativas.getByRole("button", { name: "Adicionar justificativa", exact: true }).tap();
  await justificativas.getByLabel("Código", { exact: true }).fill("E2EUI");
  await justificativas.getByLabel("Rótulo", { exact: true }).fill("E2E Cadastro em revisão");
  await justificativas.getByRole("button", { name: "Adicionar ao rascunho", exact: true }).tap();
  await expect(justificativas.getByText("E2E Cadastro em revisão", { exact: true })).toBeVisible();
  await exporConfiguracoes(page);
  const frequencia = menuMovel(page).getByRole("button", {
    name: "Escola: Frequência",
    exact: true,
  });
  await frequencia.focus();
  await page.keyboard.press("Enter");
  await expect(menuMovel(page)).toBeHidden();
  await expect(page.getByRole("heading", { name: "Escola", level: 2, exact: true })).toBeFocused();
  await expect(justificativas).toBeHidden();
  await selecionarCategoriaConfiguracoes(page, "Dados");
  const copia = page.locator('[data-secao="config-copia"]');
  await expect(
    copia.getByRole("heading", { name: "Cópia de segurança", exact: true }),
  ).toBeVisible();
  await expect(copia.getByText(/sem substituir os que já existem/)).toBeVisible();
  await expect(copia.getByText(/Por padrão, o ZIP é protegido por senha/)).toBeVisible();
  await expect(copia.getByText(/JSON original sem senha/)).toBeVisible();
  const importarCopia = copia.getByRole("button", { name: "Importar cópia", exact: true });
  await importarCopia.focus();
  await page.keyboard.press("Enter");
  const importar = page.getByRole("alertdialog", { name: "Importar cópia?", exact: true });
  await expect(importar).toContainText("registros que já existem são mantidos");
  await importar.getByRole("button", { name: "Cancelar", exact: true }).tap();
  await expect(importarCopia).toBeFocused();
  expect(importacoes).toBe(0);
  await selecionarAcaoConfiguracoes(page, "Escola", "Cadastros");
  await expect(justificativas.getByText("E2E Cadastro em revisão", { exact: true })).toBeVisible();
  await page.getByRole("banner").getByRole("button", { name: "Salvar", exact: true }).tap();
  const revisao = page.getByRole("alertdialog", { name: "Salvar configurações?", exact: true });
  await expect(revisao).toContainText("Justificativas");
  await revisao.getByRole("button", { name: "Continuar revisando", exact: true }).tap();
  expect(gravacoes).toHaveLength(0);
  await descartarConfiguracoes(page);
  await expect(justificativas.getByText("E2E Cadastro em revisão", { exact: true })).toHaveCount(0);
  expect(gravacoes).toHaveLength(0);
  expect(importacoes).toBe(0);
});

test("as tarefas das categorias cabem no celular e seus painéis ficam acessíveis", async ({
  page,
}) => {
  await abrir(page);
  const grupos = [
    { categoria: "Escola", acoes: ["Geral", "Frequência", "Calendário", "Cadastros"] },
    { categoria: "Horários", acoes: ["Aulas", "Almoço", "Provas"] },
    { categoria: "Acesso e avisos", acoes: ["Diretores", "Notificações", "FrequenciBI"] },
  ] as const;
  for (const { categoria, acoes } of grupos) {
    for (const acao of acoes) {
      const nav = await exporConfiguracoes(page);
      const botao = nav.getByRole("button", { name: `${categoria}: ${acao}`, exact: true });
      expect((await botao.boundingBox())?.height).toBeGreaterThanOrEqual(48);
      await botao.tap();
      await expect(menuMovel(page)).toBeHidden();
      // Como na referência, Escola · Geral abre com o título "Recursos da escola".
      const painel = page.getByRole("region", {
        name: acao === "Geral" ? "Recursos da escola" : categoria,
        exact: true,
      });
      await expect(painel).toBeVisible();
      await expect(painel.getByRole("tablist")).toHaveCount(0);
      for (const gatilho of await painel
        .locator('[data-secao] button[aria-expanded="false"]:not([aria-haspopup])')
        .all()) {
        if (await gatilho.isVisible()) await gatilho.tap();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
  }
});

test("Planilhas separa preferências em rascunho das operações de cada integração", async ({
  page,
}) => {
  await abrir(page);
  await selecionarCategoriaConfiguracoes(page, "Planilhas");
  const finalidades = [
    ["Planilha de frequência", ["Integração ativa", "Enviar ao salvar a chamada"]],
    [
      "Planilha de entradas e saídas",
      ["Integração de entradas e saídas ativa", "Enviar ao registrar saídas e entradas"],
    ],
    ["Planilha de chamada parcial", ["Integração de chamada parcial ativa"]],
  ] as const;
  for (const [titulo, rotulos] of finalidades) {
    const gatilho = page
      .getByRole("heading", { level: 3 })
      .filter({ has: page.getByText(titulo, { exact: true }) })
      .getByRole("button");
    await gatilho.tap();
    const preferencias = page.getByRole("group", { name: "Preferências no rascunho", exact: true });
    for (const rotulo of rotulos) {
      await expect(preferencias.getByRole("switch", { name: rotulo, exact: true })).toBeVisible();
    }
    await expect(
      page.getByRole("heading", { name: "Operações da planilha", exact: true }),
    ).toBeVisible();
    await expect(preferencias.getByRole("tablist")).toHaveCount(0);
    await gatilho.tap();
    await expect(preferencias).toBeHidden();
  }
});
