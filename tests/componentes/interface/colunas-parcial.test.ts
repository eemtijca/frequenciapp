// Confere a geometria da tabela no desktop, dos cartões no celular e a adaptação pelo conteúdo.
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { chromium, type Browser } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { RegistroPersonalizado } from "@/domain/frequencia-personalizada";

const requireVitest = createRequire(import.meta.url);
const caminho = requireVitest.resolve("vite", {
  paths: [path.dirname(requireVitest.resolve("vitest/package.json"))],
});
const { createServer } = await import(pathToFileURL(caminho).href);
let servidor: Awaited<ReturnType<typeof createServer>>;
let navegador: Browser;
let url: string;
let cache: string;

const LARGURA_TABELA = 768;
const LARGURA_PAINEL = 576;
const LARGURA_PAINEL_COMPLETO = 900;

beforeAll(async () => {
  cache = mkdtempSync(path.join(tmpdir(), "frequenciapp-colunas-"));
  servidor = await createServer({
    configFile: false,
    cacheDir: cache,
    define: { "process.env": "{}" },
    esbuild: { jsx: "automatic" },
    resolve: { alias: { "@": path.resolve("src") } },
    server: { port: 0, hmr: false, watch: { ignored: ["**/*"] } },
  });
  await servidor.listen();
  const endereco = servidor.httpServer?.address();
  if (!endereco || typeof endereco === "string") throw new Error("Servidor indisponível");
  url = `http://localhost:${endereco.port}/tests/componentes/interface/colunas-parcial.html`;
  navegador = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await navegador?.close();
  await servidor?.close();
  if (cache) rmSync(cache, { recursive: true, force: true });
});

it("mantém nome longo e ação acessíveis na rolagem da tabela", async () => {
  const page = await navegador.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.route("**/api/**", (route) => {
      const caminho = new URL(route.request().url()).pathname;
      if (route.request().method() !== "GET") return route.abort();
      if (caminho === "/api/frequencias-personalizadas")
        return route.fulfill({ json: { registros: [], feriado: null } });
      if (caminho === "/api/planilha-parcial/estado")
        return route.fulfill({ json: { podeEnviar: false, planilhaNome: null } });
      if (caminho === "/api/configuracoes/justificativas")
        return route.fulfill({ json: { justificativas: [] } });
      return route.abort();
    });
    await page.goto(`${url}?nome-longo`);
    const tabela = page.getByRole("table");
    const nome = "W".repeat(100);
    const cabecalho = tabela.getByRole("rowheader", { name: nome, exact: true });
    await cabecalho.waitFor();
    const espaco = await cabecalho.evaluate((celula) => {
      const tabela = celula.closest("table");
      const contenedor = tabela?.parentElement;
      if (!tabela || !contenedor) throw new Error("Tabela sem área de rolagem");
      const antes = celula.getBoundingClientRect();
      tabela.style.minWidth = `${contenedor.clientWidth + 240}px`;
      contenedor.scrollLeft = contenedor.scrollWidth - contenedor.clientWidth;
      const depois = celula.getBoundingClientRect();
      return {
        espacoLivre: contenedor.clientWidth - depois.width,
        deslocamentoNome: depois.left - antes.left,
        rolagem: contenedor.scrollLeft,
      };
    });
    expect(espaco.espacoLivre).toBeGreaterThanOrEqual(208);
    expect(espaco.deslocamentoNome).toBe(0);
    expect(espaco.rolagem).toBeGreaterThan(0);
    await tabela.getByRole("button", { name: `Registrar frequência parcial de ${nome}` }).click();
    const dialogo = page.getByRole("dialog", { name: "Registrar frequência parcial" });
    await dialogo.getByRole("button", { name: "Cancelar" }).click();
    await dialogo.waitFor({ state: "hidden" });
  } finally {
    await page.close();
  }
});

