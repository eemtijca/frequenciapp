// Exercita legibilidade, navegação por teclado e contratos públicos das duas vistas de Alunos.
import { chromium, expect, type Browser, type Locator } from "@playwright/test";
import { afterAll, beforeAll, it } from "vitest";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { medirAreaToque } from "../../apoio/area-toque";
import { criarServidorFixture, type ServidorFixture } from "../../apoio/vite";
import { escolherAcaoAluno, gatilhoAcoesAluno } from "../../helpers/acoes-aluno";
import { nomeLongo, rotuloA, rotuloB, rotuloC } from "./alunos-dados";

let servidor: ServidorFixture;
let browser: Browser;

beforeAll(async () => {
  servidor = await criarServidorFixture("tests/componentes/gestao/alunos.html");
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
  await servidor?.fechar();
});

async function textoCabe(locator: Locator, limite = locator) {
  const caixa = await limite.boundingBox();
  if (!caixa) return false;
  return locator.evaluate((el, { x, y, width, height }) => {
    const faixa = document.createRange();
    faixa.selectNodeContents(el);
    const fragmentos = [...faixa.getClientRects()];
    return (
      fragmentos.length > 0 &&
      fragmentos.every(
        (r) =>
          r.left >= x - 1 &&
          r.right <= x + width + 1 &&
          r.top >= y - 1 &&
          r.bottom <= y + height + 1,
      )
    );
  }, caixa);
}

it.each(["light", "dark"])(
  "consulta mostra o nome completo e preserva agrupamento e busca em %s",
  async (tema) => {
    const page = await browser.newPage({ viewport: { width: 320, height: 844 } });
    try {
      await page.goto(`${servidor.url}?tema=${tema}`);
      await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", tema);
      await expect(
        page.getByRole("region", { name: "Lista de alunos", exact: true }),
      ).toBeVisible();
      // O nome da tela fica só na barra do topo.
      await expect(page.getByRole("heading", { name: "Alunos", exact: true })).toHaveCount(0);
      await expect(page.getByText("4 no total · 3 ativos")).toBeVisible();
      const nome = page.getByText(nomeLongo, { exact: true });
      await expect(nome).toBeVisible();
      expect(await textoCabe(nome), "os glifos do nome devem caber sem reticências").toBe(true);
      await expect(page.getByRole("listitem").nth(0)).toContainText(nomeLongo);
      await expect(page.getByText(`Origem ${rotuloB}`, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Turma de origem", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Turma de origem", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      const listas = page.getByRole("list");
      await expect(listas.nth(0).getByRole("listitem").nth(0)).toContainText("Álvaro Teste");
      await expect(listas.nth(0).getByRole("listitem").nth(1)).toContainText("Bia Teste");
      await expect(page.getByText(`Atual ${rotuloA}`, { exact: true })).toBeVisible();
      await expect(page.getByText("Desistente", { exact: true })).toBeVisible();
      await expect(page.getByText("desativado", { exact: true })).toBeVisible();
      const busca = page.getByRole("searchbox", { name: "Buscar aluno", exact: true });
      await busca.fill("alvaro");
      await expect(page.getByRole("listitem")).toHaveCount(1);
      await expect(page.getByRole("listitem")).toContainText("Álvaro Teste");
      await busca.fill("sem correspondencia");
      await expect(page.getByText("Nenhum aluno encontrado")).toBeVisible();
      await expect(page.getByRole("listitem")).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /Novo aluno|Editar|Excluir|Ações de/ }),
      ).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    } finally {
      await page.close();
    }
  },
);

