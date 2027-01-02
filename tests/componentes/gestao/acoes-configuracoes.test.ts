// Componentes reais, CSS real e API inteiramente simulada em navegador isolado.
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  chromium,
  webkit,
  expect as verificarTela,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  abrirFolhaMais,
  acaoSalvarConfiguracoes,
  barraRascunhoConfiguracoes,
  conferirCategoriaConfiguracoes,
  exporConfiguracoes,
  exporNavegacao,
  menuMovel,
  selecionarCategoriaConfiguracoes,
  voltarAoMenuPrincipal,
} from "../../helpers/categorias-configuracoes";
import { selecionarRelatorio } from "../../ponta-a-ponta/helpers/pagina";
import { TOKENS_LAYOUT } from "../../../src/theme/layout";
import { medirAreaToque } from "../../apoio/area-toque";

const requireVitest = createRequire(import.meta.url);
const caminho = requireVitest.resolve("vite", {
  paths: [path.dirname(requireVitest.resolve("vitest/package.json"))],
});
const { createServer } = await import(pathToFileURL(caminho).href);
let servidor: Awaited<ReturnType<typeof createServer>>;
let browser: Browser;
const novaPagina = (largura: number, altura = 844) =>
  browser.newPage({ viewport: { width: largura, height: altura }, serviceWorkers: "block" });
/** O diálogo modal nativo torna o resto da página inerte; o papel do Playwright não reflete isso. */
const foraDoModal = (alvo: Locator) =>
  alvo.evaluate((no) => {
    const modal = document.querySelector("dialog:modal");
    return modal !== null && !modal.contains(no);
  });
let url: string;
const completo = {
  configuracoes: {
    frequenciaPorAula: false,
    saidaAntecipada: true,
    provasNaNavegacao: false,
    origemNaChamada: false,
    origemNaChamadaSerieIds: [],
    origemNaChamadaTurmaIds: [],
    feriados: [],
    periodosLetivos: [],
    infrequenciaAtencaoPercentual: 10,
    infrequenciaCriticaPercentual: 20,
    barraInferior: {
      ADMIN: ["painel", "chamada", "chamada-parcial"],
      COORDENACAO: ["painel", "chamada", "chamada-parcial"],
      SECRETARIA: ["painel", "relatorios"],
    },
  },
  notificacoes: {},
  acesso: { categoriasDiretor: [], validadePalavraDias: 30 },
  beneficios: [],
  feriados: [],
  chavesBi: [],
  revisoes: {},
  planilhas: {
    frequencia: { ativa: false, envioAutomatico: false },
    saidas: { ativa: false, envioAutomatico: false },
    parcial: { ativa: false, envioAutomatico: false },
  },
  justificativas: [
    { codigo: "At", rotulo: "Atestado", ativo: true },
    { codigo: "Jx", rotulo: "Justificativa inativa", ativo: false },
  ],
  liberadores: [
    { codigo: "lx", rotulo: "Responsável teste", ativo: true },
    { codigo: "ly", rotulo: "Responsável inativo", ativo: false },
  ],
  ordemAlmoco: [
    {
      diaSemana: 1,
      itens: [
        { turmaId: "turma-0", posicao: 1, inicio: "11:30" },
        { turmaId: "turma-1", posicao: 2, inicio: null },
      ],
    },
  ],
};
beforeAll(async () => {
  servidor = await createServer({
    configFile: false,
    cacheDir: path.join(tmpdir(), "vite-acoes-configuracoes"),
    define: { "process.env": "{}" },
    esbuild: { jsx: "automatic" },
    resolve: {
      alias: [
        {
          find: "@/components/chamada/vista-frequencia",
          replacement: path.resolve("tests/componentes/gestao/vista-chamada-lenta.tsx"),
        },
        {
          find: "@/components/grade/vista-grade",
          replacement: path.resolve("tests/componentes/gestao/vista-grade-lenta.tsx"),
        },
        {
          find: "@/components/painel/vista-painel",
          replacement: path.resolve("tests/componentes/gestao/vista-painel-observada.tsx"),
        },
        { find: "@", replacement: path.resolve("src") },
        {
          find: "next/navigation",
          replacement: path.resolve("tests/componentes/entrada/navegacao-falsa.ts"),
        },
      ],
    },
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**/*"] } },
  });
  await servidor.listen();
  const endereco = servidor.httpServer?.address();
  if (!endereco || typeof endereco === "string") throw new Error("Servidor indisponível");
  url = `http://127.0.0.1:${endereco.port}/tests/componentes/gestao/acoes-configuracoes.html`;
  browser = await (process.env.NAVEGADOR_COMPONENTES === "webkit" ? webkit : chromium).launch({
    headless: true,
  });
});
afterAll(async () => {
  await browser?.close();
  await servidor?.close();
});
async function abrir(
  page: Page,
  tema: "light" | "dark",
  simularGravacao = false,
  chamadasAlteradas?: number,
  secaoInicial: string | null = "Cadastros",
  chamadaLenta = false,
) {
  const gravacoes: string[] = [];
  const prova = {
    id: "prova-teste",
    turmaId: "turma-0",
    dia: "2026-03-10",
    inicio: "07:00",
    fim: "09:00",
    disciplina: "Matemática",
  };
  let provas: (typeof prova)[] = [];
  await page.route("**/api/**", (route) => {
    const { pathname } = new URL(route.request().url());
    const metodo = route.request().method();
    if (metodo !== "GET") gravacoes.push(`${metodo} ${pathname}`);
    if (pathname === "/api/configuracoes/completo" && metodo === "GET") {
      return route.fulfill({ json: completo });
    }
    if (pathname === "/api/planilha" && metodo === "GET" && chamadasAlteradas !== undefined) {
      return route.fulfill({
        json: {
          integracao: {
            ativa: false,
            envioAutomatico: false,
            googleConectado: false,
            googlePlanilha: null,
            esquema: null,
            esquemaEm: null,
            modo: "conservador",
            modoCompletoAte: null,
            fuso: "America/Fortaleza",
            alteradasDepois: chamadasAlteradas,
            ultimoErro: null,
            sincronizacoes: [],
          },
        },
      });
    }
    if (simularGravacao && pathname === "/api/provas-bimestrais") {
      if (metodo === "POST") {
        expect(route.request().postDataJSON()).toEqual({
          turmaIds: [prova.turmaId],
          dia: prova.dia,
          inicio: prova.inicio,
          fim: prova.fim,
          disciplina: prova.disciplina,
        });
        provas = [prova];
      }
      return route.fulfill({ json: { provas } });
    }
    if (simularGravacao && pathname === "/api/configuracoes/lote" && metodo === "POST") {
      const { desejado } = route.request().postDataJSON();
      expect(Object.keys(desejado)).toEqual(["justificativas"]);
      expect(desejado.justificativas).toContainEqual({
        codigo: "Ui",
        rotulo: "Justificativa de teste",
        ativo: true,
      });
      return route.fulfill({
        json: {
          completo: { ...completo, justificativas: desejado.justificativas },
          segredosBi: [],
        },
      });
    }
    return route.fulfill({ status: 503, json: { error: "Indisponível no teste" } });
  });
  await page.goto(chamadaLenta ? `${url}?chamada-lenta` : url);
  await page.evaluate(
    (t) =>
      document.documentElement.setAttribute(
        "data-mui-color-scheme",
        t === "dark" ? "dark" : "light",
      ),
    tema,
  );
  if (secaoInicial) await selecionarCategoriaConfiguracoes(page, "Escola", secaoInicial);
  return gravacoes;
}

const secoesRelatorios = [
  "Resumo",
  "Histórico",
  "Grade",
  "Por aluno",
  "Saídas e Entradas",
] as const;

const gatilhoGaveta = (page: Page) =>
  page.getByRole("button", { name: /^Mais(?:, alterações não salvas)?$/ });
const opcaoGaveta = (nav: Locator, nome: string) =>
  nav.getByRole("button", { name: nome, exact: true });
const fecharFolha = (folha: Locator) => opcaoGaveta(folha, "Fechar menu");
/** O título da área é um só elemento: anota que nome ele mostrava a cada foco recebido. */
const anotarFocoDoTitulo = (titulo: Locator) =>
  titulo.evaluate((no) => {
    no.addEventListener("focus", () =>
      no.setAttribute("data-focos", `${no.getAttribute("data-focos") ?? ""}[${no.textContent}]`),
    );
  });
async function abrirRelatoriosDeTeste(page: Page, consulta = "relatorios") {
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto(`${url}?visao=${consulta}`);
}

it.each(["Escape", "Fechar menu", "véu"])(
  "folha de Relatórios: dispensar por %s mantém o Painel, o endereço e o foco",
  async (dispensa) => {
    const page = await novaPagina(390);
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await abrirRelatoriosDeTeste(page, "painel");
      await verificarTela(page.getByRole("group", { name: "Painel", exact: true })).toBeVisible();
      await verificarTela(page).not.toHaveURL(/visao=/);
      const antes = page.url();

      const nav = await abrirFolhaMais(page);
      await verificarTela(fecharFolha(nav)).toBeFocused();
      if (dispensa === "Escape") await page.keyboard.press("Escape");
      else if (dispensa === "Fechar menu") await opcaoGaveta(menuMovel(page), dispensa).click();
      else await page.mouse.click(195, 24); // Acima da folha, no véu do modal.

      await verificarTela(menuMovel(page)).not.toBeAttached();
      await verificarTela(gatilhoGaveta(page)).toBeFocused();
      await verificarTela(page.getByRole("group", { name: "Painel", exact: true })).toBeVisible();
      await verificarTela(page).toHaveURL(antes);
      const barra = await exporNavegacao(page);
      await verificarTela(
        barra.getByRole("button", { name: "Painel", exact: true }),
      ).toHaveAttribute("aria-current", "page");
    } finally {
      await page.close();
    }
  },
);

it("folha de Relatórios: reescolher mantém a rolagem e o filtro sem atualizar", async () => {
  const page = await novaPagina(390, 260);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const pedidos: string[] = [];
    page.on("request", (pedido) => {
      if (new URL(pedido.url()).pathname.startsWith("/api/")) pedidos.push(pedido.url());
    });
    await abrirRelatoriosDeTeste(page, "relatorios&alunos-chamada");
    const nav = await abrirFolhaMais(page);
    const opcao = nav.getByRole("button", { name: "Por aluno", exact: true });
    await opcao.press("Enter");
    await verificarTela(menuMovel(page)).not.toBeAttached();
    const painel = page.getByRole("group", { name: "Relatórios", exact: true });
    const busca = painel.getByRole("searchbox", { name: "Buscar aluno", exact: true });
    await busca.fill("Pessoa sintética");
    const rolagem = () => painel.evaluate((el) => el.scrollTop);
    await painel.evaluate((el) => el.scrollTo({ top: 80 }));
    await verificarTela.poll(rolagem).toBeGreaterThan(20);
    const antes = await rolagem();

    await abrirFolhaMais(page);
    await verificarTela(opcao).toHaveAttribute("aria-current", "page");
    await verificarTela(fecharFolha(menuMovel(page))).toBeFocused();
    const total = pedidos.length;
    await opcao.press("Enter");
    await verificarTela(menuMovel(page)).not.toBeAttached();
    await verificarTela(gatilhoGaveta(page)).toBeFocused();
    expect(await rolagem()).toBe(antes);
    await verificarTela(busca).toHaveValue("Pessoa sintética");
    expect(pedidos).toHaveLength(total);
  } finally {
    await page.close();
  }
});

it("folha de Relatórios: fecha com a Grade suspensa e foca só o título novo", async () => {
  const page = await novaPagina(390);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await abrirRelatoriosDeTeste(page, "relatorios&grade-lenta");
    const origem = page.getByRole("heading", {
      name: "Resumo",
      level: 1,
      exact: true,
      includeHidden: true,
    });
    const destino = page.getByRole("heading", { name: "Grade", level: 1, exact: true });
    await verificarTela(origem).toBeVisible();
    await anotarFocoDoTitulo(origem);
    const nav = await abrirFolhaMais(page);
    await opcaoGaveta(nav, "Grade").press("Enter");
    await verificarTela(menuMovel(page)).not.toBeAttached({ timeout: 2000 });
    // O painel anterior continua montado atrás do esqueleto, mas não pode receber foco.
    await verificarTela(origem).toBeVisible();
    await verificarTela(origem).not.toBeFocused();
    await verificarTela(destino).toBeHidden();
    await page.evaluate(() => window.dispatchEvent(new Event("liberar-grade-teste")));
    await verificarTela(destino).toBeFocused();
    await verificarTela(origem).toBeHidden();
    await verificarTela(destino).toHaveAttribute("data-focos", "[Grade]");
  } finally {
    await page.close();
  }
});

it("ao ampliar com a folha reaberta durante a espera, foca só o destino pronto", async () => {
  const page = await novaPagina(390);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await abrirRelatoriosDeTeste(page, "relatorios&grade-lenta");
    const origem = page.getByRole("heading", {
      name: "Resumo",
      level: 1,
      exact: true,
      includeHidden: true,
    });
    await anotarFocoDoTitulo(origem);
    const nav = await abrirFolhaMais(page);
    await opcaoGaveta(nav, "Grade").press("Enter");
    await verificarTela(menuMovel(page)).not.toBeAttached();
    await gatilhoGaveta(page).press("Enter");
    await verificarTela(menuMovel(page)).toBeVisible();
    await page.setViewportSize({ width: 1024, height: 844 });
    await verificarTela(menuMovel(page)).not.toBeAttached();
    const rail = await exporNavegacao(page);
    await verificarTela(rail).toBeVisible();
    const espera = page.getByRole("status").filter({ hasText: "Carregando a tela..." });
    await verificarTela(espera).toBeVisible();
    await verificarTela(origem).not.toBeFocused();

    await page.evaluate(() => window.dispatchEvent(new Event("liberar-grade-teste")));
    await verificarTela(espera).not.toBeAttached();
    const destino = page.getByRole("heading", { name: "Grade", level: 1, exact: true });
    await verificarTela(destino).toBeFocused({ timeout: 1500 });
    await verificarTela(destino).toHaveAttribute("data-focos", "[Grade]");
  } finally {
    await page.close();
  }
});

it("folha de Relatórios: atravessar 1023/1024 com o modal aberto não escolhe o Resumo", async () => {
  const page = await novaPagina(1023);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await abrirRelatoriosDeTeste(page, "painel");
    const nav = await abrirFolhaMais(page);
    await verificarTela(fecharFolha(nav)).toBeFocused();
    await page.setViewportSize({ width: 1024, height: 844 });
    await verificarTela(menuMovel(page)).not.toBeAttached();
    const rail = await exporNavegacao(page);
    await verificarTela(opcaoGaveta(rail, "Painel")).toHaveAttribute("aria-current", "page");
    await verificarTela(
      page.getByRole("heading", { name: /^(?:Painel|Resumo da escola)$/, level: 1 }),
    ).toBeFocused();
    await opcaoGaveta(rail, "Relatórios").press("Enter");
    await verificarTela(
      page.getByRole("heading", { name: /^(?:Painel|Resumo da escola)$/, level: 1 }),
    ).toBeVisible();
    await opcaoGaveta(rail, "Resumo").press("Enter");
    await verificarTela(
      page.getByRole("heading", { name: "Resumo", level: 1, exact: true }),
    ).toBeVisible();
  } finally {
    await page.close();
  }
});