for (const { width, layout } of [
  { width: 1440, layout: "tabela" },
  { width: 390, layout: "cartoes" },
]) {
  it(`edita e confirma remoção pelo menu da Parcial em ${layout}`, async () => {
    const toque = layout === "cartoes";
    const page = await navegador.newPage({ viewport: { width, height: 850 }, hasTouch: toque });
    try {
      const pedidosDeRemocao: unknown[] = [];
      let removido = false;
      const base = {
        dia: "2026-10-27",
        turmaId: "turma",
        turmaNome: "1º ano A",
        registradoSeduc: false,
        registradoSeducEm: null,
        registradoSeducPorNome: null,
        revisao: 3,
        criadoEm: "2026-10-27T12:00:00Z",
        atualizadoEm: "2026-10-27T12:00:00Z",
      };
      const registros: RegistroPersonalizado[] = [
        {
          ...base,
          tipo: "CHAMADA",
          id: "registro-diario",
          alunoId: "aluno-0",
          alunoNome: "Aluno Presente",
          marca: "P",
          descricao: "Presente",
          justificativas: [],
          revisaoSeduc: 1,
        },
        {
          ...base,
          tipo: "SAIDA",
          id: "registro-saida",
          alunoId: "aluno-1",
          alunoNome: "Aluno Justificado",
          aulas: [1],
          horario: "08:00",
          observacao: null,
          aulasConferiveis: true,
          assinatura: "assinatura-sintetica",
          revisaoSeduc: 1,
        },
        {
          ...base,
          tipo: "AULAS",
          id: "registro-parcial",
          alunoId: "aluno-2",
          alunoNome: "Aluno Parcial",
          turno: null,
          aulas: [1, 2],
          observacao: null,
        },
      ];
      await page.route("**/api/**", async (route) => {
        const pedido = route.request();
        const caminho = new URL(pedido.url()).pathname;
        if (
          caminho === "/api/frequencias-parciais/registro-parcial" &&
          pedido.method() === "DELETE"
        ) {
          pedidosDeRemocao.push(pedido.postDataJSON());
          removido = true;
          return route.fulfill({ json: { revisarChamada: null } });
        }
        if (pedido.method() !== "GET") return route.abort();
        if (caminho === "/api/frequencias-personalizadas")
          return route.fulfill({
            json: { registros: removido ? registros.slice(0, 2) : registros },
          });
        if (caminho === "/api/planilha-parcial/estado")
          return route.fulfill({ json: { podeEnviar: false, planilhaNome: null } });
        if (caminho === "/api/configuracoes/justificativas")
          return route.fulfill({ json: { justificativas: [] } });
        return route.abort();
      });

      await page.goto(url);
      const secao = page.getByTestId("chamada-parcial");
      await expect.poll(() => secao.getAttribute("data-layout")).toBe(layout);
      const linha = secao.getByTestId("parcial-aluno-aluno-2");
      const gatilho = linha.getByRole("button", { name: "Ações de Aluno Parcial", exact: true });
      const menu = page.getByRole("menu", { name: "Ações de Aluno Parcial", exact: true });
      const seduc = linha.getByRole("switch", { name: "Registro na Seduc: Aluno Parcial" });
      await seduc.waitFor();
      expect(await gatilho.count()).toBe(1);
      expect(await linha.getByRole("button").count()).toBe(1);
      expect(await seduc.isEnabled()).toBe(true);
      expect(await menu.count()).toBe(0);

      const abrirMenu = async () => {
        if (toque) await gatilho.tap();
        else await gatilho.press("Enter");
        await menu.waitFor();
      };
      await abrirMenu();
      const editar = menu.getByRole("menuitem", { name: "Editar", exact: true });
      const remover = menu.getByRole("menuitem", { name: "Remover", exact: true });
      expect(await menu.getByRole("menuitem").count()).toBe(2);
      expect(await editar.isEnabled()).toBe(true);
      expect(await remover.isEnabled()).toBe(true);
      if (toque) await editar.tap();
      else await editar.press("Enter");
      const editor = page.getByRole("dialog", { name: "Editar frequência parcial", exact: true });
      await editor.waitFor();
      expect(await editor.locator("#parcial-aluno").textContent()).toBe("Aluno Parcial");
      await editor.getByRole("button", { name: "Cancelar", exact: true }).click();
      await editor.waitFor({ state: "hidden" });
      await expect
        .poll(() => gatilho.evaluate((botao) => botao === document.activeElement))
        .toBe(true);

      const confirmarRemocao = page.getByRole("alertdialog", {
        name: "Remover a frequência parcial?",
      });
      const cancelar = confirmarRemocao.getByRole("button", { name: "Cancelar", exact: true });
      await abrirMenu();
      if (toque) await remover.tap();
      else await remover.press("Enter");
      await cancelar.waitFor();
      expect(await cancelar.evaluate((botao) => botao === document.activeElement)).toBe(true);
      expect(await confirmarRemocao.textContent()).toContain("O registro de Aluno Parcial");
      expect(pedidosDeRemocao).toEqual([]);
      await cancelar.click();
      await confirmarRemocao.waitFor({ state: "hidden" });
      await expect
        .poll(() => gatilho.evaluate((botao) => botao === document.activeElement))
        .toBe(true);
      expect(pedidosDeRemocao).toEqual([]);

      await abrirMenu();
      await remover.click();
      await confirmarRemocao.getByRole("button", { name: "Remover", exact: true }).click();
      await confirmarRemocao.waitFor({ state: "hidden" });
      await linha
        .getByRole("button", { name: "Registrar frequência parcial de Aluno Parcial" })
        .waitFor();
      expect(pedidosDeRemocao).toEqual([{ revisao: 3 }]);
      expect(await seduc.count()).toBe(0);
      expect(await gatilho.count()).toBe(0);
      const alunos = secao.getByRole("region", { name: "Alunos da chamada parcial" });
      await expect
        .poll(() => alunos.evaluate((regiao) => regiao === document.activeElement))
        .toBe(true);

      for (const nome of ["Aluno Presente", "Aluno Justificado"]) {
        expect(
          await secao.getByRole("button", { name: `Ações de ${nome}`, exact: true }).count(),
        ).toBe(0);
        expect(
          await secao
            .getByRole("button", { name: `Editar frequência parcial de ${nome}`, exact: true })
            .isEnabled(),
        ).toBe(true);
      }
    } finally {
      await page.close();
    }
  });
}