it.each([
  { largura: 320, tema: "light" },
  { largura: 320, tema: "dark" },
  { largura: 390, tema: "light" },
  { largura: 390, tema: "dark" },
])(
  "Gestão conserva identidade e ação da linha durante a rolagem a $largura px em $tema",
  async ({ largura, tema }) => {
    const page = await browser.newPage({
      viewport: { width: largura, height: 844 },
      reducedMotion: "reduce",
    });
    try {
      await page.goto(`${servidor.url}?gestao&tema=${tema}`);
      await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", tema);
      const busca = page.getByRole("searchbox", { name: "Buscar aluno", exact: true });
      const acoes = gatilhoAcoesAluno(page, nomeLongo);
      const nome = page.getByText(nomeLongo, { exact: true });
      await expect(acoes).toBeVisible();
      const tabela = page.getByRole("table");
      const linha = tabela.getByRole("row").filter({ has: acoes });
      for (const celula of [
        tabela.getByRole("columnheader", { name: "Aluno", exact: true }),
        linha.getByRole("rowheader"),
        linha.getByRole("cell").filter({ has: acoes }),
      ]) {
        expect(
          await celula.evaluate((el) => {
            const { paddingLeft, paddingRight } = getComputedStyle(el);
            return [paddingLeft, paddingRight];
          }),
          "Aluno e Ações seguem a margem de 16 px do celular",
        ).toEqual([
          `${TOKENS_LAYOUT.tabela.paddingCelular}px`,
          `${TOKENS_LAYOUT.tabela.paddingCelular}px`,
        ]);
      }
      await busca.focus();
      await page.keyboard.press("Tab");
      if (!(await acoes.evaluate((el) => el === document.activeElement))) {
        await page.keyboard.press("Tab");
      }
      await expect(acoes).toBeFocused();
      await expect(acoes).toBeInViewport({ ratio: 1 });
      const conferencia = await nome.evaluate((el) => {
        const tabela = el.closest("table");
        const faixa = document.createRange();
        faixa.selectNodeContents(el);
        const janela = tabela?.parentElement?.getBoundingClientRect();
        const acao = document.activeElement?.getBoundingClientRect();
        return (
          !!janela &&
          !!acao &&
          [...faixa.getClientRects()].every(
            (r) => r.left >= janela.left && r.right <= Math.min(acao.left, janela.right),
          )
        );
      });
      expect(conferencia, "o nome completo deve ficar visível ao tabular até Ações").toBe(true);
      await expect(acoes).toHaveAttribute("aria-haspopup", "menu");
      await expect(acoes).toHaveAttribute("aria-expanded", "false");
      const id = await acoes.getAttribute("id");
      if (!id) throw new Error("Gatilho do menu sem id");
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu", { name: `Ações de ${nomeLongo}`, exact: true });
      await expect(menu).toBeVisible();
      await expect(page.locator(`[id="${id}"]`)).toHaveAttribute("aria-expanded", "true");
      const itens = menu.getByRole("menuitem");
      await expect(itens).toHaveCount(3);
      for (const [indice, nome] of ["Editar", "Desativar", "Excluir"].entries()) {
        await expect(itens.nth(indice)).toHaveAccessibleName(nome);
      }
      await expect(menu.getByRole("menuitem", { name: "Editar", exact: true })).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(menu.getByRole("menuitem", { name: "Desativar", exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(acoes).toBeFocused();
      await expect(acoes).toHaveAttribute("aria-expanded", "false");
      await page.keyboard.press("Enter");
      await expect(menu.getByRole("menuitem", { name: "Editar", exact: true })).toBeFocused();
      await page.keyboard.press("Enter");
      const dialogo = page.getByRole("dialog", { name: `Editar ${nomeLongo}`, exact: true });
      await expect(dialogo.getByRole("textbox", { name: "Nome", exact: true })).toHaveValue(
        nomeLongo,
      );
      await dialogo.getByRole("button", { name: "Cancelar", exact: true }).click();
      await expect(acoes).toBeFocused();

      const regiao = page.getByRole("region", { name: "Tabela de alunos", exact: true });
      let fonteMaior;
      if (largura === 320) {
        // Os três pontos eliminam a rolagem a 320 px com a fonte padrão. Aumentar
        // a fonte simula uma preferência do usuário e volta a exigir rolagem.
        expect(await regiao.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
        fonteMaior = await page.addStyleTag({ content: "html { font-size: 150%; }" });
      }
      await busca.focus();
      await page.keyboard.press("Tab");
      await expect(regiao).toBeFocused();
      expect(await regiao.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
      const inicial = await regiao.evaluate((el) => el.scrollLeft);
      const esquerdaAluno = (await nome.boundingBox())?.x;
      const ordem = regiao.getByRole("columnheader", { name: "Ordem", exact: true });
      const esquerdaOrdem = (await ordem.boundingBox())?.x ?? 0;
      for (let tecla = 0; tecla < 10; tecla++) await page.keyboard.press("ArrowRight");
      const limite = await regiao.evaluate((el) => el.scrollWidth - el.clientWidth);
      if (largura === 320) expect(limite).toBeGreaterThan(inicial);
      await expect.poll(() => regiao.evaluate((el) => el.scrollLeft)).toBe(limite);
      expect((await nome.boundingBox())?.x).toBe(esquerdaAluno);
      if (limite > inicial) expect((await ordem.boundingBox())?.x).toBeLessThan(esquerdaOrdem);
      const excluir = await escolherAcaoAluno(page, nomeLongo, "Excluir");
      const confirmar = page.getByRole("alertdialog", {
        name: `Excluir ${nomeLongo}?`,
        exact: true,
      });
      await expect(confirmar).toBeVisible();
      await confirmar.getByRole("button", { name: "Cancelar", exact: true }).click();
      await expect(excluir).toBeFocused();
      await fonteMaior?.evaluate((el) => {
        el.parentNode?.removeChild(el);
      });

      const fim = regiao.getByRole("row").filter({ hasText: "Álvaro Teste" });
      const ultimaAcao = fim.getByRole("button", { name: "Ações de Álvaro Teste", exact: true });
      await ultimaAcao.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
      await expect(ultimaAcao).toBeInViewport({ ratio: 1 });
      await expect(fim.getByRole("button")).toHaveCount(1);
      expect(await medirAreaToque(ultimaAcao)).toMatchObject({ width: 48, height: 48 });
      await escolherAcaoAluno(page, "Álvaro Teste", "Excluir");
      const confirmacaoFinal = page.getByRole("alertdialog", { name: "Excluir Álvaro Teste?" });
      await confirmacaoFinal.getByRole("button", { name: "Cancelar", exact: true }).click();
      await expect(ultimaAcao).toBeFocused();
      expect(
        await page.evaluate(() => ({ largura: document.documentElement.scrollWidth, x: scrollX })),
      ).toEqual({ largura, x: 0 });
    } finally {
      await page.close();
    }
  },
);

it.each([
  { tema: "light", acao: "Editar", papel: "dialog" },
  { tema: "dark", acao: "Editar", papel: "dialog" },
  { tema: "light", acao: "Excluir", papel: "alertdialog" },
  { tema: "dark", acao: "Excluir", papel: "alertdialog" },
] as const)(
  "título de $acao cabe com 100 caracteres sem espaços a 320 px em $tema",
  async ({ tema, acao, papel }) => {
    const page = await browser.newPage({
      viewport: { width: 320, height: 568 },
      reducedMotion: "reduce",
    });
    try {
      await page.goto(`${servidor.url}?gestao&tema=${tema}`);
      await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", tema);
      const gatilho = await escolherAcaoAluno(page, nomeLongo, acao);
      const nome = `${acao} ${nomeLongo}${acao === "Excluir" ? "?" : ""}`;
      const dialogo = page.getByRole(papel, { name: nome, exact: true });
      const titulo = dialogo.getByRole("heading", { name: nome, exact: true });
      await expect(titulo).toBeInViewport({ ratio: 1 });
      const glifosCabem = await titulo.evaluate((el) => {
        const caixa = el.getBoundingClientRect();
        const { paddingLeft, paddingRight } = getComputedStyle(el);
        const faixa = document.createRange();
        faixa.selectNodeContents(el);
        const fragmentos = [...faixa.getClientRects()];
        return (
          fragmentos.length > 0 &&
          fragmentos.every(
            (r) =>
              r.left >= caixa.left + parseFloat(paddingLeft) - 1 &&
              r.right <= caixa.right - parseFloat(paddingRight) + 1 &&
              r.top >= caixa.top &&
              r.bottom <= caixa.bottom,
          )
        );
      });
      expect(glifosCabem, "os glifos do título cabem na área útil do diálogo").toBe(true);
      expect(
        await dialogo.evaluate(
          (el) => el.scrollWidth === el.clientWidth && document.documentElement.scrollWidth === 320,
        ),
      ).toBe(true);

      const cancelar = dialogo.getByRole("button", { name: "Cancelar", exact: true });
      const confirmar = dialogo.getByRole("button", {
        name: acao === "Editar" ? "Salvar" : "Excluir",
        exact: true,
      });
      await expect(cancelar).toBeInViewport({ ratio: 1 });
      await expect(confirmar).toBeInViewport({ ratio: 1 });
      const caixaCancelar = await cancelar.boundingBox();
      const caixaConfirmar = await confirmar.boundingBox();
      expect(caixaCancelar).not.toBeNull();
      expect(caixaConfirmar).not.toBeNull();
      if (caixaCancelar && caixaConfirmar) {
        expect(caixaCancelar.x + caixaCancelar.width).toBeLessThanOrEqual(caixaConfirmar.x);
      }
      if (acao === "Editar") {
        const fechar = dialogo.getByRole("button", { name: "Fechar", exact: true });
        await expect(fechar).toBeInViewport({ ratio: 1 });
        await fechar.click({ trial: true });
      }
      await confirmar.click({ trial: true });
      await cancelar.click();
      await expect(gatilho).toBeFocused();
    } finally {
      await page.close();
    }
  },
);

it.each(["light", "dark"])(
  "editor móvel distingue turmas, preserva busca e cancela sem gravar em %s",
  async (tema) => {
    const page = await browser.newPage({
      viewport: { width: 320, height: 568 },
      reducedMotion: "reduce",
    });
    const pedidos: string[] = [];
    try {
      await page.route("**/api/**", async (rota) => {
        pedidos.push(rota.request().method());
        await rota.abort();
      });
      await page.goto(`${servidor.url}?gestao&tema=${tema}`);
      await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", tema);
      const editar = await escolherAcaoAluno(page, "Álvaro Teste", "Editar");
      const dialogo = page.getByRole("dialog", { name: "Editar Álvaro Teste", exact: true });
      const atual = dialogo.getByRole("combobox", { name: "Turma atual", exact: true });
      const origem = dialogo.getByRole("combobox", { name: "Turma de origem", exact: true });
      const ajudaAtual =
        "Escolha outra turma para mover o aluno. As chamadas anteriores e a turma de origem são preservadas.";
      const ajudaOrigem =
        "Para a Grade do mês. Por padrão é a própria turma; mude quando o aluno veio de outra.";
      await expect(atual).toHaveValue(rotuloB);
      await expect(origem).toHaveValue(rotuloA);
      await expect(atual).toHaveAccessibleDescription(ajudaAtual);
      await expect(origem).toHaveAccessibleDescription(ajudaOrigem);
      for (const [campo, valor] of [
        [atual, rotuloB],
        [origem, rotuloA],
      ] as const) {
        const inteiroNoCampo = await campo.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
        const leituraAdjacente = dialogo.getByText(valor, { exact: true });
        const inteiroAoLado =
          (await leituraAdjacente.count()) === 1 && (await textoCabe(leituraAdjacente));
        expect(
          inteiroNoCampo || inteiroAoLado,
          `o sufixo ${valor.slice(-1)} deve ficar legível no valor selecionado`,
        ).toBe(true);
      }

      await atual.click();
      await expect(atual).toHaveAccessibleDescription(ajudaAtual);
      await atual.fill("turmasintetica");
      const lista = page.getByRole("listbox");
      await expect(lista.getByRole("option")).toHaveCount(3);
      await expect(
        atual,
        "a busca anuncia a turma selecionada e preserva a ajuda",
      ).toHaveAccessibleDescription(`${ajudaAtual} Opção selecionada: ${rotuloB}`);
      await expect(origem).toHaveAccessibleDescription(ajudaOrigem);
      for (const rotulo of [rotuloA, rotuloB, rotuloC]) {
        const opcao = lista.getByRole("option", { name: rotulo, exact: true });
        await expect(opcao).toBeInViewport({ ratio: 1 });
        expect(await textoCabe(opcao)).toBe(true);
        expect(await textoCabe(opcao, lista)).toBe(true);
      }
      await page.keyboard.press("Escape");
      await expect(lista).toBeHidden();
      await expect(dialogo).toBeVisible();
      await expect(atual).toBeFocused();
      await expect(atual).toHaveValue(rotuloB);
      await expect(atual).toHaveAccessibleDescription(ajudaAtual);
      await atual.fill(rotuloC);
      await expect(lista.getByRole("option")).toHaveCount(1);
      await expect(lista.getByRole("option", { name: rotuloC, exact: true })).toBeVisible();
      await atual.press("ArrowDown");
      await expect(atual).toHaveAttribute("aria-activedescendant", /\S+/);
      await atual.press("Enter");
      await expect(atual).toHaveValue(rotuloC);
      await expect(origem).toHaveValue(rotuloA);
      await expect(atual).toBeFocused();
      await expect(atual).toHaveAccessibleDescription(ajudaAtual);

      await atual.fill("sem turma correspondente");
      await expect(page.getByText("Nenhuma opção encontrada.", { exact: true })).toBeVisible();
      await expect(atual).toHaveAccessibleDescription(
        `${ajudaAtual} Opção selecionada: ${rotuloC}`,
      );
      await page.keyboard.press("Tab");
      await expect(dialogo.getByRole("button", { name: "Marcar como desistente" })).toBeFocused();
      await expect(atual).toHaveValue(rotuloC);
      await expect(atual).toHaveAccessibleDescription(ajudaAtual);

      await origem.fill("mesmoprefixo");
      await expect(origem).toHaveAccessibleDescription(
        `${ajudaOrigem} Opção selecionada: ${rotuloA}`,
      );
      await page.keyboard.press("Tab");
      await expect(origem).not.toBeFocused();
      await expect(lista).toBeHidden();
      await expect(origem).toHaveValue(rotuloA);
      await expect(origem).toHaveAccessibleDescription(ajudaOrigem);
      await expect(atual).toHaveValue(rotuloC);
      await expect(dialogo.getByRole("button", { name: "Salvar", exact: true })).toBeInViewport({
        ratio: 1,
      });
      await dialogo.getByRole("button", { name: "Cancelar", exact: true }).click();
      await expect(editar).toBeFocused();
      await editar.press("Enter");
      await page.getByRole("menuitem", { name: "Editar", exact: true }).press("Enter");
      await expect(atual).toHaveValue(rotuloB);
      await expect(origem).toHaveValue(rotuloA);
      await page.keyboard.press("Escape");
      await expect(dialogo).toBeHidden();
      await expect(editar).toBeFocused();

      const novo = page.getByRole("button", { name: "Novo aluno", exact: true });
      await novo.click();
      const cadastro = page.getByRole("dialog", { name: "Novo aluno", exact: true });
      await expect(
        cadastro.getByRole("combobox", { name: "Turma atual", exact: true }),
      ).toHaveValue(rotuloA);
      await expect(
        cadastro.getByRole("combobox", { name: "Turma de origem", exact: true }),
      ).toHaveValue(rotuloA);
      await expect(cadastro.getByRole("button", { name: "Cadastrar", exact: true })).toBeInViewport(
        { ratio: 1 },
      );
      await cadastro.getByRole("button", { name: "Cancelar", exact: true }).click();
      await expect(novo).toBeFocused();
      expect(pedidos).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

it.each([
  { largura: 320, tema: "light" },
  { largura: 320, tema: "dark" },
  { largura: 390, tema: "light" },
  { largura: 390, tema: "dark" },
])(
  "Gestão alinha Novo aluno e as quatro ações do cadastro a $largura px em $tema",
  async ({ largura, tema }) => {
    const page = await browser.newPage({
      viewport: { width: largura, height: 844 },
      reducedMotion: "reduce",
    });
    try {
      await page.goto(`${servidor.url}?gestao&tema=${tema}`);
      await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", tema);
      const busca = page.getByRole("searchbox", { name: "Buscar aluno", exact: true });
      const campo = await busca.evaluate((el) => {
        const caixa = el.closest(".MuiInputBase-root")?.getBoundingClientRect();
        if (!caixa) throw new Error("Campo de busca sem contorno");
        return { esquerda: caixa.left, direita: caixa.right, topo: caixa.top };
      });
      const novo = page.getByRole("button", { name: "Novo aluno", exact: true });
      const grupo = page.getByRole("group", { name: "Ações do cadastro de alunos", exact: true });
      const botoes = grupo.getByRole("button");
      const rotulos = [
        "Importar relação",
        "Exportar relação",
        "Definir origem",
        "Restaurar origens",
      ];
      await expect(botoes).toHaveCount(rotulos.length);
      for (const [indice, rotulo] of rotulos.entries()) {
        await expect(botoes.nth(indice)).toHaveAccessibleName(rotulo);
      }
      const caixa = async (botao: Locator) => {
        const medida = await botao.boundingBox();
        if (!medida) throw new Error("Botão fora da tela");
        return { ...medida, direita: medida.x + medida.width, base: medida.y + medida.height };
      };
      const principal = await caixa(novo);
      const [importar, exportar, definir, restaurar] = await Promise.all([
        caixa(botoes.nth(0)),
        caixa(botoes.nth(1)),
        caixa(botoes.nth(2)),
        caixa(botoes.nth(3)),
      ]);
      expect
        .soft(principal.x, "Novo aluno começa na borda do campo")
        .toBeCloseTo(campo.esquerda, 0);
      expect
        .soft(principal.direita, "Novo aluno termina na borda do campo")
        .toBeCloseTo(campo.direita, 0);
      for (const esquerda of [importar, definir]) {
        expect.soft(esquerda.x, "coluna da esquerda alinhada").toBeCloseTo(campo.esquerda, 0);
      }
      for (const direita of [exportar, restaurar]) {
        expect.soft(direita.direita, "coluna da direita alinhada").toBeCloseTo(campo.direita, 0);
      }
      for (const botao of [exportar, definir, restaurar]) {
        expect.soft(botao.width, "larguras iguais").toBeCloseTo(importar.width, 0);
        expect.soft(botao.height, "alturas iguais").toBeCloseTo(importar.height, 0);
      }
      expect.soft(exportar.y).toBeCloseTo(importar.y, 0);
      expect.soft(restaurar.y).toBeCloseTo(definir.y, 0);
      const vao = exportar.x - importar.direita;
      expect.soft(vao, "vão entre colunas").toBeCloseTo(8, 0);
      expect.soft(definir.y - importar.base, "vão entre linhas").toBeCloseTo(vao, 0);
      expect.soft(importar.y - principal.base, "vão abaixo de Novo aluno").toBeCloseTo(vao, 0);
      expect(campo.topo).toBeGreaterThan(definir.base);
      const capturas = process.env.FIXTURE_CAPTURAS;
      if (capturas) {
        await page.screenshot({
          path: `${capturas}/alunos-cabecalho-${largura}-${tema}.png`,
          clip: { x: 0, y: 0, width: largura, height: Math.ceil(campo.topo) + 140 },
        });
      }
      for (const botao of [novo, ...(await botoes.all())]) {
        const toque = await medirAreaToque(botao);
        expect(toque.width).toBeGreaterThanOrEqual(TOKENS_LAYOUT.alvoToque);
        expect(toque.height).toBeGreaterThanOrEqual(TOKENS_LAYOUT.alvoToque);
        expect(await textoCabe(botao), "rótulo inteiro dentro do botão").toBe(true);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(largura);
    } finally {
      await page.close();
    }
  },
);

it.each([
  { largura: 320, tema: "light" },
  { largura: 390, tema: "dark" },
  { largura: 1280, tema: "light" },
  { largura: 1280, tema: "dark" },
])(
  "menu de três pontos preserva ações, perigo e bloqueios a $largura px em $tema",
  async ({ largura, tema }) => {
    const toque = largura < 640;
    const page = await browser.newPage({
      viewport: { width: largura, height: 844 },
      hasTouch: toque,
      reducedMotion: "reduce",
    });
    try {
      await page.goto(`${servidor.url}?gestao&tema=${tema}`);
      await expect(page.locator("html")).toHaveAttribute("data-mui-color-scheme", tema);
      const tabela = page.getByRole("table");
      await expect(
        tabela.getByRole("button", { name: /^(Editar|Desativar|Reativar|Excluir) / }),
      ).toHaveCount(0);
      await expect(tabela.getByRole("button", { name: /^Ações de / })).toHaveCount(4);
      for (const nome of [nomeLongo, "Bia Teste", "Rui Teste", "Álvaro Teste"]) {
        const gatilho = gatilhoAcoesAluno(page, nome);
        expect(await medirAreaToque(gatilho)).toMatchObject({ width: 48, height: 48 });
        expect(
          await gatilho.evaluate((el) => getComputedStyle(el).backgroundColor),
          "gatilho sem fundo em repouso",
        ).toBe("rgba(0, 0, 0, 0)");
      }

      const esperado = [
        { nome: "Bia Teste", itens: ["Editar", "Reativar", "Excluir"], bloqueado: [] as string[] },
        { nome: "Rui Teste", itens: ["Editar", "Desativar", "Excluir"], bloqueado: ["Desativar"] },
      ];
      for (const { nome, itens, bloqueado } of esperado) {
        const gatilho = gatilhoAcoesAluno(page, nome);
        if (toque) await gatilho.tap();
        else await gatilho.click();
        const menu = page.getByRole("menu", { name: `Ações de ${nome}`, exact: true });
        const opcoes = menu.getByRole("menuitem");
        await expect(opcoes).toHaveCount(itens.length);
        for (const [indice, item] of itens.entries()) {
          const alvo = opcoes.nth(indice);
          await expect(alvo).toHaveAccessibleName(item);
          if (bloqueado.includes(item)) await expect(alvo).toBeDisabled();
          else await expect(alvo).toBeEnabled();
          await expect(alvo).toBeInViewport({ ratio: 1 });
          // O Grow reduz a caixa visual durante a entrada, mesmo com 48 px de layout.
          await expect
            .poll(async () => (await alvo.boundingBox())?.height ?? 0)
            .toBeGreaterThanOrEqual(TOKENS_LAYOUT.alvoToque);
        }
        const excluir = menu.getByRole("menuitem", { name: "Excluir", exact: true });
        expect(
          await excluir.evaluate((el) => {
            const amostra = document.createElement("span");
            amostra.style.color = "var(--template-palette-falta-texto)";
            el.appendChild(amostra);
            const igual = getComputedStyle(el).color === getComputedStyle(amostra).color;
            amostra.remove();
            return igual;
          }),
          "Excluir usa a cor de perigo",
        ).toBe(true);
        const papel = await menu.evaluate((el) => {
          const caixa = el.closest(".MuiPaper-root")?.getBoundingClientRect();
          return caixa ? { esquerda: caixa.left, direita: caixa.right } : null;
        });
        expect(papel?.esquerda).toBeGreaterThanOrEqual(0);
        expect(papel?.direita).toBeLessThanOrEqual(largura);
        const capturas = process.env.FIXTURE_CAPTURAS;
        if (capturas && nome === "Bia Teste") {
          await page.mouse.move(0, 0);
          await page.screenshot({ path: `${capturas}/alunos-menu-${largura}-${tema}.png` });
        }
        if (nome === "Bia Teste") {
          if (toque) await page.touchscreen.tap(1, 1);
          else await page.mouse.click(1, 1);
        } else {
          await page.keyboard.press("Escape");
        }
        await expect(menu).toBeHidden();
        await expect(gatilho).toBeFocused();
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
      }

      await escolherAcaoAluno(page, "Bia Teste", "Reativar", { toque });
      const reativar = page.getByRole("alertdialog", { name: "Reativar Bia Teste?", exact: true });
      await expect(reativar).toBeVisible();
      await reativar.getByRole("button", { name: "Cancelar", exact: true }).click();
      await expect(gatilhoAcoesAluno(page, "Bia Teste")).toBeFocused();
      await escolherAcaoAluno(page, "Álvaro Teste", "Desativar");
      const desativar = page.getByRole("alertdialog", {
        name: "Desativar Álvaro Teste?",
        exact: true,
      });
      await expect(desativar).toBeVisible();
      await desativar.getByRole("button", { name: "Cancelar", exact: true }).click();
      await expect(gatilhoAcoesAluno(page, "Álvaro Teste")).toBeFocused();

      await page.getByRole("button", { name: "Definir origem", exact: true }).click();
      await expect(tabela.getByRole("button", { name: /^Ações de / })).toHaveCount(0);
      await expect(page.getByRole("columnheader", { name: "Ações", exact: true })).toHaveCount(0);
    } finally {
      await page.close();
    }
  },
);