it("o atalho do Histórico espera a Chamada da data e da turma escolhidas", async () => {
  const page = await novaPagina(1024);
  const diasConsultados: string[] = [];
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/**", (rota) => {
      const pedido = new URL(rota.request().url());
      const dia = pedido.searchParams.get("dia");
      if (pedido.pathname === "/api/frequencias" && dia) {
        diasConsultados.push(dia);
        return rota.fulfill({ json: { frequencias: [] } });
      }
      return rota.fulfill({ status: 503, json: { error: "Leitura de teste indisponível." } });
    });
    await page.goto(`${url}?visao=historico&historico-com-frequencia&chamada-lenta`);
    const registro = page.getByRole("button", { name: /1º ano B.*Todos presentes/ });
    await registro.press("Enter");

    const espera = page.getByRole("status").filter({ hasText: "Carregando a tela..." });
    const chamada = page.getByRole("group", { name: "Chamada", exact: true });
    await verificarTela(espera).toBeVisible({ timeout: 1500 });
    await verificarTela(chamada).toHaveCount(0);
    await verificarTela(
      page.getByRole("navigation", { name: "Seções do aplicativo" }),
    ).toBeVisible();
    expect(diasConsultados).toEqual([]);

    await page.evaluate(() => window.dispatchEvent(new Event("liberar-chamada-teste")));
    await verificarTela(espera).not.toBeAttached();
    await verificarTela(chamada.getByRole("heading", { name: "Chamada", level: 1 })).toBeFocused();
    await verificarTela(
      chamada.getByRole("button", { name: /^Data da chamada: .*09\/03\/2026/ }),
    ).toBeVisible();
    await verificarTela(chamada.getByText("1º ano B", { exact: true }).first()).toBeVisible();
    expect(diasConsultados).toEqual(["2026-03-09"]);
  } finally {
    await page.close();
  }
});

it("folha de Relatórios: helper espera a saída móvel sem apertar Fechar menu", async () => {
  const page = await novaPagina(390);
  try {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await abrirRelatoriosDeTeste(page);
    const nav = await abrirFolhaMais(page);
    await verificarTela(fecharFolha(nav)).toBeFocused();
    page.setDefaultTimeout(3000);
    const dispensas: string[] = [];
    await page.exposeFunction("registrarDispensa", () => dispensas.push("Fechar menu"));
    await opcaoGaveta(menuMovel(page), "Fechar menu").evaluate((botao) => {
      const janela = window as Window & { registrarDispensa?: () => Promise<number> };
      botao.addEventListener("click", () => void janela.registrarDispensa?.());
    });
    await selecionarRelatorio(page, "Por aluno");
    await verificarTela(menuMovel(page)).not.toBeAttached();
    await verificarTela(
      page.getByRole("heading", { name: "Por aluno", level: 1, exact: true }),
    ).toBeFocused();
    expect(dispensas).toEqual([]);

    await abrirFolhaMais(page);
    const anterior = menuMovel(page).getByRole("button", { name: "Por aluno", exact: true });
    await verificarTela(anterior).toHaveAttribute("aria-current", "page");
    await anterior.focus();
    await verificarTela(anterior).toBeFocused();
    await page.keyboard.press("Tab");
    await verificarTela(
      menuMovel(page).getByRole("button", {
        name: "Relatório de saídas e entradas",
        exact: true,
      }),
    ).toBeFocused();
  } finally {
    await page.close();
  }
});

it("revisão focal: a opção focada fica no recorte da folha ao abrir", async () => {
  const page = await novaPagina(390, 300);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await abrirRelatoriosDeTeste(page, "painel");
    const nav = await abrirFolhaMais(page);
    const series = nav.getByRole("button", { name: "Séries", exact: true });
    await series.scrollIntoViewIfNeeded();
    await series.focus();
    await verificarTela(series).toBeFocused();
    await verificarTela(series).toBeInViewport({ ratio: 1, timeout: 1500 });
    await page.keyboard.press("Escape");
    await verificarTela(menuMovel(page)).not.toBeAttached();
    await verificarTela(gatilhoGaveta(page)).toBeFocused();
  } finally {
    await page.close();
  }
});

it("revisão focal: ampliar com a folha aberta mantém o destino de Configurações", async () => {
  const page = await novaPagina(1023);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await abrir(page, "light", false, undefined, null);
    const nav = await abrirFolhaMais(page);
    await nav.getByRole("button", { name: "Escola: Geral", exact: true }).press("Enter");
    await verificarTela(menuMovel(page)).not.toBeAttached();
    await page.setViewportSize({ width: 1024, height: 844 });
    const rail = await exporNavegacao(page);
    await verificarTela(
      page.getByRole("heading", { name: "Configurações", level: 1 }),
    ).toBeVisible();
    await verificarTela(
      rail.getByRole("button", { name: "Voltar para Gestão", exact: true }),
    ).toBeVisible();
  } finally {
    await page.close();
  }
});

it("revisão focal: Configurações é o destino atual ao reabrir a folha", async () => {
  const page = await novaPagina(390);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await abrir(page, "light");
    await selecionarCategoriaConfiguracoes(page, "Escola", "Geral");
    const nav = await abrirFolhaMais(page);
    await verificarTela(
      nav.getByRole("button", { name: "Escola: Geral", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await verificarTela(fecharFolha(nav)).toBeFocused();
    await page.keyboard.press("Escape");
    await verificarTela(menuMovel(page)).not.toBeAttached();
    await verificarTela(
      page.getByRole("heading", { name: "Configurações", level: 1 }),
    ).toBeVisible();
    await verificarTela(gatilhoGaveta(page)).toBeFocused();
  } finally {
    await page.close();
  }
});

it.each([
  { largura: 320, papel: "coordenacao" },
  { largura: 390, papel: "admin" },
  { largura: 1023, papel: "coordenacao" },
  { largura: 1024, papel: "admin" },
  { largura: 1440, papel: "coordenacao" },
])("Relatórios: cinco destinos a $largura px ($papel)", async ({ largura, papel }) => {
  const page = await novaPagina(largura);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/**", (route) =>
      route.fulfill({ status: 503, json: { error: "Indisponível no teste" } }),
    );
    await page.goto(`${url}?visao=painel&${papel}`);
    const movel = largura < 1024;
    const menu = menuMovel(page);
    const relatorios = page.getByRole("group", { name: "Relatórios", exact: true });

    if (movel) {
      const barra = await exporNavegacao(page);
      await verificarTela(barra.getByRole("button", { name: "Gestão", exact: true })).toHaveCount(
        0,
      );
      const folha = await abrirFolhaMais(page);
      const analise = folha.getByRole("region", { name: "Análise", exact: true });
      const rotulos = await analise
        .locator("button, a")
        .evaluateAll((elementos) =>
          elementos.map((el) => el.getAttribute("aria-label") ?? el.textContent ?? ""),
        );
      expect(rotulos).toEqual([
        "Resumo",
        "Histórico",
        "Grade",
        "Por aluno",
        "Relatório de saídas e entradas",
        "FrequenciBI, nova aba",
      ]);
      await verificarTela(folha.locator('[aria-current="page"]')).toHaveCount(0);
      await page.keyboard.press("Escape");
      await verificarTela(menu).not.toBeAttached();

      const acessivel = (rotulo: string) =>
        rotulo === "Saídas e Entradas" ? "Relatório de saídas e entradas" : rotulo;
      for (const rotulo of secoesRelatorios) {
        const folhaDestino = await abrirFolhaMais(page);
        await folhaDestino
          .getByRole("button", { name: acessivel(rotulo), exact: true })
          .press("Space");
        await verificarTela(menu).not.toBeAttached();
        const cabecalho = relatorios.getByRole("heading", { name: rotulo, level: 1, exact: true });
        await verificarTela(cabecalho).toBeVisible();
        await verificarTela(cabecalho).toBeFocused();
        await verificarTela(
          relatorios.locator('[role="tablist"], [role="tab"], [role="tabpanel"]'),
        ).toHaveCount(0);
        const folhaAtual = await abrirFolhaMais(page);
        await verificarTela(
          folhaAtual.getByRole("button", { name: acessivel(rotulo), exact: true }),
        ).toHaveAttribute("aria-current", "page");
        await page.keyboard.press("Escape");
        await verificarTela(menu).not.toBeAttached();
      }
      await verificarTela(gatilhoGaveta(page)).toBeFocused();
      await verificarTela(
        relatorios.getByRole("heading", { name: "Saídas e Entradas", exact: true }),
      ).toBeVisible();
      return;
    }

    const nav = await exporNavegacao(page);
    const opcao = (name: string) => nav.getByRole("button", { name, exact: true });
    await verificarTela(opcao("Gestão")).toHaveCount(papel === "admin" ? 1 : 0);
    await opcao("Relatórios").press("Enter");
    await verificarTela(opcao("Voltar ao menu principal")).toBeFocused({ timeout: 3000 });
    await verificarTela(menu)[movel ? "toBeVisible" : "toBeHidden"]();
    const textos = (await nav.getByRole("button").allInnerTexts()).map((texto) =>
      texto
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^[a-z_]+\s+/, ""),
    );
    expect(textos).toEqual(["Voltar ao menu principal", ...secoesRelatorios]);
    await verificarTela(nav.locator('[aria-current="page"]')).toHaveCount(0);

    for (const rotulo of secoesRelatorios) {
      await exporNavegacao(page);
      await opcao(rotulo).press("Space");
      await verificarTela(menu).not.toBeAttached();
      const cabecalho = relatorios.getByRole("heading", { name: rotulo, level: 1, exact: true });
      await verificarTela(cabecalho).toBeVisible();
      if (movel) await verificarTela(cabecalho).toBeFocused();
      await verificarTela(
        relatorios.locator('[role="tablist"], [role="tab"], [role="tabpanel"]'),
      ).toHaveCount(0);
      await exporNavegacao(page);
      await verificarTela(nav.locator('[aria-current="page"]')).toContainText(rotulo);
    }

    await opcao("Voltar ao menu principal").press("Enter");
    await verificarTela(opcao("Relatórios")).toBeFocused();
    await verificarTela(opcao("Relatórios")).toHaveAttribute("aria-current", "page");
    await verificarTela(
      relatorios.getByRole("heading", { name: "Saídas e Entradas", exact: true }),
    ).toBeVisible();
  } finally {
    await page.close();
  }
});

it.each([
  { alias: "grade", titulo: "Grade", largura: 390 },
  { alias: "historico", titulo: "Histórico", largura: 1024 },
])(
  "Relatórios: link antigo $alias abre o destino e o nível correspondente",
  async ({ alias, titulo, largura }) => {
    const page = await novaPagina(largura);
    try {
      await page.route("**/api/**", (route) => route.fulfill({ status: 503, json: {} }));
      await page.goto(`${url}?visao=${alias}&coordenacao`);
      const cabecalho = page.getByRole("heading", { name: titulo, exact: true });
      await verificarTela(cabecalho).toBeVisible();
      await verificarTela(menuMovel(page)).not.toBeAttached();
      if (largura < 1024) {
        const folha = await abrirFolhaMais(page);
        await verificarTela(
          folha.getByRole("button", { name: titulo, exact: true }),
        ).toHaveAttribute("aria-current", "page");
      } else {
        const nav = await exporNavegacao(page);
        await verificarTela(nav.locator('[aria-current="page"]')).toContainText(titulo);
        await verificarTela(
          nav.getByRole("button", { name: "Voltar ao menu principal" }),
        ).toBeVisible();
      }
      const atual = new URL(page.url());
      expect(atual.searchParams.get("visao")).toBe("relatorios");
    } finally {
      await page.close();
    }
  },
);

it("Relatórios: preserva busca, destino e atualização ao voltar e ao sair da visão", async () => {
  const page = await novaPagina(1440);
  try {
    // O Chromium sem rede externa sinaliza offline mesmo servindo a fixture local.
    await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => true }));
    await page.route("**/api/**", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/frequencias" && url.searchParams.has("mes"))
        return route.fulfill({ json: { frequencias: [] } });
      if (url.pathname === "/api/frequencias/resumo")
        return route.fulfill({ json: { resumo: null } });
      return route.fulfill({ status: 503, json: {} });
    });
    await page.goto(`${url}?visao=relatorios&alunos-chamada`);
    const nav = await exporNavegacao(page);
    const escolher = (name: string) => nav.getByRole("button", { name, exact: true }).click();
    await escolher("Por aluno");
    const busca = page.getByRole("searchbox", { name: "Buscar aluno", exact: true });
    await busca.fill("Pessoa sintética");
    await escolher("Histórico");
    await verificarTela(busca).toBeHidden();
    await escolher("Por aluno");
    await verificarTela(busca).toHaveValue("Pessoa sintética");
    await escolher("Voltar ao menu principal");
    await verificarTela(busca).toHaveValue("Pessoa sintética");
    await escolher("Painel");
    await verificarTela(busca).toBeHidden();
    await verificarTela(opcaoGaveta(nav, "Painel")).toHaveAttribute("aria-current", "page");
    await escolher("Relatórios");
    await verificarTela(nav.locator('[aria-current="page"]')).toHaveCount(0);
    await verificarTela(busca).toBeHidden();
    await escolher("Por aluno");
    await verificarTela(nav.locator('[aria-current="page"]')).toContainText("Por aluno");
    await verificarTela(busca).toHaveValue("Pessoa sintética");
    const resposta = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/frequencias" &&
        new URL(r.url()).searchParams.get("mes") === "2026-03",
    );
    await page.getByRole("button", { name: "Atualizar tela", exact: true }).click();
    expect((await resposta).status()).toBe(200);
    await verificarTela(busca).toHaveValue("Pessoa sintética");
  } finally {
    await page.close();
  }
});

it("Relatórios: cancelar a troca mantém o rascunho e confirmar não grava", async () => {
  const page = await novaPagina(390);
  try {
    const gravacoes = await abrir(page, "light");
    const justificativas = page.getByRole("region", { name: "Justificativas", exact: true });
    await justificativas.getByRole("button", { name: "Adicionar justificativa" }).click();
    await justificativas.getByLabel("Código", { exact: true }).fill("Ui");
    await justificativas.getByLabel("Rótulo", { exact: true }).fill("Rascunho sintético");
    await justificativas.getByRole("button", { name: "Adicionar ao rascunho" }).click();
    const aviso = page.getByRole("alertdialog", { name: "Há configurações não salvas" });
    const porAluno = page.getByRole("heading", { name: "Por aluno", exact: true });
    for (const decisao of ["Continuar aqui", "Mudar de tela"]) {
      const folha = await abrirFolhaMais(page);
      await folha.getByRole("button", { name: "Por aluno", exact: true }).click();
      await verificarTela(aviso).toBeVisible();
      await aviso.getByRole("button", { name: decisao, exact: true }).click();
      await verificarTela(aviso).not.toBeAttached();
      if (decisao === "Continuar aqui") {
        await verificarTela(porAluno).toBeHidden();
        await verificarTela(
          page.getByRole("heading", { name: "Configurações", level: 1 }),
        ).toBeVisible();
        await selecionarCategoriaConfiguracoes(page, "Escola", "Cadastros");
        await verificarTela(justificativas.getByText("Rascunho sintético")).toBeVisible();
      }
    }
    await verificarTela(porAluno).toBeFocused();
    await selecionarCategoriaConfiguracoes(page, "Escola", "Cadastros");
    await verificarTela(justificativas.getByText("Rascunho sintético")).toBeVisible();
    expect(gravacoes).toEqual([]);
  } finally {
    await page.close();
  }
});

async function medirAlvoConfiguracoes(alvo: Locator) {
  return alvo.evaluate((elemento) => {
    const r = elemento.getBoundingClientRect();
    const x = r.x + r.width / 2;
    const y = r.y + r.height / 2;
    const recebe = (linha: number) => {
      const alvo = document.elementFromPoint(x, linha);
      return alvo !== null && elemento.contains(alvo);
    };
    let esquerda = 0;
    let direita = innerWidth;
    let topo = 0;
    let fundo = innerHeight;
    for (let pai = elemento.parentElement; pai; pai = pai.parentElement) {
      const css = getComputedStyle(pai);
      const limite = pai.getBoundingClientRect();
      if (css.overflowX !== "visible") {
        esquerda = Math.max(esquerda, limite.left);
        direita = Math.min(direita, limite.right);
      }
      if (css.overflowY !== "visible") {
        topo = Math.max(topo, limite.top);
        fundo = Math.min(fundo, limite.bottom);
      }
    }
    return {
      inteiro:
        r.left >= esquerda - 0.5 &&
        r.right <= direita + 0.5 &&
        r.top >= topo - 0.5 &&
        r.bottom <= fundo + 0.5,
      alcancavel: recebe(y),
      // O acerto é por pixel inteiro: confere a primeira e a última das 48 linhas.
      toque48: recebe(Math.ceil(y - 24)) && recebe(Math.floor(y + 24) - 1),
      limites: { esquerda, direita, topo, fundo },
      caixa: r.toJSON(),
      altura: r.height,
    };
  });
}

it.each(["light", "dark"] as const)(
  "alcance Configurações no trilho: Dados por rolagem em %s",
  async (tema) => {
    const page = await novaPagina(1440, 720);
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      const escritas = await abrir(page, tema, false, 0, null);
      await selecionarCategoriaConfiguracoes(page, "Horários", "Almoço");
      const nav = await exporConfiguracoes(page);
      const dados = opcaoGaveta(nav, "Dados");
      const almoco = opcaoGaveta(nav, "Almoço");
      const ancora = await almoco.boundingBox();
      if (!ancora) throw new Error("Almoço sem caixa de interação");
      const antes = await page.evaluate(() => [scrollX, scrollY]);
      expect((await medirAlvoConfiguracoes(dados)).inteiro).toBe(false);
      await page.mouse.move(ancora.x + ancora.width / 2, ancora.y + ancora.height / 2);
      await page.mouse.wheel(0, 670);
      await verificarTela
        .poll(() => medirAlvoConfiguracoes(dados))
        .toMatchObject({
          inteiro: true,
          alcancavel: true,
        });
      expect((await medirAlvoConfiguracoes(dados)).altura).toBeGreaterThanOrEqual(48);
      expect(await page.evaluate(() => [scrollX, scrollY])).toEqual(antes);
      await dados.click();
      await conferirCategoriaConfiguracoes(page, "Dados");
      await verificarTela(dados).toHaveAttribute("aria-current", "page");
      expect(escritas).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

it.each(["light", "dark"] as const)(
  "alcance Configurações na faixa: teclado e toque em %s",
  async (tema) => {
    const page = await browser.newPage({
      viewport: { width: 320, height: 844 },
      hasTouch: true,
      serviceWorkers: "block",
    });
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      const escritas = await abrir(page, tema, false, 0, null);
      await selecionarCategoriaConfiguracoes(page, "Horários", "Almoço");
      const faixa = page.getByRole("navigation", { name: "Seções de configurações", exact: true });
      const almoco = opcaoGaveta(faixa, "Almoço");
      const provas = opcaoGaveta(faixa, "Provas");
      const planilhas = opcaoGaveta(faixa, "Planilhas");
      const dados = opcaoGaveta(faixa, "Dados");
      await verificarTela(almoco).toHaveAttribute("aria-current", "page");
      await almoco.focus(); // Ancora a entrada na faixa; as trocas abaixo são Tab nativo.
      const antes = await page.evaluate(() => [scrollX, scrollY]);
      for (const destino of [provas, planilhas]) {
        await page.keyboard.press("Tab");
        await verificarTela(destino).toBeFocused();
        await verificarTela
          .poll(() => medirAlvoConfiguracoes(destino), {
            message: `${await destino.innerText()}: ${JSON.stringify(await medirAlvoConfiguracoes(destino))}`,
          })
          .toMatchObject({
            inteiro: true,
            alcancavel: true,
            toque48: true,
          });
      }
      await page.keyboard.press("Shift+Tab");
      await verificarTela(provas).toBeFocused();
      await page.keyboard.press("Enter");
      await verificarTela(provas).toHaveAttribute("aria-current", "page");
      await verificarTela(planilhas).toBeInViewport({ ratio: 0.5 });
      await planilhas.tap();
      await conferirCategoriaConfiguracoes(page, "Planilhas");
      await verificarTela(planilhas).toHaveAttribute("aria-current", "page");
      await selecionarCategoriaConfiguracoes(page, "Dados");
      await verificarTela(dados).toHaveAttribute("aria-current", "page");
      await verificarTela
        .poll(() => medirAlvoConfiguracoes(dados))
        .toMatchObject({
          inteiro: true,
          alcancavel: true,
        });
      await dados.focus();
      await page.keyboard.press("Tab");
      await verificarTela
        .poll(() => faixa.evaluate((no) => no.contains(document.activeElement)))
        .toBe(false);
      await page.keyboard.press("Shift+Tab");
      await verificarTela(dados).toBeFocused();
      expect(await page.evaluate(() => [scrollX, scrollY])).toEqual(antes);
      expect(escritas).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

it("Planilhas espera a primeira leitura de frequência, mas não a fila de envios", async () => {
  const page = await novaPagina(390);
  let liberarIntegracao = () => {};
  let liberarFila = () => {};
  const integracao = new Promise<void>((resolver) => {
    liberarIntegracao = resolver;
  });
  const fila = new Promise<void>((resolver) => {
    liberarFila = resolver;
  });
  let leituras = 0;
  let consultasFila = 0;
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/**", async (rota) => {
      const { pathname } = new URL(rota.request().url());
      if (pathname === "/api/configuracoes/completo") return rota.fulfill({ json: completo });
      if (pathname === "/api/planilha") {
        leituras++;
        await integracao;
        return rota.fulfill({ status: 503, json: { error: "Integração de teste indisponível." } });
      }
      if (pathname === "/api/planilha/fila") {
        consultasFila++;
        await fila;
      }
      return rota.fulfill({ status: 503, json: { error: "Leitura de teste indisponível." } });
    });
    await page.goto(url);
    const nav = await exporConfiguracoes(page);
    await opcaoGaveta(nav, "Configurações: Planilhas").press("Enter");
    await verificarTela(menuMovel(page)).not.toBeAttached();
    await verificarTela.poll(() => leituras).toBe(1);
    await verificarTela.poll(() => consultasFila).toBe(1);

    const espera = page.getByRole("status").filter({ hasText: "Carregando a tela..." });
    const titulo = page.getByRole("heading", { name: "Planilhas", exact: true });
    await verificarTela(espera).toBeVisible({ timeout: 1500 });
    await verificarTela(titulo).toHaveCount(0);
    await verificarTela(gatilhoGaveta(page)).toBeEnabled();

    liberarIntegracao();
    await verificarTela(espera).not.toBeAttached();
    await verificarTela(titulo).toBeFocused();
    await verificarTela(page.getByText("Integração de teste indisponível.")).toBeVisible();
  } finally {
    liberarIntegracao();
    liberarFila();
    await page.close();
  }
});

it("reparo R3: atalho da planilha espera a Chamada Parcial e foca o destino", async () => {
  const page = await novaPagina(390);
  const leitura = Promise.withResolvers<void>();
  let pedidos = 0;
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/**", async (rota) => {
      const { pathname } = new URL(rota.request().url());
      if (pathname === "/api/configuracoes/completo") return rota.fulfill({ json: completo });
      if (pathname === "/api/planilha-parcial") {
        return rota.fulfill({
          json: {
            integracao: {
              ativa: true,
              contaGoogle: true,
              googlePlanilha: { id: "parcial-teste", nome: "Planilha sintética" },
              aba: "Chamada Parcial",
              preparada: true,
              podeEnviar: true,
            },
          },
        });
      }
      if (pathname === "/api/frequencias-personalizadas") {
        pedidos++;
        await leitura.promise;
      }
      return rota.fulfill({ status: 503, json: { error: "Leitura de teste indisponível." } });
    });
    await page.goto(url);
    await selecionarCategoriaConfiguracoes(page, "Planilhas");
    await page.getByRole("button", { name: /Planilha de chamada parcial/ }).click();
    await page.getByRole("button", { name: "Abrir Chamada Parcial", exact: true }).press("Enter");
    await verificarTela.poll(() => pedidos, { timeout: 15_000 }).toBe(1);

    const espera = page.getByRole("status").filter({ hasText: "Carregando a tela..." });
    const destino = page.getByRole("heading", { name: "Chamada Parcial", level: 1, exact: true });
    await verificarTela(espera).toBeVisible({ timeout: 1500 });
    await verificarTela(destino).toHaveCount(0);
    await verificarTela(gatilhoGaveta(page)).toBeEnabled();

    leitura.resolve();
    await verificarTela(espera).not.toBeAttached();
    await verificarTela(destino).toBeFocused();
  } finally {
    leitura.resolve();
    await page.close();
  }
});

it.each([
  {
    nome: "Planilha de entradas e saídas",
    caminho: "/api/planilha-saidas",
    resposta: { status: 503, json: { error: "Integração de saídas indisponível no teste." } },
    resultado: "Integração de saídas indisponível no teste.",
  },
  {
    nome: "Planilha de chamada parcial",
    caminho: "/api/planilha-parcial",
    resposta: {
      json: {
        integracao: {
          ativa: false,
          contaGoogle: false,
          googlePlanilha: null,
          aba: "Chamada Parcial",
          preparada: false,
          podeEnviar: false,
        },
      },
    },
    resultado: "Sem conexão",
  },
  {
    nome: "Planilha de chamada parcial",
    caminho: "/api/planilha-parcial",
    resposta: { status: 503, json: { error: "Integração parcial indisponível no teste." } },
    resultado: "Integração parcial indisponível no teste.",
  },
])(
  "reparo R3: Planilhas espera a primeira leitura de $nome ($resultado)",
  async ({ nome, caminho, resposta, resultado }) => {
    const page = await novaPagina(390);
    const leitura = Promise.withResolvers<void>();
    let pedidos = 0;
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("**/api/**", async (rota) => {
        const { pathname } = new URL(rota.request().url());
        if (pathname === "/api/configuracoes/completo") return rota.fulfill({ json: completo });
        if (pathname === caminho) {
          pedidos++;
          await leitura.promise;
          return rota.fulfill(resposta);
        }
        return rota.fulfill({ status: 503, json: { error: "Leitura de teste indisponível." } });
      });
      await page.goto(url);
      const nav = await exporConfiguracoes(page);
      await opcaoGaveta(nav, "Configurações: Planilhas").press("Enter");
      await verificarTela(menuMovel(page)).not.toBeAttached();
      await verificarTela.poll(() => pedidos, { timeout: 15_000 }).toBe(1);

      const conteudo = page.getByRole("main");
      const espera = conteudo.getByRole("status").filter({ hasText: "Carregando a tela..." });
      const titulo = conteudo.getByRole("heading", { name: "Planilhas", exact: true });
      const cartao = conteudo.getByRole("button", { name: new RegExp(nome) });
      await verificarTela(espera).toBeVisible({ timeout: 1500 });
      await verificarTela(espera.getByText("Carregando a tela...", { exact: true })).toHaveCSS(
        "clip-path",
        "inset(50%)",
      );
      await verificarTela(espera.locator('[aria-hidden="true"] > span').first()).toBeVisible();
      await verificarTela(cartao).toHaveCount(0);
      await verificarTela(gatilhoGaveta(page)).toBeEnabled();

      leitura.resolve();
      await verificarTela(espera).not.toBeAttached();
      await verificarTela(titulo).toBeFocused();
      await verificarTela(cartao).toBeVisible();
      if (caminho === "/api/planilha-parcial" && resposta.status === 503) {
        await cartao.click();
        await verificarTela(conteudo.getByText(resultado, { exact: true })).toBeVisible();
        await verificarTela(cartao.getByText("Sem conexão", { exact: true })).toHaveCount(0);
        await verificarTela(
          cartao.getByText("Leitura indisponível", { exact: true }),
        ).toBeVisible();
        await verificarTela(
          conteudo.getByRole("tablist", { name: "Ações da planilha de chamada parcial" }),
        ).toHaveCount(0);
        const abrirParcial = conteudo.getByRole("button", {
          name: "Abrir Chamada Parcial",
          exact: true,
        });
        await verificarTela(abrirParcial).toBeVisible();
        await abrirParcial.press("Enter");
        await verificarTela(
          conteudo.getByRole("heading", { name: "Chamada Parcial", level: 1, exact: true }),
        ).toBeFocused();
        return;
      }
      await verificarTela(
        resultado === "Sem conexão" ? cartao.getByText(resultado) : conteudo.getByText(resultado),
      ).toBeVisible();
    } finally {
      leitura.resolve();
      await page.close();
    }
  },
);

it.each([320, 390, 1440])("separa os selos da planilha de frequência a %i px", async (largura) => {
  const page = await novaPagina(largura, 844);
  try {
    await abrir(page, "light", false, 162);
    await selecionarCategoriaConfiguracoes(page, "Planilhas");
    const cabecalho = page.getByRole("button", { name: /Planilha de frequência/ });
    await cabecalho.click();
    const posicao = async (rotulo: string) => {
      const texto = cabecalho.getByText(rotulo, { exact: true });
      await verificarTela(texto).toBeVisible();
      return texto.evaluate((el) => {
        const { left, right, top, bottom } = (el.parentElement ?? el).getBoundingClientRect();
        return { left, right, top, bottom };
      });
    };
    const desligada = await posicao("Desligada");
    const semConexao = await posicao("Sem conexão");
    const alteradas = await posicao("162 chamadas alteradas");
    expect(semConexao.top).toBe(desligada.top);
    expect(semConexao.left - desligada.right).toBe(8);
    if (largura === 1440) {
      expect(alteradas.top).toBe(semConexao.top);
      expect(alteradas.left - semConexao.right).toBe(8);
    } else {
      expect(alteradas.left).toBe(desligada.left);
      expect(alteradas.top - semConexao.bottom).toBe(8);
    }
  } finally {
    await page.close();
  }
});

it.each([
  { largura: 390, tema: "light" },
  { largura: 1440, tema: "dark" },
] as const)(
  "mantém o raio de 8 px no grupo de preferências da planilha a $largura px ($tema)",
  async ({ largura, tema }) => {
    const page = await novaPagina(largura, 844);
    try {
      await abrir(page, tema);
      await selecionarCategoriaConfiguracoes(page, "Planilhas");
      const planilha = page.locator('[data-secao="planilha-frequencia"]');
      await planilha.getByRole("button", { name: /Planilha de frequência/ }).click();
      const grupo = planilha.getByRole("group", { name: "Preferências no rascunho" });
      await verificarTela(grupo).toBeVisible();
      const raios = await grupo.evaluate((el) => {
        const c = getComputedStyle(el);
        return [
          c.borderTopLeftRadius,
          c.borderTopRightRadius,
          c.borderBottomRightRadius,
          c.borderBottomLeftRadius,
        ];
      });
      expect(raios).toEqual(["8px", "8px", "8px", "8px"]);
    } finally {
      await page.close();
    }
  },
);

it("explica as opções da cópia e devolve o foco ao cancelar a importação", async () => {
  const page = await novaPagina(390, 844);
  try {
    const gravacoes = await abrir(page, "light");
    await selecionarCategoriaConfiguracoes(page, "Dados");
    const secao = page.getByRole("region", { name: "Cópia de segurança", exact: true });
    await verificarTela(secao.getByText(/Por padrão, o ZIP é protegido por senha/)).toBeVisible();
    await verificarTela(secao.getByText(/JSON original sem senha/)).toBeVisible();
    const importar = secao.getByRole("button", { name: "Importar cópia", exact: true });
    await importar.focus();
    await page.keyboard.press("Enter");
    const dialogo = page.getByRole("alertdialog", { name: "Importar cópia?" });
    await verificarTela(dialogo).toBeVisible();
    await page.keyboard.press("Escape");
    await verificarTela(dialogo).toBeHidden();
    await verificarTela(importar).toBeFocused();
    expect(gravacoes).toEqual([]);
  } finally {
    await page.close();
  }
});

it.each([
  { largura: 320, tema: "light" },
  { largura: 390, tema: "dark" },
  { largura: 1440, tema: "light" },
  { largura: 1440, tema: "dark" },
] as const)(
  "separa títulos e textos de apoio sem trilhos em $largura px ($tema)",
  async ({ largura, tema }) => {
    const page = await novaPagina(largura, 900);
    try {
      await abrir(page, tema);
      async function espaco(antes: Locator, depois: Locator) {
        await verificarTela(antes).toBeVisible();
        await verificarTela(depois).toBeVisible();
        const [a, b] = await Promise.all([antes.boundingBox(), depois.boundingBox()]);
        if (!a || !b) throw new Error("Não foi possível medir os blocos visíveis.");
        return b.y - (a.y + a.height);
      }
      await expect(
        espaco(
          page.getByRole("heading", { name: "Escola", level: 2, exact: true }),
          page.getByText(/^As mudanças dos cadastros entram no rascunho/),
        ),
      ).resolves.toBeCloseTo(16, 0);

      await selecionarCategoriaConfiguracoes(page, "Horários", "Provas");
      const titulo = page.getByRole("heading", { name: "Nova prova", exact: true });
      const descricao = page.getByText(/^Adicionar prova grava o horário na hora/);
      await expect(
        espaco(page.getByRole("heading", { name: "Horários", level: 2, exact: true }), titulo),
      ).resolves.toBeCloseTo(16, 0);
      // Como na referência, o texto de apoio encosta no título do mesmo bloco.
      await expect(espaco(titulo, descricao)).resolves.toBeCloseTo(0, 0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(largura);
    } finally {
      await page.close();
    }
  },
);

it.each(["light", "dark"] as const)("Salvar em pílula em Configurações (%s)", async (tema) => {
  const page = await browser.newPage({
    viewport: { width: 320, height: 844 },
    hasTouch: true,
    serviceWorkers: "block",
  });
  try {
    const fontes = process.env.FONTES_SALVAR;
    if (fontes) {
      for (const arquivo of ["instrument", "wix"]) {
        await page.route(`**/fonte-salvar-${arquivo}.woff2`, (rota) =>
          rota.fulfill({ path: `${fontes}/${arquivo}.woff2`, contentType: "font/woff2" }),
        );
      }
    }
    const gravacoes = await abrir(page, tema);
    if (fontes) {
      await page.addStyleTag({
        content: `
          @font-face { font-family: InstrumentQA; src: url('/fonte-salvar-instrument.woff2'); font-weight: 400 700; }
          @font-face { font-family: WixQA; src: url('/fonte-salvar-wix.woff2'); font-weight: 600 700; }
          html { --font-instrument: InstrumentQA; --font-wix: WixQA; }
        `,
      });
      for (const fonte of ["600 14px InstrumentQA", "700 18px WixQA"]) {
        expect(
          await page.evaluate(async (css) => (await document.fonts.load(css))[0]?.status, fonte),
        ).toBe("loaded");
      }
    }
    const barra = barraRascunhoConfiguracoes(page);
    const salvar = acaoSalvarConfiguracoes(page);
    const descartar = barra.getByRole("button", { name: "Descartar", exact: true });
    // Sem rascunho não há o que salvar: a barra ainda não existe.
    await verificarTela(salvar).toHaveCount(0);
    const cabe = (texto: Locator) => texto.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    async function medir(largura: number) {
      await page.setViewportSize({ width: largura, height: 844 });
      const [caixa, vizinho] = await Promise.all([salvar.boundingBox(), descartar.boundingBox()]);
      if (!caixa || !vizinho) throw new Error("A barra de salvar não está visível");
      expect
        .soft(caixa.width / caixa.height, `proporção a ${largura} px`)
        .toBeGreaterThanOrEqual(1.7);
      expect
        .soft(caixa.height, `altura visível a ${largura} px`)
        .toBe(TOKENS_LAYOUT.controle.medio);
      expect.soft(caixa.x + caixa.width).toBeLessThanOrEqual(largura);
      expect.soft(vizinho.x + vizinho.width).toBeLessThanOrEqual(caixa.x);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(largura);
      const { fonte, raio } = await salvar.evaluate((botao) => {
        const estilo = getComputedStyle(botao);
        return { fonte: estilo.fontSize, raio: Number.parseFloat(estilo.borderTopLeftRadius) };
      });
      expect.soft(fonte, `fonte a ${largura} px`).toBe("14px");
      expect.soft(raio, `pontas redondas a ${largura} px`).toBeGreaterThanOrEqual(caixa.height / 2);
      const situacao = barra.getByText("Alterações em 1 seção", { exact: true });
      expect.soft(await cabe(situacao), `situação inteira a ${largura} px`).toBe(true);
      if (largura < 1024) {
        const topo = page.getByRole("banner");
        const titulo = topo.getByText("Configurações", { exact: true });
        expect.soft(await cabe(titulo), `título inteiro a ${largura} px`).toBe(true);
        const nomeDaTela = await titulo.boundingBox();
        for (const nome of ["Voltar para Mais", "Atualizar tela", "Configurar notificações"]) {
          const acao = topo.getByRole("button", { name: nome, exact: true });
          const alvo = await acao.boundingBox();
          if (!alvo || !nomeDaTela) throw new Error(`${nome} não está visível`);
          expect.soft(alvo.x).toBeGreaterThanOrEqual(0);
          expect.soft(alvo.x + alvo.width).toBeLessThanOrEqual(largura);
          expect
            .soft(
              alvo.x + alvo.width <= nomeDaTela.x || alvo.x >= nomeDaTela.x + nomeDaTela.width,
              `${nome} ao lado do título a ${largura} px`,
            )
            .toBe(true);
          const toque = await medirAreaToque(acao);
          expect.soft(Math.min(toque.width, toque.height), nome).toBeGreaterThanOrEqual(48);
          expect.soft(toque.recebeToque, `toque de ${nome} a ${largura} px`).toBe(true);
        }
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const justificativas = page.getByRole("region", { name: "Justificativas", exact: true });
    await justificativas.getByRole("button", { name: "Adicionar justificativa" }).click();
    await justificativas.getByLabel("Código", { exact: true }).fill("Ui");
    await justificativas.getByLabel("Rótulo", { exact: true }).fill("Justificativa de teste");
    await justificativas.getByRole("button", { name: "Adicionar ao rascunho" }).click();
    await verificarTela(salvar).toBeEnabled();
    for (const largura of [320, 360, 383, 384, 390, 415, 416, 1440]) await medir(largura);
    await page.setViewportSize({ width: 390, height: 844 });
    const pasta = process.env.CAPTURAS_SALVAR;
    if (pasta) {
      await page.mouse.move(0, 0);
      await barra.screenshot({
        path: `${pasta}/configuracoes-${tema}.png`,
      });
    }
    const alcance = await salvar.evaluate((botao) => {
      const { x, y, width, height } = botao.getBoundingClientRect();
      return [-23, 23].map((delta) =>
        botao.contains(document.elementFromPoint(x + width / 2, y + height / 2 + delta)),
      );
    });
    expect(alcance).toEqual([true, true]);
    const alvo = await salvar.boundingBox();
    if (!alvo) throw new Error("Salvar não está visível");
    // O ponto fica fora da pintura de 44 px, mas dentro do alvo de 48 px.
    await page.touchscreen.tap(alvo.x + alvo.width / 2, alvo.y + alvo.height / 2 - 23);
    const revisao = page.getByRole("alertdialog", { name: "Salvar configurações?", exact: true });
    await verificarTela(revisao).toBeVisible();
    await revisao.getByRole("button", { name: "Continuar revisando" }).click();
    await verificarTela(salvar).toBeFocused();
    expect(gravacoes).toEqual([]);
  } finally {
    await page.close();
  }
});

it("grava a prova sem enviar o catálogo e só envia o lote na confirmação", async () => {
  const page = await novaPagina(390, 844);
  try {
    const gravacoes = await abrir(page, "light", true);
    const revisar = acaoSalvarConfiguracoes(page);
    // Sem rascunho não há o que salvar: a barra ainda não existe.
    await verificarTela(revisar).toHaveCount(0);
    const justificativas = page.getByRole("region", { name: "Justificativas", exact: true });
    await justificativas.getByRole("button", { name: "Adicionar justificativa" }).click();
    await justificativas.getByLabel("Código", { exact: true }).fill("Ui");
    await justificativas.getByLabel("Rótulo", { exact: true }).fill("Justificativa de teste");
    await justificativas.getByRole("button", { name: "Adicionar ao rascunho" }).click();
    expect(gravacoes).toEqual([]);

    await page.setViewportSize({ width: 1240, height: 900 });
    await verificarTela(revisar).toHaveCount(1);
    await verificarTela(revisar).toBeEnabled();
    const categorias = await exporConfiguracoes(page);
    await verificarTela(
      categorias.getByRole("button", { name: "Cadastros", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await verificarTela(justificativas.getByText("Justificativa de teste")).toBeVisible();

    await selecionarCategoriaConfiguracoes(page, "Horários", "Provas");
    const formulario = page.getByRole("form", { name: "Nova prova" });
    await verificarTela(formulario).toHaveAccessibleDescription(/fora do rascunho/);
    await formulario.getByLabel("Disciplina").fill("Matemática");
    await formulario.getByRole("checkbox", { name: "1º ano A", exact: true }).check();
    await formulario.getByRole("button", { name: "Adicionar prova", exact: true }).click();
    const cadastradas = page.getByRole("region", { name: "Provas cadastradas" });
    await verificarTela(cadastradas).toContainText("Matemática");
    expect(gravacoes).toEqual(["POST /api/provas-bimestrais"]);

    await page.setViewportSize({ width: 390, height: 844 });
    const [titulo, descricao, acao] = await Promise.all([
      cadastradas.getByRole("heading", { name: "Provas cadastradas" }).boundingBox(),
      cadastradas.getByText(/^A aba Horários mostra/).boundingBox(),
      cadastradas.getByRole("button", { name: "Encerrar período de provas" }).boundingBox(),
    ]);
    if (!titulo || !descricao || !acao) throw new Error("Cabeçalho das provas indisponível.");
    expect(descricao.y - (titulo.y + titulo.height)).toBeCloseTo(0, 0);
    expect(acao.y - (descricao.y + descricao.height)).toBeCloseTo(12, 0);

    const rodape = barraRascunhoConfiguracoes(page);
    await verificarTela(rodape).toHaveCount(1);
    await verificarTela(rodape).toContainText("Alterações em 1 seção");
    // A tela tem um só Salvar: a barra do topo não repete a ação.
    await verificarTela(page.getByRole("button", { name: /^Salvar(?: alterações)?$/ })).toHaveCount(
      1,
    );
    await revisar.click();
    const revisao = page.getByRole("alertdialog", { name: "Salvar configurações?", exact: true });
    await verificarTela(revisao).toContainText("Justificativas");
    await revisao.getByRole("button", { name: "Continuar revisando", exact: true }).click();
    await verificarTela(revisar).toBeFocused();
    expect(gravacoes).toEqual(["POST /api/provas-bimestrais"]);
    await revisar.click();
    await revisao.getByRole("button", { name: "Salvar configurações", exact: true }).click();
    await verificarTela(rodape).toBeHidden();
    await verificarTela(revisao).toBeHidden();
    expect(gravacoes).toEqual(["POST /api/provas-bimestrais", "POST /api/configuracoes/lote"]);
  } finally {
    await page.close();
  }
});
it("folha aberta explora sem montar a tela, foca o cadastro ao selecionar e fecha ao ampliar", async () => {
  const page = await novaPagina(390, 844);
  const erros: string[] = [];
  page.on("pageerror", (erro) => erros.push(erro.message));
  try {
    const gravacoes = await abrir(page, "light", false, undefined, null);
    const folha = await abrirFolhaMais(page);
    await verificarTela(fecharFolha(folha)).toBeFocused();
    await expect.poll(() => foraDoModal(page.locator("main h1").first())).toBe(true);
    await folha.getByRole("button", { name: "Turmas", exact: true }).press("Space");
    await verificarTela(menuMovel(page)).toBeHidden();
    await verificarTela(page.getByRole("heading", { name: "Turmas", level: 1 })).toBeFocused();
    const folha2 = await abrirFolhaMais(page);
    await verificarTela(editTurmas(folha2)).toHaveAttribute("aria-current", "page");
    await page.setViewportSize({ width: 1024, height: 844 });
    await verificarTela(menuMovel(page)).not.toBeAttached();
    await verificarTela(page.getByRole("heading", { name: "Turmas", level: 1 })).toBeVisible();
    const rail = await exporNavegacao(page);
    await verificarTela(rail.getByRole("button", { name: "Turmas", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(gravacoes).toEqual([]);
    expect(erros).toEqual([]);
  } finally {
    await page.close();
  }
});

function editTurmas(folha: Locator) {
  return folha.getByRole("button", { name: "Turmas", exact: true });
}

it("preserva o rascunho ao reabrir a folha e ao cancelar a troca global, sem gravar", async () => {
  const page = await novaPagina(390);
  try {
    const gravacoes = await abrir(page, "light");
    const justificativas = page.getByRole("region", { name: "Justificativas", exact: true });
    await justificativas.getByRole("button", { name: "Adicionar justificativa" }).click();
    await justificativas.getByLabel("Código", { exact: true }).fill("Ui");
    await justificativas.getByLabel("Rótulo", { exact: true }).fill("Rascunho teste");
    await justificativas.getByRole("button", { name: "Adicionar ao rascunho" }).click();
    const barra = page.getByRole("region", { name: "Rascunho de configurações" });
    await verificarTela(barra).toBeVisible();
    await selecionarCategoriaConfiguracoes(page, "Dados");
    await verificarTela(barra).toBeVisible();

    const folha = await abrirFolhaMais(page);
    await verificarTela(
      folha.getByRole("button", {
        name: /^Configurações: Dados(?:\. Alterações não salvas)?$/,
      }),
    ).toBeVisible();
    await verificarTela(fecharFolha(folha)).toBeFocused();
    await page.keyboard.press("Escape");
    await verificarTela(menuMovel(page)).not.toBeAttached();
    const aviso = page.getByRole("alertdialog", { name: "Há configurações não salvas" });
    const folhaAntesDaTroca = await abrirFolhaMais(page);
    await folhaAntesDaTroca.getByRole("button", { name: "Horários", exact: true }).click();
    await aviso.getByRole("button", { name: "Continuar aqui" }).click();
    await verificarTela(aviso).not.toBeAttached();
    await verificarTela(gatilhoGaveta(page)).toBeFocused();

    const barraInferior = await exporNavegacao(page);
    await barraInferior.getByRole("button", { name: "Painel", exact: true }).click();
    await verificarTela(aviso).toBeVisible();
    await aviso.getByRole("button", { name: "Continuar aqui" }).click();
    await verificarTela(aviso).not.toBeAttached();
    await verificarTela(
      page.getByRole("heading", { name: "Configurações", level: 1 }),
    ).toBeVisible();
    await verificarTela(
      barraInferior.getByRole("button", { name: "Painel", exact: true }),
    ).toBeFocused();

    await barraInferior.getByRole("button", { name: "Painel", exact: true }).click();
    await aviso.getByRole("button", { name: "Mudar de tela" }).click();
    await verificarTela(page.getByRole("heading", { name: "Painel", level: 1 })).toBeVisible();
    const folhaComRascunho = await abrirFolhaMais(page);
    await folhaComRascunho.getByRole("button", { name: /^Rascunho aguardando envio/ }).click();
    await conferirCategoriaConfiguracoes(page, "Dados");

    await selecionarCategoriaConfiguracoes(page, "Escola", "Cadastros");
    await verificarTela(justificativas.getByText("Rascunho teste", { exact: true })).toBeVisible();
    await verificarTela(barra).toBeVisible();
    expect(gravacoes).toEqual([]);
  } finally {
    await page.close();
  }
});

it("revisão focal: folha plana anuncia o destino atual ao reabrir", async () => {
  const page = await novaPagina(390);
  try {
    await abrir(page, "light", false, undefined, null);
    await selecionarCategoriaConfiguracoes(page, "Escola", "Geral");
    const folha = await abrirFolhaMais(page);
    const geral = folha.getByRole("button", {
      name: /^Escola: Geral(?:\. Alterações não salvas)?$/,
    });
    await verificarTela(geral).toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Escape");
    await verificarTela(menuMovel(page)).not.toBeAttached();
    await verificarTela(gatilhoGaveta(page)).toBeFocused();
    const folha2 = await abrirFolhaMais(page);
    await verificarTela(
      folha2.getByRole("button", { name: /^Escola: Geral(?:\. Alterações não salvas)?$/ }),
    ).toHaveAttribute("aria-current", "page");
    await verificarTela(fecharFolha(folha2)).toBeFocused();
  } finally {
    await page.close();
  }
});

it("revisão: foca o título global e devolve ao gatilho se dispensar", async () => {
  const page = await novaPagina(390);
  try {
    await abrir(page, "light", false, undefined, null);
    const barra = await exporNavegacao(page);
    await barra.getByRole("button", { name: "Chamada", exact: true }).press("Enter");
    const titulo = page.getByRole("heading", { name: "Chamada", level: 1, exact: true });
    await verificarTela(menuMovel(page)).toBeHidden();
    await verificarTela(titulo).toBeFocused();
    await abrirFolhaMais(page);
    await page.keyboard.press("Escape");
    await verificarTela(gatilhoGaveta(page)).toBeFocused();
    await verificarTela(titulo).toBeVisible();
  } finally {
    await page.close();
  }
});

it("achados finais: fecha a folha antes de carregar a Chamada e só então foca o destino", async () => {
  const page = await novaPagina(390);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await abrir(page, "light", false, undefined, null, true);
    await abrirFolhaMais(page);
    const origem = page.getByRole("heading", {
      name: "Séries",
      level: 1,
      exact: true,
      includeHidden: true,
    });
    const destino = page.getByRole("heading", { name: "Chamada", level: 1, exact: true });
    const gatilho = page.locator('button[aria-haspopup="dialog"]').filter({ hasText: "Mais" });
    await verificarTela(gatilho).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await verificarTela(gatilho).toHaveAttribute("aria-expanded", "false", { timeout: 2000 });
    await verificarTela(menuMovel(page)).not.toBeAttached();
    const barra = await exporNavegacao(page);
    await barra.getByRole("button", { name: "Chamada", exact: true }).press("Enter");
    await verificarTela(origem).not.toBeFocused();
    await verificarTela(destino).toBeHidden();
    const espera = page.getByRole("status").filter({ hasText: "Carregando a tela..." });
    await verificarTela(espera).toBeVisible();
    await verificarTela(page.locator("[data-pager=principal]")).toHaveAttribute("inert", "");
    await verificarTela(gatilho).toBeEnabled();
    await page.evaluate(() => window.dispatchEvent(new Event("liberar-chamada-teste")));
    await verificarTela(destino).toBeFocused();
    await verificarTela(origem).toBeHidden();
    await verificarTela(espera).not.toBeAttached();
  } finally {
    await page.close();
  }
});

it("revisão focal: ir para a Chamada suspensa não renderiza novamente o Painel", async () => {
  const page = await novaPagina(390);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await abrirRelatoriosDeTeste(page, "painel&chamada-lenta&observar-painel");
    const barra = await exporNavegacao(page);
    const painelItem = barra.getByRole("button", { name: "Painel", exact: true });
    await painelItem.focus();
    await verificarTela(painelItem).toBeFocused();
    const commits = () =>
      page.evaluate(() => performance.getEntriesByName("commit-painel-teste").length);
    expect(await commits()).toBeGreaterThan(0);
    await page.evaluate(() => performance.clearMarks("commit-painel-teste"));
    const opcao = barra.getByRole("button", { name: "Chamada", exact: true });
    const quadro = await opcao.evaluateHandle((botao) => ({
      estado: new Promise<boolean>((resolver) => {
        botao.addEventListener(
          "click",
          () => {
            requestAnimationFrame(() => {
              const status = [...document.querySelectorAll('main [role="status"]')].find(
                (no) => no.textContent === "Carregando a tela...",
              );
              resolver(Boolean(status?.getClientRects().length));
            });
          },
          { once: true },
        );
      }),
    }));
    await opcao.press("Enter");
    expect(await quadro.evaluate(({ estado }) => estado)).toBe(true);
    await verificarTela(menuMovel(page)).not.toBeAttached();
    const espera = page.getByRole("status").filter({ hasText: "Carregando a tela..." });
    await verificarTela(espera).toBeVisible();
    expect(await commits()).toBe(0);
    await page.evaluate(() => window.dispatchEvent(new Event("liberar-chamada-teste")));
    await verificarTela(
      page.getByRole("heading", { name: "Chamada", level: 1, exact: true }),
    ).toBeFocused();
    await verificarTela(espera).not.toBeAttached();
  } finally {
    await page.close();
  }
});

it("uma nova escolha durante o esqueleto substitui o destino anterior", async () => {
  const page = await novaPagina(390);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const chamadas: string[] = [];
    page.on("request", (pedido) => {
      const { pathname, search } = new URL(pedido.url());
      if (pathname === "/api/frequencias") chamadas.push(`${pathname}${search}`);
    });
    await abrir(page, "light", false, undefined, null, true);
    const barra = await exporNavegacao(page);
    await barra.getByRole("button", { name: "Chamada", exact: true }).press("Enter");
    const espera = page.getByRole("status").filter({ hasText: "Carregando a tela..." });
    await verificarTela(espera).toBeVisible();
    await barra.getByRole("button", { name: "Painel", exact: true }).press("Enter");
    const painel = page.getByRole("heading", { name: /^(?:Painel|Resumo da escola)$/, level: 1 });
    await verificarTela(painel).toBeFocused();
    await verificarTela(espera).not.toBeAttached();
    await page.evaluate(() => window.dispatchEvent(new Event("liberar-chamada-teste")));
    await verificarTela(page.locator("main[data-visao]")).toHaveAttribute("data-visao", "painel");
    await verificarTela(painel).toBeFocused();
    const paineis = page.locator("[data-pager='principal'] > section");
    expect(
      await paineis.evaluateAll((nos) => nos.map((no) => no.getAttribute("aria-label"))),
    ).toEqual(expect.arrayContaining(["Painel", "Gestão"]));
    // O Painel lê a semana; a Chamada pode ter lido o próprio dia antes da troca.
    await verificarTela.poll(() => chamadas.length).toBeGreaterThan(0);
    for (const chamada of chamadas) expect(chamada).toMatch(/dia=2026-03-10|de=2026-03-09/);
  } finally {
    await page.close();
  }
});

it("revisão focal: esqueleto espera a leitura de Configurações e permite tentar de novo", async () => {
  const page = await novaPagina(1024);
  let liberar = () => {};
  const esperaDaLeitura = new Promise<void>((resolve) => {
    liberar = resolve;
  });
  const gravacoes: string[] = [];
  let leituras = 0;
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/**", async (rota) => {
      const { pathname } = new URL(rota.request().url());
      if (rota.request().method() !== "GET") gravacoes.push(pathname);
      if (pathname !== "/api/configuracoes/completo") return rota.fulfill({ status: 503 });
      if (++leituras === 1) {
        await esperaDaLeitura;
        return rota.fulfill({ status: 503, json: { error: "Leitura de teste indisponível." } });
      }
      return rota.fulfill({ json: completo });
    });
    await page.goto(url);
    const nav = await exporNavegacao(page);
    await opcaoGaveta(nav, "Configurações").press("Enter");
    await opcaoGaveta(nav, "Geral").press("Enter");
    await verificarTela.poll(() => leituras).toBe(1);
    const conteudo = page.getByRole("main");
    const espera = conteudo.getByRole("status").filter({ hasText: "Carregando a tela..." });
    await verificarTela(espera).toBeVisible({ timeout: 1500 });
    await verificarTela(conteudo.getByRole("heading", { name: "Configurações" })).toHaveCount(0);
    const voltar = opcaoGaveta(nav, "Voltar para Gestão");
    await voltar.press("Enter");
    await verificarTela(opcaoGaveta(nav, "Configurações")).toBeFocused();
    await verificarTela(espera).toBeVisible();
    liberar();
    await verificarTela(espera).toBeHidden();
    await verificarTela(conteudo.getByText("Leitura de teste indisponível.")).toBeVisible();
    await conteudo.getByRole("button", { name: "Tentar novamente", exact: true }).click();
    await verificarTela(
      conteudo.getByRole("switch", { name: "Saídas e Entradas", exact: true }),
    ).toBeEnabled();
    expect(leituras).toBe(2);
    expect(gravacoes).toEqual([]);
  } finally {
    liberar();
    await page.close();
  }
});

it.each([
  { origem: "gestao", menu: "Equipe", caminho: "/api/usuarios", titulo: "Equipe" },
  { origem: "gestao", menu: "Diretores", caminho: "/api/diretores", titulo: "Diretores" },
  { origem: "gestao", menu: "Chamada", caminho: "/api/frequencias", titulo: "Chamada" },
  {
    origem: "relatorios",
    menu: "Saídas e Entradas",
    caminho: "/api/relatorios/movimentacoes",
    titulo: "Saídas e Entradas",
  },
  {
    origem: "painel",
    menu: "Chamada Parcial",
    caminho: "/api/frequencias-personalizadas",
    titulo: "Chamada Parcial",
  },
  {
    origem: "gestao",
    menu: "Provas",
    caminho: "/api/provas-bimestrais",
    titulo: "Horários",
  },
])(
  "mantém o esqueleto durante a leitura indispensável de $menu",
  async ({ origem, menu, caminho, titulo }) => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      serviceWorkers: "block",
    });
    let liberar = () => {};
    const bloqueio = new Promise<void>((resolver) => {
      liberar = resolver;
    });
    let pedidos = 0;
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("**/api/**", async (rota) => {
        const { pathname } = new URL(rota.request().url());
        if (pathname === "/api/configuracoes/completo") return rota.fulfill({ json: completo });
        if (pathname === caminho) {
          pedidos++;
          await bloqueio;
        }
        return rota.fulfill({ status: 503, json: { error: "Leitura de teste indisponível." } });
      });
      await page.goto(`${url}?visao=${origem}`);
      const nav = await exporNavegacao(page);
      if (menu === "Chamada" || menu === "Chamada Parcial") {
        await nav.getByRole("button", { name: menu, exact: true }).tap();
      } else {
        const folha = await abrirFolhaMais(page);
        const nome =
          menu === "Provas"
            ? "Horários: Provas"
            : menu === "Saídas e Entradas"
              ? "Relatório de saídas e entradas"
              : menu;
        await folha.getByRole("button", { name: nome, exact: true }).press("Enter");
      }
      await verificarTela(menuMovel(page)).not.toBeAttached();
      await verificarTela.poll(() => pedidos, { timeout: 15_000 }).toBe(1);
      const conteudo = page.getByRole("main");
      const espera = conteudo.getByRole("status").filter({ hasText: /^Carregando a tela\.\.\.$/ });
      const destino = conteudo.getByRole("heading", { name: titulo, exact: true });
      await verificarTela(espera).toBeVisible({ timeout: 1500 });
      await verificarTela(destino).toHaveCount(0);
      await verificarTela(gatilhoGaveta(page)).toBeEnabled();
      liberar();
      await verificarTela(espera).not.toBeAttached();
      await verificarTela(destino).toBeFocused();
    } finally {
      liberar();
      await page.close();
    }
  },
);

it("a saída do shell mantém a tela durante a API e a oculta assim que a sessão encerra", async () => {
  const page = await novaPagina(390);
  let liberarSaida = () => {};
  const bloqueio = new Promise<void>((liberar) => {
    liberarSaida = liberar;
  });
  let pedidos = 0;
  try {
    await page.route("**/api/**", async (rota) => {
      if (new URL(rota.request().url()).pathname !== "/api/auth/sair") {
        return rota.fulfill({ status: 503, json: { error: "Indisponível no teste" } });
      }
      pedidos++;
      await bloqueio;
      return rota.fulfill({ json: { ok: true } });
    });
    await page.goto(`${url}?visao=painel&sessao-teste`);
    const painel = page.locator('main[data-visao="painel"]');
    await verificarTela(painel).toBeVisible();
    await abrirFolhaMais(page);
    await page.getByRole("button", { name: "Conta de Admin teste", exact: true }).click();
    await page.getByRole("menuitem", { name: "Sair da conta", exact: true }).click();
    await verificarTela.poll(() => pedidos, { timeout: 15_000 }).toBe(1);
    const estadoSaida = painel.getByRole("status").filter({ hasText: /^Saindo\.\.\.$/ });
    await verificarTela(estadoSaida.getByText("Saindo...", { exact: true })).toHaveCSS(
      "clip-path",
      "inset(50%)",
    );
    await verificarTela(estadoSaida.locator('[role="progressbar"]')).toBeVisible();
    await verificarTela(painel).toBeVisible();
    liberarSaida();
    await verificarTela(painel).not.toBeAttached();
    await verificarTela(page.getByText("Abrindo a entrada...", { exact: true })).toHaveCSS(
      "clip-path",
      "inset(50%)",
    );
    await verificarTela(page.getByText("Sessão encerrada.", { exact: true })).toHaveCount(0);
    expect(pedidos).toBe(1);
  } finally {
    liberarSaida();
    await page.close();
  }
});

it("confirmar a mesma sessão depois de falhar a saída preserva o rascunho de Configurações", async () => {
  const page = await novaPagina(1440);
  const saida = Promise.withResolvers<void>();
  const sessao = Promise.withResolvers<void>();
  const pedidos: string[] = [];
  let leituras = 0;
  try {
    await page.route("**/api/**", async (rota) => {
      const { pathname } = new URL(rota.request().url());
      const metodo = rota.request().method();
      if (metodo !== "GET") pedidos.push(`${metodo} ${pathname}`);
      if (pathname === "/api/configuracoes/completo" && metodo === "GET") {
        leituras++;
        return rota.fulfill({ json: completo });
      }
      if (pathname === "/api/auth/sair" && metodo === "POST") {
        await saida.promise;
        return rota.fulfill({ status: 503, json: { error: "Falha de saída no teste." } });
      }
      if (pathname === "/api/auth/sessao" && metodo === "GET") {
        await sessao.promise;
        return rota.fulfill({
          json: { usuario: { id: "teste" }, referenciaSessao: "G".repeat(43) },
        });
      }
      return rota.fulfill({ status: 503, json: { error: "Indisponível no teste" } });
    });
    await page.goto(`${url}?visao=gestao&sessao-teste`);
    await selecionarCategoriaConfiguracoes(page, "Escola", "Cadastros");
    const justificativas = page.getByRole("region", { name: "Justificativas", exact: true });
    await justificativas.getByRole("button", { name: "Adicionar justificativa" }).click();
    await justificativas.getByLabel("Código", { exact: true }).fill("Ui");
    await justificativas.getByLabel("Rótulo", { exact: true }).fill("Rascunho sintético");
    await justificativas.getByRole("button", { name: "Adicionar ao rascunho" }).click();
    const rascunho = justificativas.getByText("Rascunho sintético", { exact: true });
    const revisar = acaoSalvarConfiguracoes(page);
    await verificarTela(rascunho).toBeVisible();
    await verificarTela(revisar).toBeEnabled();
    await exporNavegacao(page);
    await page.getByRole("button", { name: "Conta de Admin teste", exact: true }).click();
    await page.getByRole("menuitem", { name: "Sair da conta", exact: true }).click();
    const confirmar = page.getByRole("alertdialog", { name: "Há alterações não salvas" });
    await confirmar.getByRole("button", { name: "Sair mesmo assim", exact: true }).click();
    await verificarTela(confirmar).not.toBeAttached();
    // O POST ainda não respondeu e a revisão pode abrir no portal.
    const revisao = page.getByRole("alertdialog", { name: "Salvar configurações?", exact: true });
    const portal = page
      .locator('[role="alertdialog"]')
      .filter({ hasText: "Salvar configurações?" });
    await revisar.click();
    await verificarTela(revisao).toContainText("Justificativas");
    saida.resolve();
    await verificarTela(page.getByText("Verificando se a sessão foi encerrada...")).toHaveCSS(
      "clip-path",
      "inset(50%)",
    );
    await verificarTela(rascunho).toBeHidden();
    await verificarTela(revisar).toBeHidden();
    await verificarTela(portal).toBeHidden();
    sessao.resolve();
    await verificarTela(page.getByText("Falha de saída no teste.")).toBeVisible();
    await verificarTela(revisao).toContainText("Justificativas");
    await revisao.getByRole("button", { name: "Continuar revisando", exact: true }).click();
    await verificarTela(rascunho).toBeVisible();
    await verificarTela(revisar).toBeEnabled();
    expect(leituras).toBe(1);
    expect(pedidos).toEqual(["POST /api/auth/sair"]);
  } finally {
    saida.resolve();
    sessao.resolve();
    await page.close();
  }
});

/** Abre o Painel com uma cópia de rascunho na aba e pede para sair, sem montar a Chamada. */
async function sairComRascunho(
  page: Page,
  { sessao = "G", turma = "turma-0", conteudo = '{"versao":3,"faltas":[]}', papel = "" } = {},
) {
  await page.addInitScript(
    ([chave = "", valor = ""]) => sessionStorage.setItem(chave, valor),
    [`frequencia:rascunho:sessao:teste:${sessao.repeat(43)}:2026-03-10:${turma}`, conteudo],
  );
  await abrirRelatoriosDeTeste(page, `painel&sessao-teste${papel}`);
  let pedidosDeSaida = 0;
  await page.route("**/api/auth/sair", (rota) => {
    pedidosDeSaida++;
    return rota.fulfill({ json: { ok: true } });
  });
  await verificarTela(page.getByRole("group", { name: "Painel", exact: true })).toBeVisible();
  await verificarTela(
    page.locator('[data-pager="principal"] > section[aria-label="Chamada"]'),
  ).not.toBeAttached();
  await abrirFolhaMais(page);
  // Com a folha aberta, o aviso do navegador já está ligado; logo após a pintura, pode não estar.
  const avisaAoFechar = await page.evaluate(
    () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  );
  await page.getByRole("button", { name: "Conta de Admin teste", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sair da conta", exact: true }).click();
  return {
    avisaAoFechar,
    confirmacao: page.getByRole("alertdialog", { name: "Há alterações não salvas" }),
    pedidosDeSaida: () => pedidosDeSaida,
  };
}

it("protege o rascunho da sessão atual antes de montar a Chamada", async () => {
  const page = await novaPagina(390);
  try {
    const { avisaAoFechar, confirmacao, pedidosDeSaida } = await sairComRascunho(page);
    expect(avisaAoFechar).toBe(true);
    await verificarTela(confirmacao).toBeVisible();
    await confirmacao.getByRole("button", { name: "Continuar aqui" }).click();
    await verificarTela(confirmacao).not.toBeAttached();
    expect(pedidosDeSaida()).toBe(0);
  } finally {
    await page.close();
  }
});

it.each([
  ["de outra sessão", { sessao: "H" }],
  ["ilegível", { conteudo: "inválido" }],
  ["de turma excluída", { turma: "turma-excluida" }],
  ["de conta que perdeu o acesso à Chamada", { papel: "&consulta" }],
])("a cópia %s, que nenhuma tela recupera, não segura a saída", async (_caso, copia) => {
  const page = await novaPagina(390);
  try {
    const { avisaAoFechar, confirmacao, pedidosDeSaida } = await sairComRascunho(page, copia);
    expect(avisaAoFechar).toBe(false);
    await verificarTela.poll(pedidosDeSaida).toBe(1);
    await verificarTela(confirmacao).not.toBeAttached();
  } finally {
    await page.close();
  }
});

it("menu não monta destinos não visitados em segundo plano", async () => {
  const page = await novaPagina(390);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    // Executa o trabalho ocioso do primeiro carregamento antes da navegação.
    await page.addInitScript(() => {
      const agendar = window.requestIdleCallback;
      window.requestIdleCallback = (callback) => agendar(callback, { timeout: 1 });
    });
    await abrirRelatoriosDeTeste(page, "painel");
    const paineis = page.locator("[data-pager='principal'] > section");
    await verificarTela(page.getByRole("group", { name: "Painel", exact: true })).toBeVisible();
    await page.evaluate(
      () => new Promise<void>((resolver) => requestIdleCallback(() => resolver())),
    );
    const nav = await exporNavegacao(page);
    await verificarTela(paineis).toHaveCount(1, { timeout: 1500 });
    await opcaoGaveta(nav, "Chamada").press("Enter");
    await verificarTela(
      page.getByRole("heading", { name: "Chamada", exact: true, level: 1 }),
    ).toBeFocused();
    await verificarTela(paineis).toHaveCount(2);
  } finally {
    await page.close();
  }
});

it("explorar a folha não monta a Gestão nem abandona o Painel", async () => {
  const page = await novaPagina(390);
  try {
    await abrirRelatoriosDeTeste(page, "painel");
    const painel = page.locator('[data-pager="principal"] > section[aria-label="Painel"]');
    const gestao = page.locator('[data-pager="principal"] > section[aria-label="Gestão"]');
    const folha = await abrirFolhaMais(page);
    await verificarTela(fecharFolha(folha)).toBeFocused();
    await verificarTela(gestao).not.toBeAttached();
    await verificarTela(
      folha.getByRole("button", { name: "Séries", exact: true }),
    ).not.toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Escape");
    await verificarTela(menuMovel(page)).not.toBeAttached();
    await verificarTela(painel).toBeVisible();
    await verificarTela(gestao).not.toBeAttached();
    await verificarTela(gatilhoGaveta(page)).toBeFocused();
  } finally {
    await page.close();
  }
});

it("selecionar um destino fecha a folha e foca o destino", async () => {
  const page = await novaPagina(390);
  try {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await abrirRelatoriosDeTeste(page, "painel");
    const folha = await abrirFolhaMais(page);
    await verificarTela(fecharFolha(folha)).toBeFocused();
    await folha.getByRole("button", { name: "Horários", exact: true }).press("Enter");
    await verificarTela(menuMovel(page)).not.toBeAttached();
    await verificarTela(
      page.getByRole("heading", { name: "Horários", exact: true, level: 1 }),
    ).toBeFocused();
  } finally {
    await page.close();
  }
});

it("achados finais: confirma a troca com foco no destino, mas cancelamentos devolv975em ao gatilho", async () => {
  const page = await novaPagina(390);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const gravacoes = await abrir(page, "light");
    const justificativas = page.getByRole("region", { name: "Justificativas", exact: true });
    await justificativas.getByRole("button", { name: "Adicionar justificativa" }).click();
    await justificativas.getByLabel("Código", { exact: true }).fill("Ui");
    await justificativas.getByLabel("Rótulo", { exact: true }).fill("Rascunho teste");
    await justificativas.getByRole("button", { name: "Adicionar ao rascunho" }).click();
    const barra = await exporNavegacao(page);
    const aviso = page.getByRole("alertdialog", { name: "Há configurações não salvas" });
    const origem = page.getByRole("heading", { name: "Configurações", level: 1, exact: true });
    const destino = page.getByRole("heading", { name: "Chamada", level: 1, exact: true });
    const gatilho = barra.getByRole("button", { name: "Chamada", exact: true });
    for (const acao of ["Continuar aqui", "Escape", "Mudar de tela"]) {
      await gatilho.press("Enter");
      await verificarTela(aviso.getByRole("button", { name: "Continuar aqui" })).toBeFocused();
      if (acao === "Escape") await page.keyboard.press(acao);
      else await aviso.getByRole("button", { name: acao, exact: true }).press("Enter");
      await verificarTela(aviso).not.toBeAttached();
      if (acao !== "Mudar de tela") {
        await verificarTela(gatilho).toBeFocused();
        await verificarTela(origem).toBeVisible();
        await verificarTela(destino).toBeHidden();
      }
    }
    await verificarTela(destino).toBeFocused({ timeout: 2000 });
    await selecionarCategoriaConfiguracoes(page, "Escola", "Cadastros");
    await verificarTela(justificativas.getByText("Rascunho teste", { exact: true })).toBeVisible();
    expect(gravacoes).toEqual([]);
  } finally {
    await page.close();
  }
});

/** Tamanho, topo e recuo do ícone em um cartão da grade da folha Mais. */
const medirQuadro = (quadro: Locator) =>
  quadro.evaluate((no) => {
    const caixa = no.getBoundingClientRect();
    const icone = no.querySelector("[data-simbolo]")?.getBoundingClientRect();
    if (!icone) throw new Error("O quadro não tem ícone.");
    return {
      icone: icone.width,
      topo: Math.round(icone.top),
      largura: Math.round(caixa.width),
      recuo: Math.round(icone.x - caixa.x),
    };
  });

it("achados finais: alinha o link FrequenciBI aos outros itens da folha", async () => {
  const page = await novaPagina(320);
  try {
    await abrir(page, "light", false, undefined, null);
    const folha = await abrirFolhaMais(page);
    const bi = folha.getByRole("link", { name: "FrequenciBI, nova aba", exact: true });
    await verificarTela(bi).toHaveAttribute("href", "/bi");
    await verificarTela(bi).toHaveAttribute("target", "_blank");
    await verificarTela(bi).toHaveAttribute("rel", /noopener/);
    await folha.getByRole("radio", { name: "Grade", exact: true }).click();
    const vizinho = folha.getByRole("button", { name: "Por aluno", exact: true });
    // A folha sobe ao abrir: as duas medidas são refeitas até coincidirem com ela parada.
    await vi.waitFor(async () => {
      expect(await medirQuadro(bi)).toEqual(await medirQuadro(vizinho));
    }, 5_000);
    await page.setViewportSize({ width: 1440, height: 844 });
    await verificarTela(menuMovel(page)).not.toBeAttached();
    const rail = await exporNavegacao(page);
    await voltarAoMenuPrincipal(rail);
    const biRail = rail.getByRole("link", { name: "FrequenciBI, nova aba", exact: true });
    await verificarTela(biRail).toHaveAttribute("href", "/bi");
    await verificarTela(biRail).toHaveAttribute("target", "_blank");
    await verificarTela(biRail).toHaveAttribute("rel", "noopener");
  } finally {
    await page.close();
  }
});

it("folha Mais: alterna lista e grade, muda as colunas pelo teclado e lembra a escolha", async () => {
  const page = await novaPagina(390);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await abrir(page, "light", false, undefined, null);
    let folha = await abrirFolhaMais(page);
    const layout = () => folha.getByRole("radiogroup", { name: "Layout do menu", exact: true });
    const colunas = () => folha.getByRole("radiogroup", { name: "Colunas da grade", exact: true });
    const opcao = (grupo: Locator, name: string) => grupo.getByRole("radio", { name, exact: true });
    const secao = () => folha.getByRole("region", { name: "Gestão", exact: true });
    /** Posição de cada item da Gestão, para conferir fileiras, larguras e alinhamento. */
    const caixas = () =>
      secao()
        .getByRole("button")
        .evaluateAll((nos) =>
          nos.map((no) => {
            const { x, y, width } = no.getBoundingClientRect();
            return { x: Math.round(x), y: Math.round(y), largura: Math.round(width) };
          }),
        );
    const fileiras = async () => {
      const porTopo = new Map<number, number>();
      for (const { y } of await caixas()) porTopo.set(y, (porTopo.get(y) ?? 0) + 1);
      return [...porTopo.values()];
    };

    await verificarTela(opcao(layout(), "Lista")).toBeChecked();
    await verificarTela(colunas()).toHaveCount(0);
    await opcao(layout(), "Grade").click();
    await verificarTela(opcao(colunas(), "3")).toBeChecked();
    expect(await fileiras()).toEqual([3, 2]);
    const medidas = await caixas();
    const larguras = medidas.map(({ largura }) => largura);
    expect(Math.max(...larguras) - Math.min(...larguras)).toBeLessThanOrEqual(1);
    // A última fileira incompleta continua nas mesmas colunas da primeira.
    expect(medidas.slice(3).map(({ x }) => x)).toEqual(medidas.slice(0, 2).map(({ x }) => x));

    await opcao(colunas(), "3").press("ArrowLeft");
    await verificarTela(opcao(colunas(), "2")).toBeChecked();
    expect(await fileiras()).toEqual([2, 2, 1]);

    await opcao(layout(), "Lista").press("Space");
    await verificarTela(opcao(layout(), "Lista")).toBeChecked();
    await verificarTela(colunas()).toHaveCount(0);
    expect(await fileiras()).toEqual([1, 1, 1, 1, 1]);
    const series = secao().getByRole("button", { name: "Séries", exact: true });
    await verificarTela(series).toContainText("Anos de ensino");
    await verificarTela(series).toHaveAccessibleDescription("Anos de ensino");

    await page.reload();
    folha = await abrirFolhaMais(page);
    await verificarTela(opcao(layout(), "Lista")).toBeChecked();
    await opcao(layout(), "Grade").click();
    await verificarTela(opcao(colunas(), "2")).toBeChecked();
  } finally {
    await page.close();
  }
});

it.each(["bloqueado", "inválido"])(
  "folha Mais: abre no padrão com armazenamento %s e ainda aceita a troca",
  async (caso) => {
    const page = await novaPagina(320);
    try {
      await page.addInitScript((bloqueado) => {
        const chave = "frequenciapp:folha-mais";
        if (!bloqueado) return localStorage.setItem(chave, "{adulterado");
        for (const metodo of ["getItem", "setItem"] as const) {
          const original = Storage.prototype[metodo] as (...args: string[]) => string | null;
          Storage.prototype[metodo] = function (this: Storage, ...args: string[]) {
            if (args[0] === chave) throw new DOMException("bloqueado", "SecurityError");
            return original.apply(this, args);
          } as never;
        }
      }, caso === "bloqueado");
      await abrir(page, "light", false, undefined, null);
      const folha = await abrirFolhaMais(page);
      await verificarTela(folha.getByRole("radio", { name: "Lista", exact: true })).toBeChecked();
      await folha.getByRole("radio", { name: "Grade", exact: true }).click();
      await verificarTela(folha.getByRole("radio", { name: "3", exact: true })).toBeChecked();
      expect(await folha.evaluate((no) => no.scrollWidth <= no.clientWidth + 1)).toBe(true);
    } finally {
      await page.close();
    }
  },
);

it("revisão: folha mantém recuo e ícone nos cartões da grade", async () => {
  const page = await novaPagina(320);
  try {
    await abrir(page, "light", false, undefined, null);
    const folha = await abrirFolhaMais(page);
    const botao = folha.getByRole("button", { name: "Séries", exact: true });
    await folha.getByRole("radio", { name: "Grade", exact: true }).click();
    // Borda de 1, recuo de 8 e o ícone de 22 no centro da caixa de 40.
    expect(await medirQuadro(botao)).toMatchObject({ icone: 22, recuo: 18 });
  } finally {
    await page.close();
  }
});

it.each([
  ["folha", "reduce"],
  ["folha", "no-preference"],
  ["aviso", "reduce"],
  ["aviso", "no-preference"],
] as const)(
  "revisão: a saída de %s respeita a preferência %s e devolve o foco",
  async (alvo, preferencia) => {
    const page = await novaPagina(390);
    try {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await abrir(page, "light", false, undefined, alvo === "aviso" ? "Cadastros" : null);
      const gatilho = gatilhoGaveta(page);
      let botaoPainel: Locator = gatilho;
      let modal = page.getByRole("dialog", { name: "Mais", exact: true, includeHidden: true });
      if (alvo === "aviso") {
        const regiao = page.getByRole("region", { name: "Justificativas", exact: true });
        await regiao.getByRole("button", { name: "Adicionar justificativa" }).click();
        await regiao.getByLabel("Código", { exact: true }).fill("Ui");
        await regiao.getByLabel("Rótulo", { exact: true }).fill("Rascunho teste");
        await regiao.getByRole("button", { name: "Adicionar ao rascunho" }).click();
        const barra = await exporNavegacao(page);
        botaoPainel = barra.getByRole("button", { name: "Painel", exact: true });
        await botaoPainel.press("Enter");
        modal = page.getByRole("alertdialog", {
          name: "Há configurações não salvas",
          exact: true,
          includeHidden: true,
        });
        await verificarTela(modal.getByRole("button", { name: "Continuar aqui" })).toBeFocused();
      } else {
        const folha = await abrirFolhaMais(page);
        await verificarTela(fecharFolha(folha)).toBeFocused();
      }
      const agora = new Date("2026-03-10T12:00:00Z");
      await page.clock.install({ time: agora });
      await page.clock.pauseAt(new Date(agora.getTime() + 1000));
      const fundo = page.locator("main").first();
      await page.keyboard.press("Escape");
      await verificarTela(modal).toBeAttached();
      expect(await foraDoModal(fundo)).toBe(true);

      // A saída normal das duas superfícies leva 150 ms. O relógio fica pausado
      // para nenhuma espera do Playwright atravessar a fronteira de 32 ms.
      const janelaCurta = 32;
      const prazoNormal = 150;
      if (preferencia === "reduce") await page.emulateMedia({ reducedMotion: "reduce" });
      await page.clock.runFor(janelaCurta);
      if (preferencia === "no-preference") {
        expect(await modal.count()).toBe(1);
        expect(await foraDoModal(fundo)).toBe(true);
        expect(await modal.evaluate((no) => no.contains(document.activeElement))).toBe(true);
        await page.clock.runFor(prazoNormal - janelaCurta);
      }
      await verificarTela(modal).not.toBeAttached({ timeout: 1500 });
      await verificarTela(page.getByRole("main")).toBeVisible();
      expect(await foraDoModal(fundo)).toBe(false);
      await verificarTela(botaoPainel).toBeFocused();
      await gatilho.press("Enter");
      await page.clock.runFor(32);
      await verificarTela(menuMovel(page)).toBeVisible();
      await page.clock.runFor(500);
      await verificarTela(menuMovel(page)).toBeVisible();
    } finally {
      await page.close();
    }
  },
);

it("mantém o interruptor focado visível quando o primeiro rascunho mostra o rodapé", async () => {
  const page = await novaPagina(320, 480);
  try {
    const gravacoes = await abrir(page, "light");
    await selecionarCategoriaConfiguracoes(page, "Escola", "Geral");
    const recurso = page.getByRole("switch", { name: "Saídas e Entradas", exact: true });
    await recurso.focus();
    await recurso.evaluate((el) => {
      el.closest('section[aria-label="Gestão"]')?.scrollBy(
        0,
        el.getBoundingClientRect().bottom - (window.innerHeight - 12),
      );
    });
    const gatilho = await recurso.boundingBox();
    expect(gatilho && gatilho.y + gatilho.height).toBeGreaterThan(300);
    await page.keyboard.press("Space");
    const rodape = page.getByRole("region", { name: "Rascunho de configurações" });
    await verificarTela(rodape).toBeVisible();
    await verificarTela(recurso).toBeFocused();
    await verificarTela
      .poll(
        async () => {
          const controle = await recurso.boundingBox();
          const barra = await rodape.boundingBox();
          return (
            controle !== null &&
            barra !== null &&
            controle.y >= 0 &&
            controle.y + controle.height <= Math.min(480, barra.y)
          );
        },
        { timeout: 2000 },
      )
      .toBe(true);
    expect(gravacoes).toEqual([]);
  } finally {
    await page.close();
  }
});

it("mantém o aviso de cadastro acima do rodapé sem bloquear a revisão", async () => {
  const page = await novaPagina(320, 844);
  try {
    const gravacoes = await abrir(page, "light");
    const justificativas = page.getByRole("region", { name: "Justificativas", exact: true });
    await justificativas.getByRole("button", { name: "Adicionar justificativa" }).click();
    await justificativas.getByLabel("Código", { exact: true }).fill("Ui");
    await justificativas.getByLabel("Rótulo", { exact: true }).fill("Justificativa de teste");
    await justificativas.getByRole("button", { name: "Adicionar ao rascunho" }).click();

    const barra = barraRascunhoConfiguracoes(page);
    const aviso = page
      .getByRole("status")
      .filter({ hasText: "Justificativa adicionada ao rascunho" });
    await verificarTela(aviso).toBeVisible();
    await verificarTela
      .poll(
        async () => {
          const mensagem = await aviso.boundingBox();
          const rodape = await barra.boundingBox();
          return (
            mensagem !== null && rodape !== null && mensagem.y + mensagem.height + 7 <= rodape.y
          );
        },
        { timeout: 1500 },
      )
      .toBe(true);

    await acaoSalvarConfiguracoes(page).click();
    await verificarTela(
      page.getByRole("alertdialog", { name: "Salvar configurações?" }),
    ).toBeVisible();
    expect(gravacoes).toEqual([]);
  } finally {
    await page.close();
  }
});

it.each([320, 390])(
  "mantém o nome da tela inteiro na barra do topo da Chamada móvel com rascunho em %i px",
  async (largura) => {
    const page = await novaPagina(largura);
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("**/api/**", (rota) => {
        const { pathname } = new URL(rota.request().url());
        if (pathname === "/api/configuracoes/completo") return rota.fulfill({ json: completo });
        if (pathname === "/api/frequencias" && rota.request().method() === "GET") {
          return rota.fulfill({ json: { frequencias: [] } });
        }
        return rota.fulfill({ status: 503, json: { error: "Indisponível no teste" } });
      });
      await page.goto(`${url}?visao=chamada&alunos-chamada`);
      const aluno = page.getByRole("button", { name: /^Aluno Chamada:.*marcar falta/ });
      await aluno.waitFor();
      await aluno.click();
      await verificarTela(
        page.getByRole("button", { name: "Descartar", exact: true }),
      ).toBeVisible();
      const nome = page.getByRole("banner").getByText("Chamada", { exact: true });
      await verificarTela(nome).toBeVisible();
      const medidas = await nome.evaluate((elemento) => ({
        scrollWidth: elemento.scrollWidth,
        clientWidth: elemento.clientWidth,
      }));
      expect(medidas.scrollWidth).toBeLessThanOrEqual(medidas.clientWidth);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(largura);
      await verificarTela(
        page.getByRole("banner").getByRole("button", { name: "Atualizar tela" }),
      ).toBeVisible();
    } finally {
      await page.close();
    }
  },
);

it("oculta Provas na navegação e mostra a área depois de ligar o recurso", async () => {
  const page = await novaPagina(1280, 800);
  try {
    await page.route("**/api/**", async (rota) => {
      const { pathname } = new URL(rota.request().url());
      const metodo = rota.request().method();
      if (pathname === "/api/configuracoes/completo" && metodo === "GET") {
        return rota.fulfill({ json: completo });
      }
      if (pathname === "/api/configuracoes/lote" && metodo === "POST") {
        const desejado = rota.request().postDataJSON().desejado;
        expect(desejado.configuracoes.provasNaNavegacao).toBe(true);
        return rota.fulfill({
          json: {
            completo: {
              ...completo,
              configuracoes: { ...completo.configuracoes, provasNaNavegacao: true },
            },
            segredosBi: [],
          },
        });
      }
      return rota.fulfill({ status: 503, json: { error: "Indisponível no teste" } });
    });
    await page.goto(`${url}?visao=painel`);
    const nav = page.getByRole("navigation", { name: "Seções do aplicativo", exact: true });
    await verificarTela(nav.getByRole("button", { name: "Relatórios", exact: true })).toBeVisible();
    await verificarTela(nav.getByRole("button", { name: "Provas", exact: true })).toHaveCount(0);

    await selecionarCategoriaConfiguracoes(page, "Escola", "Geral");
    const interruptor = page.getByRole("switch", { name: "Provas na navegação", exact: true });
    await verificarTela(interruptor).not.toBeChecked();
    await verificarTela(interruptor).toHaveAccessibleDescription("Área oculta");
    await interruptor.click();
    await verificarTela(interruptor).toBeChecked();
    await verificarTela(interruptor).toHaveAccessibleDescription("Área disponível");

    const rodape = page.getByRole("region", { name: "Rascunho de configurações", exact: true });
    await acaoSalvarConfiguracoes(page).click();
    const revisao = page.getByRole("alertdialog", { name: "Salvar configurações?", exact: true });
    await verificarTela(revisao).toContainText("provas ligadas");
    await revisao.getByRole("button", { name: "Salvar configurações", exact: true }).click();
    await verificarTela(rodape).toBeHidden();

    await voltarAoMenuPrincipal(nav);
    const provas = nav.getByRole("button", { name: "Provas", exact: true });
    await verificarTela(provas).toBeVisible();
    const secoes = await nav.getByRole("button").allTextContents();
    expect(secoes.indexOf("Provas")).toBeGreaterThan(secoes.indexOf("Horários"));
    expect(secoes.indexOf("Provas")).toBeLessThan(secoes.indexOf("Relatórios"));
  } finally {
    await page.close();
  }
});

it("a consulta só mostra Provas na folha Mais quando o recurso está ligado", async () => {
  const page = await novaPagina(390, 844);
  try {
    await page.route("**/api/**", (rota) =>
      rota.fulfill({ status: 503, json: { error: "Indisponível no teste" } }),
    );
    await page.goto(`${url}?consulta`);
    const barra = await exporNavegacao(page);
    await verificarTela(barra.getByRole("button", { name: "Painel", exact: true })).toBeVisible();
    await verificarTela(
      barra.getByRole("button", { name: "Relatórios", exact: true }),
    ).toBeVisible();
    let folha = await abrirFolhaMais(page);
    await verificarTela(folha.getByRole("button", { name: "Grade", exact: true })).toBeVisible();
    await verificarTela(folha.getByRole("button", { name: "Provas", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await verificarTela(menuMovel(page)).toBeHidden();
    await page.goto(`${url}?consulta&provas`);
    folha = await abrirFolhaMais(page);
    await verificarTela(folha.getByRole("button", { name: "Provas", exact: true })).toBeVisible();
  } finally {
    await page.close();
  }
});

async function abrirAlmoco(page: Page) {
  await selecionarCategoriaConfiguracoes(page, "Horários", "Almoço");
  await page
    .locator('[data-secao="config-ordem-almoco"]')
    .getByRole("button", { name: /Ordem do almoço/ })
    .click();
}
async function conferirPerigo(botao: Locator) {
  await expect
    .poll(() =>
      botao.evaluate((el) => {
        const amostra = document.createElement("span");
        amostra.style.color = "var(--template-palette-falta-main)";
        el.appendChild(amostra);
        const resultado = getComputedStyle(el).color === getComputedStyle(amostra).color;
        amostra.remove();
        return resultado;
      }),
    )
    .toBe(true);
}
async function conferirFoco(botao: Locator) {
  await botao.page().keyboard.press("Tab");
  await botao.focus();
  expect(await botao.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
  expect(
    await botao.evaluate((el) => {
      const estilo = getComputedStyle(el);
      return estilo.outlineStyle !== "none" || estilo.boxShadow !== "none";
    }),
  ).toBe(true);
}
async function conferirAcao(botao: Locator) {
  await botao.page().mouse.move(0, 0);
  await botao.waitFor({ state: "visible" });
  await expect
    .poll(() => botao.evaluate((el) => getComputedStyle(el).backgroundColor))
    .toBe("rgba(0, 0, 0, 0)");
  const caixa = await botao.boundingBox();
  expect(caixa?.width).toBeGreaterThanOrEqual(TOKENS_LAYOUT.controle.pequeno);
  expect(caixa?.height).toBeGreaterThanOrEqual(TOKENS_LAYOUT.controle.pequeno);
  const toque = await medirAreaToque(botao);
  expect(toque.width).toBeGreaterThanOrEqual(48);
  expect(toque.height).toBeGreaterThanOrEqual(48);
}
for (const tema of ["light", "dark"] as const) {
  it(`ações repetidas dos cadastros são transparentes em ${tema}`, async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 900 },
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    try {
      await abrir(page, tema);
      for (const nome of [
        "Editar rótulo de At",
        "Excluir At",
        "Editar rótulo de Jx",
        "Excluir Jx",
        "Editar rótulo de lx",
        "Excluir lx",
        "Editar rótulo de ly",
        "Excluir ly",
      ]) {
        await conferirAcao(page.getByRole("button", { name: nome, exact: true }));
      }
      await conferirPerigo(page.getByRole("button", { name: "Excluir At", exact: true }));
      await conferirPerigo(page.getByRole("button", { name: "Excluir lx", exact: true }));
      await conferirFoco(page.getByRole("button", { name: "Editar rótulo de At", exact: true }));
      expect(await page.getByRole("switch", { name: "Desativar At" }).isChecked()).toBe(true);
      expect(await page.getByRole("switch", { name: "Reativar Jx" }).isChecked()).toBe(false);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.mouse.move(0, 0);
      await conferirAcao(page.getByRole("button", { name: "Editar rótulo de At", exact: true }));
      await conferirAcao(page.getByRole("button", { name: "Excluir lx", exact: true }));
    } finally {
      await page.close();
    }
  });
  it(`ações repetidas da ordem do almoço são transparentes em ${tema}`, async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 900 },
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    try {
      await abrir(page, tema);
      await abrirAlmoco(page);
      for (const nome of [
        "Subir 1º ano A",
        "Descer 1º ano A",
        "Tirar 1º ano A da ordem",
        "Limpar horário de 1º ano A",
        "Subir 1º ano B",
        "Descer 1º ano B",
        "Tirar 1º ano B da ordem",
      ])
        await conferirAcao(page.getByRole("button", { name: nome, exact: true }));
      expect(await page.getByRole("button", { name: "Subir 1º ano A" }).isDisabled()).toBe(true);
      expect(await page.getByRole("button", { name: "Descer 1º ano B" }).isDisabled()).toBe(true);
      await conferirPerigo(page.getByRole("button", { name: "Tirar 1º ano A da ordem" }));
      await conferirFoco(page.getByRole("button", { name: "Descer 1º ano A" }));
      if (process.env.CAPTURAS_CONFIG) {
        await page.screenshot({ path: path.join(tmpdir(), `config-almoco-${tema}.png`) });
      }
      const mover = page.getByRole("button", { name: "Descer 1º ano A" });
      await mover.hover();
      await expect
        .poll(() => mover.evaluate((el) => getComputedStyle(el).backgroundColor))
        .not.toBe("rgba(0, 0, 0, 0)");
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.mouse.move(0, 0);
      await conferirAcao(mover);
      await conferirAcao(page.getByRole("button", { name: "Limpar horário de 1º ano A" }));
    } finally {
      await page.close();
    }
  });
}

async function tocarEnquantoAvisoVisivel(botao: Locator, aviso: Locator) {
  await verificarTela(aviso).toBeVisible();
  const mensagem = await aviso.evaluateHandle((no) => no);
  try {
    const amostra = await botao.evaluateHandle((alvo, avisoAtual) => {
      const registro = {
        toque: null as { real: boolean; noAlvo: boolean; avisoVisivel: boolean } | null,
      };
      document.addEventListener(
        "touchend",
        (evento) => {
          const caixa = avisoAtual.getBoundingClientRect();
          let visivel = avisoAtual.isConnected;
          for (let no: Element | null = avisoAtual; visivel && no; no = no.parentElement) {
            const estilo = getComputedStyle(no);
            visivel = estilo.visibility === "visible" && Number(estilo.opacity) > 0;
          }
          registro.toque = {
            real: evento.isTrusted,
            noAlvo: evento.target instanceof Node && alvo.contains(evento.target),
            avisoVisivel:
              visivel &&
              caixa.width > 0 &&
              caixa.height > 0 &&
              caixa.right > 0 &&
              caixa.bottom > 0 &&
              caixa.left < innerWidth &&
              caixa.top < innerHeight,
          };
        },
        { capture: true, once: true },
      );
      return registro;
    }, mensagem);
    try {
      // Sem forçar a ação: o log do Playwright identifica quem intercepta o toque.
      await botao.tap({ timeout: 1500 });
      expect(await amostra.jsonValue()).toEqual({
        toque: { real: true, noAlvo: true, avisoVisivel: true },
      });
    } finally {
      await amostra.dispose();
    }
  } finally {
    await mensagem.dispose();
  }
}

for (const tema of ["light", "dark"] as const) {
  it.each(["teclado", "toque"] as const)(
    `edição, alternância e confirmações preservadas em ${tema} por %s`,
    { timeout: 180_000 },
    async (entrada) => {
      const page = await browser.newPage({
        viewport: { width: 390, height: 900 },
        hasTouch: entrada === "toque",
        reducedMotion: "reduce",
        serviceWorkers: "block",
      });
      try {
        const gravacoes = await abrir(page, tema);
        const acionar = async (botao: Locator, textoDoAviso: string, tecla = "Enter") => {
          if (entrada === "teclado") {
            await botao.press(tecla);
            return;
          }
          const aviso = page.getByRole("status").filter({ hasText: textoDoAviso });
          await tocarEnquantoAvisoVisivel(botao, aviso);
        };
        for (const codigo of ["At", "lx"]) {
          const editar = page.getByRole("button", {
            name: `Editar rótulo de ${codigo}`,
            exact: true,
          });
          await conferirFoco(editar);
          await page.keyboard.press("Enter");
          const campo = page.getByRole("textbox", { name: `Rótulo de ${codigo}` });
          const salvar = page.getByRole("button", {
            name: `Aplicar rótulo de ${codigo} ao rascunho`,
          });
          const cancelar = page.getByRole("button", { name: `Cancelar edição de ${codigo}` });
          await campo.fill("x");
          expect(await salvar.isDisabled()).toBe(true);
          await cancelar.focus();
          await page.keyboard.press("Enter");
          await editar.focus();
          await page.keyboard.press("Enter");
          await campo.fill(`Novo rótulo ${codigo}`);
          await salvar.focus();
          await page.keyboard.press("Enter");
          expect(await page.getByText(`Novo rótulo ${codigo}`, { exact: true }).isVisible()).toBe(
            true,
          );
          const excluir = page.getByRole("button", { name: `Excluir ${codigo}`, exact: true });
          const aviso =
            codigo === "At"
              ? "Justificativa atualizada no rascunho."
              : "Responsável atualizado no rascunho.";
          const dialogo = page.getByRole("alertdialog");
          const confirmar = async (nome: string) => {
            await acionar(dialogo.getByRole("button", { name: nome, exact: true }), aviso);
            await verificarTela(dialogo).not.toBeAttached();
          };
          await acionar(excluir, aviso);
          await confirmar("Cancelar");
          await verificarTela(
            page.getByText(`Novo rótulo ${codigo}`, { exact: true }),
          ).toBeVisible();
          await acionar(excluir, aviso);
          await confirmar("Excluir");
          await verificarTela(page.getByText(`Novo rótulo ${codigo}`, { exact: true })).toHaveCount(
            0,
          );
        }
        const reativar = page.getByRole("switch", { name: "Reativar Jx" });
        await acionar(reativar, "Responsável removido do rascunho.", "Space");
        await expect
          .poll(() => page.getByRole("switch", { name: "Desativar Jx" }).isChecked())
          .toBe(true);
        expect(gravacoes).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );
  it(`ordem, limpeza, remoção e cópia continuam funcionando em ${tema}`, async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 900 },
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    try {
      const gravacoes = await abrir(page, tema);
      await abrirAlmoco(page);
      await page.getByRole("button", { name: "Limpar horário de 1º ano A" }).click();
      expect(await page.getByRole("button", { name: "Limpar horário de 1º ano A" }).count()).toBe(
        0,
      );
      const ordem = page.getByRole("list", { name: "Ordem do almoço de Segunda-feira" });
      await page.getByRole("button", { name: "Descer 1º ano A" }).click();
      expect(await ordem.locator("li").first().innerText()).toContain("1º ano B");
      await page.getByRole("button", { name: "Subir 1º ano A" }).click();
      expect(await ordem.locator("li").first().innerText()).toContain("1º ano A");
      await page.getByRole("button", { name: "Copiar para os outros dias" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar" }).click();
      await page.getByRole("button", { name: "Copiar para os outros dias" }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Copiar", exact: true })
        .click();
      await page.getByRole("button", { name: "Tirar 1º ano B da ordem" }).click();
      expect(await page.getByRole("button", { name: "Tirar 1º ano B da ordem" }).count()).toBe(0);
      expect(gravacoes).toEqual([]);
    } finally {
      await page.close();
    }
  });
}

it("configura os botões da barra inferior por classe e atualiza a barra e a folha Mais no celular", async () => {
  const page = await novaPagina(390, 844);
  try {
    await page.route("**/api/**", async (rota) => {
      const { pathname } = new URL(rota.request().url());
      const metodo = rota.request().method();
      if (pathname === "/api/configuracoes/completo" && metodo === "GET") {
        return rota.fulfill({ json: completo });
      }
      if (pathname === "/api/configuracoes/lote" && metodo === "POST") {
        const desejado = rota.request().postDataJSON().desejado;
        expect(desejado.configuracoes.barraInferior.ADMIN).toEqual([
          "gestao",
          "chamada",
          "chamada-parcial",
          "saidas",
        ]);
        return rota.fulfill({
          json: {
            completo: {
              ...completo,
              configuracoes: {
                ...completo.configuracoes,
                barraInferior: desejado.configuracoes.barraInferior,
              },
            },
            segredosBi: [],
          },
        });
      }
      return rota.fulfill({ status: 503, json: { error: "Indisponível no teste" } });
    });

    await page.goto(`${url}?visao=painel`);
    const barra = page.getByRole("navigation", { name: "Navegação principal", exact: true });
    await verificarTela(barra.getByRole("button", { name: "Painel", exact: true })).toBeVisible();

    await selecionarCategoriaConfiguracoes(page, "Escola", "Geral");
    const secao = page.locator('[data-secao="config-barra-inferior"]');
    await secao.getByRole("button", { name: /Barra inferior/ }).click();

    await secao
      .getByRole("checkbox", { name: "Exibir Painel na barra inferior de Administração" })
      .uncheck();
    await secao
      .getByRole("checkbox", { name: "Exibir Gestão na barra inferior de Administração" })
      .check();
    await secao
      .getByRole("checkbox", {
        name: "Exibir Saídas e Entradas na barra inferior de Administração",
      })
      .check();
    await verificarTela(secao.getByText("4 de 4 selecionados")).toBeVisible();
    await verificarTela(
      secao.getByRole("checkbox", { name: "Exibir Horários na barra inferior de Administração" }),
    ).toBeDisabled();

    await secao.getByRole("button", { name: "Subir Gestão", exact: true }).click();
    await secao.getByRole("button", { name: "Subir Gestão", exact: true }).click();
    const selecionados = secao.getByRole("list", {
      name: "Botões selecionados para Administração",
    });
    expect(await selecionados.locator("li").first().innerText()).toContain("Gestão");

    await acaoSalvarConfiguracoes(page).click();
    const revisao = page.getByRole("alertdialog", { name: "Salvar configurações?", exact: true });
    await verificarTela(revisao).toContainText("barra inferior (Administração)");
    await revisao.getByRole("button", { name: "Salvar configurações", exact: true }).click();
    await verificarTela(
      page.getByRole("region", { name: "Rascunho de configurações", exact: true }),
    ).toBeHidden();

    const rotulosBarra = await barra
      .getByRole("button")
      .evaluateAll((elementos) => elementos.map((elemento) => elemento.getAttribute("aria-label")));
    expect(rotulosBarra).toEqual([
      "Gestão",
      "Chamada",
      "Chamada Parcial",
      "Saídas e Entradas",
      expect.stringMatching(/^Mais/),
    ]);

    const folha = await abrirFolhaMais(page);
    await verificarTela(folha.getByRole("button", { name: "Painel", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await verificarTela(menuMovel(page)).toBeHidden();

    await page.setViewportSize({ width: 320, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  } finally {
    await page.close();
  }
});