for (const { width, fonte, coluna } of [
  ...[320, 390, 768, 1024, 1100, 1200, 1440].flatMap((width) =>
    [16, 20].map((fonte) => ({ width, fonte, coluna: 0 })),
  ),
  ...[16, 20].flatMap((fonte) => [480, 768, 964].map((coluna) => ({ width: 1440, fonte, coluna }))),
]) {
  it(`alinha a Chamada Parcial a ${width}px, fonte ${fonte}px, coluna ${coluna || "inteira"}`, async () => {
    const falhas: string[] = [];
    for (const tema of ["light", "dark"] as const) {
      const page = await navegador.newPage({ viewport: { width, height: 900 } });
      try {
        await page.emulateMedia({ colorScheme: tema });

        const confirmacoes: unknown[] = [];
        await page.route("**/api/**", async (route) => {
          const pedido = route.request();
          const endereco = new URL(pedido.url());
          if (endereco.pathname === "/api/frequencias/seduc" && pedido.method() === "POST") {
            const dados: unknown = pedido.postDataJSON();
            confirmacoes.push(dados);
            return route.fulfill({
              json: {
                confirmacao: {
                  registradoSeduc: true,
                  registradoSeducEm: null,
                  registradoSeducPorNome: null,
                  revisaoSeduc: 2,
                },
              },
            });
          }
          if (pedido.method() !== "GET") return route.abort();
          if (endereco.pathname === "/api/planilha-parcial/estado")
            return route.fulfill({ json: { podeEnviar: false, planilhaNome: null } });
          if (endereco.pathname === "/api/frequencias-personalizadas") {
            const base = {
              dia: "2026-10-27",
              turmaId: "turma",
              turmaNome: "1º ano A",
              registradoSeduc: false,
              registradoSeducEm: null,
              registradoSeducPorNome: null,
              revisao: 1,
              criadoEm: "2026-10-27T12:00:00Z",
              atualizadoEm: "2026-10-27T12:00:00Z",
            };
            return route.fulfill({
              json: {
                registros: [
                  {
                    ...base,
                    tipo: "CHAMADA",
                    id: "registro-0",
                    alunoId: "aluno-0",
                    alunoNome: "Aluno Presente",
                    marca: "P",
                    descricao: "Presente",
                    justificativas: [],
                    revisaoSeduc: 1,
                  },
                  {
                    ...base,
                    tipo: "CHAMADA",
                    id: "registro-1",
                    alunoId: "aluno-1",
                    alunoNome: "Aluno Justificado",
                    marca: "FJ",
                    descricao: "Doente",
                    justificativas: ["Doente"],
                    revisaoSeduc: 1,
                  },
                  {
                    ...base,
                    tipo: "AULAS",
                    id: "registro-2",
                    alunoId: "aluno-2",
                    alunoNome: "Aluno Parcial",
                    turno: null,
                    aulas: [1, 2],
                    observacao: null,
                  },
                ],
                feriado: null,
              },
            });
          }
          return route.abort();
        });
        await page.goto(url);
        await page.evaluate(
          ({ larguraMaxima, fonte }) => {
            document.documentElement.style.fontSize = `${fonte}px`;
            const conteudo = document.querySelector<HTMLElement>(
              '[data-testid="conteudo-fixture"]',
            );
            if (larguraMaxima && conteudo) conteudo.style.maxWidth = `${larguraMaxima}px`;
          },
          { larguraMaxima: coluna, fonte },
        );
        await page.getByRole("switch", { name: "Registro na Seduc: Aluno Justificado" }).waitFor();
        expect(await page.getByRole("switch", { name: /Registro na Seduc: Aluno/ }).count()).toBe(
          2,
        );
        const acoesParcial = page.getByRole("button", {
          name: "Ações de Aluno Parcial",
          exact: true,
        });
        expect(await acoesParcial.count()).toBe(1);
        await page.evaluate(() => document.fonts.ready);

        const secao = page.getByTestId("chamada-parcial");
        const medidas = await secao.evaluate((no) => {
          const largura = no.getBoundingClientRect().width;
          const layout = no.getAttribute("data-layout");
          return { largura, layout };
        });
        const esperado = medidas.largura >= LARGURA_TABELA ? "tabela" : "cartoes";
        await expect.poll(async () => secao.getAttribute("data-layout")).toBe(esperado);
        expect(medidas.largura).toBeGreaterThan(0);

        const erros = await page.evaluate(
          ({ larguraTabela, larguraPainel, larguraPainelCompleto }) => {
            const erros: string[] = [];
            const no = document.querySelector('[data-testid="chamada-parcial"]');
            if (!(no instanceof HTMLElement)) return ["Seção ausente"];
            const largura = no.getBoundingClientRect().width;
            const caixa = (elemento: Element) => elemento.getBoundingClientRect();
            const dentro = (a: DOMRect, b: DOMRect) =>
              a.left >= b.left - 1 &&
              a.right <= b.right + 1 &&
              a.top >= b.top - 1 &&
              a.bottom <= b.bottom + 1;
            const colidem = (a: DOMRect, b: DOMRect) =>
              a.left < b.right - 1 &&
              a.right > b.left + 1 &&
              a.top < b.bottom - 1 &&
              a.bottom > b.top + 1;

            const turma = document.querySelector("#parcial-turma");
            const data = document.querySelector("#dia-chamada-parcial");
            const busca = document.querySelector("#parcial-busca");
            const filtro = document.querySelector("#parcial-filtro");
            const campo = (elemento: Element | null) =>
              elemento?.closest(".MuiFormControl-root") ?? null;
            const painelTurma = campo(turma);
            const painelData = campo(data);
            const painelBusca = campo(busca) ?? busca?.closest(".MuiTextField-root") ?? null;
            const painelFiltro = campo(filtro);
            if (!turma || !data || !busca || !filtro || !painelTurma || !painelData)
              return ["Controles da chamada parcial ausentes"];
            if (!painelBusca || !painelFiltro) return ["Busca ou filtro ausentes"];

            const painel = no.querySelector('[aria-label="Filtros da chamada parcial"]');
            if (!painel) return ["Painel de filtros ausente"];
            const turmaCaixa = caixa(painelTurma);
            const dataCaixa = caixa(painelData);
            const buscaCaixa = caixa(painelBusca);
            const filtroCaixa = caixa(painelFiltro);
            const controles = [turmaCaixa, dataCaixa, buscaCaixa, filtroCaixa];
            if (controles.some((controle) => !dentro(controle, caixa(painel))))
              erros.push("Controle fora do painel de filtros");
            if (controles.some((a, i) => controles.slice(i + 1).some((b) => colidem(a, b))))
              erros.push("Controles sobrepostos no painel de filtros");
            const naMesmaLinha = (a: DOMRect, b: DOMRect) =>
              b.left >= a.right - 1 && Math.abs(a.bottom - b.bottom) <= 1;
            if (largura >= larguraPainel) {
              if (!naMesmaLinha(turmaCaixa, dataCaixa) || !naMesmaLinha(buscaCaixa, filtroCaixa))
                erros.push("Os pares de controles não se alinham");
              if (largura >= larguraPainelCompleto) {
                if (!naMesmaLinha(dataCaixa, buscaCaixa))
                  erros.push("Os quatro controles não ocupam a mesma linha");
              } else if (buscaCaixa.top < Math.max(turmaCaixa.bottom, dataCaixa.bottom) - 1) {
                erros.push("Busca e situação não ocupam a segunda linha");
              }
            } else if (controles.slice(1).some((b, i) => b.top < (controles[i]?.bottom ?? 0) - 1)) {
              erros.push("Controles não empilham na ordem de leitura");
            }

            const primeiraLinha = no.querySelector('[data-testid="parcial-aluno-aluno-0"]');
            if (!primeiraLinha) return ["Primeiro aluno ausente"];
            if (
              largura < larguraPainel &&
              getComputedStyle(document.documentElement).fontSize === "16px"
            ) {
              const distancia = caixa(primeiraLinha).top - caixa(painel).bottom;
              if (distancia > 48) erros.push(`Painel distante do primeiro aluno: ${distancia}px`);
            }

            if (largura >= larguraTabela) {
              const tabela = no.querySelector("table");
              const cabecalhos = tabela ? Array.from(tabela.querySelectorAll("thead th")) : [];
              const linhas = tabela ? Array.from(tabela.querySelectorAll("tbody tr")) : [];
              if (!tabela || cabecalhos.length !== 4 || linhas.length !== 5)
                return ["Tabela, cabeçalho ou linhas ausentes"];
              const textos = cabecalhos.map((item) => item.textContent?.trim());
              if (textos.join("|") !== "Aluno|Situação|Registro na Seduc|Ações")
                erros.push(`Cabeçalhos inesperados: ${textos.join("|")}`);
              const nomes = tabela.querySelectorAll("tr > th:first-child");
              if (
                nomes.length !== linhas.length + 1 ||
                Array.from(nomes).some((nome) => getComputedStyle(nome).position !== "sticky")
              )
                erros.push("Identificação do aluno não permanece fixa na tabela");
              if (
                Array.from(tabela.querySelectorAll("tr > :nth-child(n+2)")).some(
                  (celula) => getComputedStyle(celula).position === "sticky",
                )
              )
                erros.push("Somente a primeira coluna deve ficar fixa na tabela");
              const limite = caixa(tabela);
              for (const linha of linhas) {
                const nome = linha.querySelector("th");
                const celulas = Array.from(linha.querySelectorAll(":scope > td"));
                if (!nome || celulas.length !== 3) {
                  erros.push("Células da linha ausentes");
                  continue;
                }
                const celulasCompletas = [nome, ...celulas];
                for (let indice = 0; indice < celulasCompletas.length; indice++) {
                  const celula = celulasCompletas[indice];
                  const referencia = cabecalhos[indice];
                  if (!celula || !referencia) continue;
                  const c = caixa(celula);
                  const r = caixa(referencia);
                  if (Math.abs(c.left - r.left) > 1 || Math.abs(c.right - r.right) > 1)
                    erros.push(`Coluna ${indice} desalinhada em ${nome.textContent}`);
                  if (!dentro(c, limite)) erros.push(`Coluna ${indice} fora da tabela`);
                }
                const conteudos = Array.from(linha.querySelectorAll("th *, td *")).filter(
                  (elemento) => {
                    const estilo = getComputedStyle(elemento);
                    const retangulo = elemento.getBoundingClientRect();
                    return (
                      retangulo.width > 1 &&
                      retangulo.height > 1 &&
                      estilo.display !== "none" &&
                      estilo.visibility !== "hidden"
                    );
                  },
                );
                for (const elemento of conteudos) {
                  const retangulo = caixa(elemento);
                  if (!dentro(retangulo, limite))
                    erros.push(`Conteúdo fora da tabela em ${nome.textContent}`);
                }
                const chip = linha.querySelector(".MuiChip-root");
                const chave = linha.querySelector(".MuiSwitch-root");
                const acoes = linha.querySelector("td:last-of-type");
                const botoes = acoes ? Array.from(acoes.querySelectorAll("button")) : [];
                if (!chip || !acoes) {
                  erros.push("Situação ou ações ausentes");
                  continue;
                }
                if (chave && !dentro(caixa(chave), limite))
                  erros.push(`Chave fora da tabela em ${nome.textContent}`);
                for (const botao of botoes) {
                  if (!dentro(caixa(botao), caixa(acoes)))
                    erros.push(`Ação fora da coluna em ${nome.textContent}`);
                }
                const retangulos = [
                  caixa(chip),
                  ...(chave ? [caixa(chave)] : []),
                  ...botoes.map((botao) => caixa(botao)),
                ];
                for (let i = 0; i < retangulos.length; i++) {
                  for (let j = i + 1; j < retangulos.length; j++) {
                    const primeiro = retangulos[i];
                    const segundo = retangulos[j];
                    if (primeiro && segundo && colidem(primeiro, segundo))
                      erros.push(`Conteúdo sobreposto em ${nome.textContent}`);
                  }
                }
              }
            } else {
              const lista = no.querySelector("ul.MuiList-root");
              const itens = lista ? Array.from(lista.children) : [];
              if (!lista || itens.length !== 5) return ["Lista ou cartões ausentes"];
              const limite = caixa(lista);
              for (const item of itens) {
                const titulo = item.querySelector("h2");
                const chip = item.querySelector(".MuiChip-root");
                const chave = item.querySelector(".MuiSwitch-root");
                const botoes = Array.from(item.querySelectorAll("button"));
                if (!titulo || !chip) {
                  erros.push("Nome ou situação ausentes no cartão");
                  continue;
                }
                if (!dentro(caixa(item), limite)) erros.push("Cartão fora da lista");
                if (!dentro(caixa(titulo), limite) || !dentro(caixa(chip), limite))
                  erros.push("Nome ou situação fora do cartão");
                for (const botao of botoes) {
                  if (!dentro(caixa(botao), caixa(item)))
                    erros.push(`Ação fora do cartão em ${titulo.textContent}`);
                }
                const tituloCaixa = caixa(titulo);
                const chipCaixa = caixa(chip);
                const blocoAcoes = botoes[0]?.parentElement;
                if (!blocoAcoes) {
                  erros.push(`Ações ausentes em ${titulo.textContent}`);
                } else {
                  if (!dentro(caixa(blocoAcoes), caixa(item)))
                    erros.push(`Ações fora do cartão em ${titulo.textContent}`);
                  if (
                    caixa(blocoAcoes).top <
                    Math.max(
                      tituloCaixa.bottom,
                      chipCaixa.bottom,
                      chave ? caixa(chave).bottom : 0,
                    ) -
                      1
                  )
                    erros.push(`Ações sobrepõem o conteúdo em ${titulo.textContent}`);
                }
                if (colidem(tituloCaixa, chipCaixa))
                  erros.push(`Situação sobrepõe o nome em ${titulo.textContent}`);
                if (chave && caixa(chave).top < Math.max(tituloCaixa.bottom, chipCaixa.bottom) - 1)
                  erros.push(`Chave não fica abaixo da situação em ${titulo.textContent}`);
              }
            }

            const { clientWidth, scrollWidth } = document.documentElement;
            if (scrollWidth > clientWidth + 1)
              erros.push(`Overflow horizontal da página: ${scrollWidth}/${clientWidth}`);
            return erros;
          },
          {
            larguraTabela: LARGURA_TABELA,
            larguraPainel: LARGURA_PAINEL,
            larguraPainelCompleto: LARGURA_PAINEL_COMPLETO,
          },
        );
        falhas.push(
          ...erros.map((erro) => `${width}/${fonte}/${coluna || "normal"}/${tema}: ${erro}`),
        );
        if (width === 1440 && fonte === 16 && !coluna) {
          const deslocamento = await page.getByRole("table").evaluate((tabela) => {
            const contenedor = tabela.parentElement;
            const nome = tabela.querySelector("tbody tr > th");
            const situacao = tabela.querySelector("tbody tr > td");
            if (!(tabela instanceof HTMLElement) || !contenedor || !nome || !situacao)
              throw new Error("Tabela ou colunas ausentes");
            const larguraInicial = tabela.style.minWidth;
            try {
              // Produz rolagem local sem mudar o breakpoint da tela.
              tabela.style.minWidth = `${contenedor.clientWidth + 240}px`;
              const xNome = nome.getBoundingClientRect().left;
              const xSituacao = situacao.getBoundingClientRect().left;
              contenedor.scrollLeft = 120;
              return {
                rolagem: contenedor.scrollLeft,
                nome: xNome - nome.getBoundingClientRect().left,
                situacao: xSituacao - situacao.getBoundingClientRect().left,
              };
            } finally {
              contenedor.scrollLeft = 0;
              tabela.style.minWidth = larguraInicial;
            }
          });
          expect(deslocamento).toEqual({ rolagem: 120, nome: 0, situacao: 120 });
        }
        if (width === 1024 && fonte === 20 && !coluna && tema === "dark")
          await page.screenshot({ path: "test-results/colunas-parcial.png", fullPage: true });
        if (width === 320 && fonte === 20 && !coluna && tema === "dark")
          await page.screenshot({ path: "test-results/colunas-parcial-movel.png", fullPage: true });
        if (width === 1440 && fonte === 16 && !coluna && tema === "light")
          await page.screenshot({
            path: "test-results/colunas-parcial-desktop.png",
            fullPage: true,
          });
        if (
          ((width === 320 && fonte === 20) ||
            (width === 1024 && fonte === 20) ||
            (width === 1440 && fonte === 16)) &&
          !coluna
        ) {
          const alunos = page.getByRole("region", { name: "Alunos da chamada parcial" });
          const busca = page
            .getByRole("region", { name: "Filtros da chamada parcial" })
            .getByRole("searchbox", { name: "Buscar aluno" });
          await busca.fill("sem correspondência");
          await alunos.getByText("Nenhum aluno encontrado com estes filtros.").waitFor();
          expect(await alunos.getByText("0 alunos", { exact: true }).count()).toBe(1);
          await alunos.getByRole("button", { name: "Ver todos" }).click();
          expect(await busca.inputValue()).toBe("");
          expect(await alunos.getByText("5 alunos", { exact: true }).count()).toBe(1);
          const menuParcial = page.getByRole("menu", {
            name: "Ações de Aluno Parcial",
            exact: true,
          });
          await acoesParcial.click();
          await menuParcial.getByRole("menuitem", { name: "Editar", exact: true }).click();
          const dialogo = page.getByRole("dialog");
          await dialogo.getByRole("heading", { name: "Editar frequência parcial" }).waitFor();
          await dialogo.getByRole("button", { name: "Cancelar" }).click();
          await page
            .getByRole("button", { name: "Registrar frequência parcial de Aluno Sem registro" })
            .click();
          await dialogo.getByRole("heading", { name: "Registrar frequência parcial" }).waitFor();
          await dialogo.getByRole("button", { name: "Cancelar" }).click();
          await acoesParcial.click();
          await menuParcial.getByRole("menuitem", { name: "Remover", exact: true }).click();
          const alerta = page.getByRole("alertdialog");
          await alerta.getByText(/O registro de Aluno Parcial/).waitFor();
          await alerta.getByRole("button", { name: "Cancelar" }).click();
          await acoesParcial.waitFor({ state: "visible" });
          const chave = page.getByRole("switch", { name: "Registro na Seduc: Aluno Justificado" });
          const medirAlvo = () =>
            chave.evaluate((input) => {
              const controle = input.closest(".MuiSwitch-root");
              if (!controle) throw new Error("Interruptor sem contêiner");
              const alvo = input.getBoundingClientRect();
              const caixa = controle.getBoundingClientRect();
              return {
                largura: alvo.width,
                altura: alvo.height,
                esquerda: alvo.left - caixa.left,
                direita: caixa.right - alvo.right,
              };
            });
          const alvoEsperado = { largura: 48, altura: 48, esquerda: 0, direita: 0 };
          expect(await medirAlvo()).toEqual(alvoEsperado);
          await chave.click({ position: { x: 46, y: 24 } });
          await expect.poll(() => chave.isChecked()).toBe(true);
          expect(await medirAlvo()).toEqual(alvoEsperado);
          expect(confirmacoes).toEqual([
            {
              dia: "2026-10-27",
              turmaId: "turma",
              alunoId: "aluno-1",
              registrado: true,
              revisao: 1,
              revisaoSeduc: 1,
            },
          ]);
        }
      } finally {
        await page.close();
      }
    }
    expect(falhas).toEqual([]);
  }, 90000);
}
