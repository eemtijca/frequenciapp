// Exercita a composição real de Por aluno com tema, período e avisos, sem banco.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ComponentProps } from "react";
import {
  chromium,
  webkit,
  expect as esperar,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import type PorAluno from "@/components/relatorios/por-aluno";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { medirAreaToque } from "../../apoio/area-toque";
import { criarServidorFixture, type ServidorFixture } from "../../apoio/vite";

const mes = "2026-11";
const serie = "Série de Acompanhamento Tabular";
const nomeA = `Álvaro Sintético ${"X".repeat(78)}A`;
const nomeB = `Bia Sintética ${"X".repeat(78)}B`;
const rotuloA = `${serie} TurmaSinteticaDeAcompanhamentoEscolarA`;
const rotuloB = `${serie} TurmaSinteticaDeAcompanhamentoEscolarB`;
const rotuloC = "Segunda série C";
const aulas = ["aula-1", "aula-2"];
const massa = {
  turmas: [
    { id: "b", nome: "B", rotulo: rotuloB, serieId: "s1", serieNome: serie, horarios: [] },
    { id: "a", nome: "A", rotulo: rotuloA, serieId: "s1", serieNome: serie, horarios: [] },
    {
      id: "c",
      nome: "C",
      rotulo: rotuloC,
      serieId: "s2",
      serieNome: "Segunda série",
      horarios: [],
    },
  ],
  justificativas: [{ codigo: "S", rotulo: "Saúde" }],
  alunos: [
    { id: "c0", nome: "Davi Sintético", turmaId: "c", turmaOriginalId: "c", ordem: 0, ativo: true },
    { id: "a1", nome: nomeB, turmaId: "a", turmaOriginalId: "b", ordem: 1, ativo: true },
    { id: "a2", nome: "Caio Sintético", turmaId: "a", turmaOriginalId: "a", ordem: 2, ativo: true },
    { id: "a0", nome: nomeA, turmaId: "a", turmaOriginalId: "b", ordem: 0, ativo: true },
    {
      id: "b0",
      nome: "Elisa Sintética",
      turmaId: "b",
      turmaOriginalId: "b",
      ordem: 0,
      ativo: true,
    },
    {
      id: "a3",
      nome: "Álvaro Inativo",
      turmaId: "a",
      turmaOriginalId: "a",
      ordem: 3,
      ativo: false,
    },
  ],
  frequencias: [
    { dia: `${mes}-03`, faltas: [{ alunoId: "a0", horarios: ["aula-1"] }] },
    {
      dia: `${mes}-04`,
      faltas: [
        { alunoId: "a0", horarios: aulas, justificativa: "S" },
        { alunoId: "a1", horarios: aulas },
      ],
    },
    // A terceira aula saiu da grade depois da chamada.
    { dia: `${mes}-05`, faltas: [{ alunoId: "a0", horarios: [...aulas, "aula-antiga"] }] },
    { dia: `${mes}-06`, faltas: [] },
  ].map((chamada) => ({
    ...chamada,
    turmaId: "a",
    revisao: 1,
    atualizadoEm: `${chamada.dia}T15:00:00Z`,
    atualizadoPorNome: null,
    alunos: ["a0", "a1"],
    aulas,
  })),
  saidas: [
    {
      id: "s0",
      alunoId: "a0",
      dia: `${mes}-06`,
      momento: "aula_2",
      horario: null,
      justificativa: null,
      observacao: null,
      texto: "Motivo sintético",
      liberadoPorId: null,
      liberadoPorCodigo: null,
      liberadoPorNome: "Equipe sintética",
      criadoEm: `${mes}-06T15:00:00Z`,
    },
    {
      id: "s1",
      alunoId: "c0",
      dia: `${mes}-09`,
      momento: "aula_1",
      horario: null,
      justificativa: null,
      observacao: null,
      texto: "Consulta sintética",
      liberadoPorId: null,
      liberadoPorCodigo: null,
      liberadoPorNome: null,
      criadoEm: `${mes}-09T15:00:00Z`,
    },
  ],
  resumo: {
    primeiroDia: "2026-10-02",
    diasLetivos: 24,
    porAluno: [{ alunoId: "a0", faltas: 7, faltasJustificadas: 4, diasComRegistro: 15 }],
  },
} satisfies Omit<ComponentProps<typeof PorAluno>, "mes" | "mesCorrente" | "onMes">;

let navegador: Browser;
let servidor: ServidorFixture;
const entrada = "/fixture-por-aluno.js";
const modulo = resolve(`.${entrada}`);
const entradaTemaReal = "/fixture-por-aluno-tema-real.js";
const moduloTemaReal = resolve(`.${entradaTemaReal}`);
beforeAll(async () => {
  servidor = await criarServidorFixture("por-aluno-fixture.html", [
    {
      name: "fixture-por-aluno",
      resolveId: (id: string) => {
        if (id === entrada) return modulo;
        if (id === entradaTemaReal) return moduloTemaReal;
        return null;
      },
      load: (id: string) => {
        if (id !== modulo && id !== moduloTemaReal) return null;
        const temaReal = id === moduloTemaReal;
        return `
      import { createElement as h, useState } from "react";
      import { createRoot } from "react-dom/client";
      import Box from "@mui/material/Box";
      import CssBaseline from "@mui/material/CssBaseline";
      import { ThemeProvider } from "@mui/material/styles";
      import PorAluno from "@/components/relatorios/por-aluno";
      import { EscopoAvisosDaSessao, ProvedorAvisos } from "@/components/ui/mui/avisos";
      import { tema } from "@/theme/tema";
      ${temaReal ? 'import { ProvedorTema } from "@/theme/provedor-tema";' : ""}
      const massa = ${JSON.stringify(massa)};
      function Fixture() {
        const [mes, onMes] = useState(${JSON.stringify(mes)});
        return ${temaReal ? "h(ProvedorTema, null," : "h(ThemeProvider, { theme: tema }, h(CssBaseline, { enableColorScheme: true }),"}
          h(Box, { component: "main", sx: { ml: { xs: 2, sm: 4, md: 38 }, mr: { xs: 2, sm: 4, md: 6 }, pt: { xs: 13, md: 16 } } },
            h(EscopoAvisosDaSessao, { autenticado: true }, h(PorAluno, { ...massa, mes, onMes, mesCorrente: ${JSON.stringify(mes)},
              frequencias: mes === ${JSON.stringify(mes)} ? massa.frequencias : [],
              saidas: mes === ${JSON.stringify(mes)} ? massa.saidas : [] }))),
          h(ProvedorAvisos));
      }
      createRoot(document.getElementById("root")).render(h(Fixture));
    `;
      },
    },
  ]);
  navegador = await (process.env.FIXTURE_WEBKIT === "1" ? webkit : chromium).launch();
});
afterAll(async () => {
  try {
    await navegador?.close();
  } finally {
    await servidor?.fechar();
  }
});

async function comRelatorio(
  largura: number,
  tema: "light" | "dark",
  testar: (pagina: Page, relatorio: Locator) => Promise<void>,
  coresForcadas?: "active" | "none",
) {
  const pagina = await navegador.newPage({
    viewport: { width: largura, height: largura < 600 ? 844 : 900 },
    colorScheme: tema,
    forcedColors: coresForcadas,
    reducedMotion: "reduce",
    timezoneId: "America/Fortaleza",
    hasTouch: largura < TOKENS_LAYOUT.breakpoints.sm,
    serviceWorkers: "block",
  });
  const erros: string[] = [];
  // O NextLink é importado pelo botão compartilhado mesmo sem links na fixture Vite.
  await pagina.addInitScript(() => {
    Object.defineProperty(globalThis, "process", { value: { env: { NODE_ENV: "development" } } });
  });
  pagina.on("pageerror", (erro) => erros.push(`${erro.name}: ${erro.message}`));
  pagina.on("response", (resposta) => {
    if (resposta.status() >= 400)
      erros.push(`${resposta.status()} ${new URL(resposta.url()).pathname}`);
  });
  await pagina.route("**/*", (rota) => {
    const pedido = rota.request();
    const url = new URL(pedido.url());
    if (pedido.url() === servidor.url && pedido.method() === "GET")
      return rota.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root {--font-jakarta: "Plus Jakarta Sans"}</style><div id="root"></div><script type="module" src="${coresForcadas ? entradaTemaReal : entrada}"></script></html>`,
      });
    if (
      url.origin === new URL(servidor.url).origin &&
      pedido.method() === "GET" &&
      !url.pathname.startsWith("/api/")
    )
      return rota.continue();
    erros.push("requisição fora da fixture");
    return rota.abort();
  });
  try {
    await pagina.goto(servidor.url);
    const relatorio = pagina.getByRole("region", { name: "Relatório por aluno", exact: true });
    try {
      await esperar(relatorio).toBeVisible();
    } catch (erro) {
      throw new Error(`A fixture não montou: ${erros.join("; ")}`, { cause: erro });
    }
    await esperar(pagina.locator("html")).toHaveAttribute("data-mui-color-scheme", tema);
    const fonte = process.env.FIXTURE_FONTE_JAKARTA;
    if (fonte) {
      const dados = (await readFile(fonte)).toString("base64");
      await pagina.addStyleTag({
        content: `@font-face { font-family: 'Plus Jakarta Sans'; src: url(data:font/woff2;base64,${dados}) format('woff2'); font-weight: 200 800; }`,
      });
      expect(
        await pagina.evaluate(
          async () => (await document.fonts.load('500 14px "Plus Jakarta Sans"')).length,
        ),
      ).toBe(1);
    }
    await pagina.evaluate(() => document.fonts.ready.then(() => undefined));
    await testar(pagina, relatorio);
    expect(erros).toEqual([]);
  } finally {
    await pagina.close();
  }
}

async function escolherTurma(pagina: Page, relatorio: Locator, rotulo: string) {
  await relatorio.getByRole("combobox", { name: "Turma do relatório" }).click();
  await pagina.getByRole("option", { name: rotulo, exact: true }).click();
}

function linha(relatorio: Locator, nome: string) {
  return relatorio.getByRole("button", { name: new RegExp(`^${nome}`) });
}

it.each([
  [320, "light"],
  [390, "dark"],
  [1440, "dark"],
] as const)(
  "contém nome, origem e contagem inteiros em cada linha em %i px (%s)",
  async (largura, tema) =>
    comRelatorio(largura, tema, async (pagina, relatorio) => {
      await escolherTurma(pagina, relatorio, rotuloA);
      const alunos = relatorio.getByRole("list").getByRole("button");
      await esperar(alunos).toHaveCount(3);
      await esperar(alunos.nth(0)).toHaveText(
        `01${nomeA}Origem ${rotuloB}. No mês: 1 F, 1 FJ, 1 S, 1 saída`,
      );
      await esperar(alunos.nth(1)).toHaveText(`02${nomeB}Origem ${rotuloB}. No mês: 1 F`);
      await esperar(alunos.nth(2)).toHaveText("03Caio SintéticoSem registro no mês");
      for (const botao of await alunos.all()) {
        const folga = await botao.evaluate((elemento) => {
          const caixa = elemento.getBoundingClientRect();
          const seta = elemento.querySelector("[data-simbolo]")?.parentElement;
          if (!seta) throw new Error("Seta da linha ausente");
          const direita = seta.getBoundingClientRect().left;
          const intervalo = document.createRange();
          const textos = document.createTreeWalker(elemento, NodeFilter.SHOW_TEXT);
          const folgas: number[] = [];
          for (let no = textos.nextNode(); no; no = textos.nextNode()) {
            if (seta.contains(no)) continue;
            intervalo.selectNodeContents(no);
            for (const r of intervalo.getClientRects())
              folgas.push(
                r.left - caixa.left,
                r.top - caixa.top,
                caixa.bottom - r.bottom,
                direita - r.right,
              );
          }
          return Math.min(...folgas);
        });
        expect(folga, "texto dentro da linha e antes da seta").toBeGreaterThanOrEqual(4);
      }
      const caixas = await Promise.all((await alunos.all()).map((botao) => botao.boundingBox()));
      const [primeira, segunda, terceira] = caixas;
      if (!primeira || !segunda || !terceira) throw new Error("Três linhas são necessárias");
      expect(primeira.y + primeira.height).toBeLessThanOrEqual(segunda.y + 0.5);
      // No desktop, a segunda metade da turma sobe para a coluna do lado.
      if (largura === 1440) expect(terceira.x).toBeGreaterThan(primeira.x + primeira.width - 1);
      else expect(terceira.y).toBeGreaterThanOrEqual(segunda.y + segunda.height - 0.5);
      expect(await pagina.evaluate(() => document.documentElement.scrollWidth)).toBe(largura);
    }),
);

it("põe busca e turma lado a lado e o mês no cabeçalho, com alvo de toque inteiro", async () => {
  await comRelatorio(1440, "dark", async (pagina, relatorio) => {
    const busca = relatorio.getByRole("searchbox", { name: "Buscar aluno" });
    const turma = relatorio.getByRole("combobox", { name: "Turma do relatório" });
    const seletorDoMes = relatorio.getByRole("button", { name: /^Mês do relatório:/ });
    for (const largura of [1440, 1024, 648, 390, 320]) {
      await pagina.setViewportSize({ width: largura, height: 844 });
      const [campo, lista, periodo] = await Promise.all([
        busca.locator("xpath=..").boundingBox(),
        turma.locator("xpath=..").boundingBox(),
        seletorDoMes.boundingBox(),
      ]);
      if (!campo || !lista || !periodo) throw new Error("Filtros precisam estar visíveis");
      expect(
        Math.abs(campo.y + campo.height / 2 - lista.y - lista.height / 2),
        "centros de busca e turma na mesma linha",
      ).toBeLessThanOrEqual(1);
      expect(lista.x - (campo.x + campo.width)).toBeGreaterThanOrEqual(8);
      expect(periodo.y).toBeGreaterThanOrEqual(campo.y + campo.height + 8);
      expect(lista.height).toBeGreaterThanOrEqual(TOKENS_LAYOUT.controle.medio);
      const toque = await medirAreaToque(seletorDoMes);
      expect(toque.height).toBeGreaterThanOrEqual(TOKENS_LAYOUT.alvoToque);
      expect(toque.width).toBeGreaterThanOrEqual(TOKENS_LAYOUT.alvoToque);
      expect(toque.recebeToque).toBe(true);
      expect(await pagina.evaluate(() => document.documentElement.scrollWidth)).toBe(largura);
    }
  });
});

it("busca sem acento em todas as turmas, sem renumerar, e a turma escolhida limpa a busca", async () => {
  await comRelatorio(390, "light", async (pagina, relatorio) => {
    const busca = relatorio.getByRole("searchbox", { name: "Buscar aluno" });
    const linhas = relatorio.getByRole("listitem");
    // A primeira turma em ordem alfabética abre escolhida.
    await esperar(relatorio.getByRole("heading", { name: "1 aluno", exact: true })).toBeVisible();
    await esperar(linhas).toHaveText([/^01Davi Sintético/]);
    await busca.fill("SINTETICA");
    await esperar(
      relatorio.getByRole("heading", { name: "2 alunos encontrados", exact: true }),
    ).toBeVisible();
    await esperar(linhas).toHaveText([
      `02${nomeB}${rotuloA}. Origem ${rotuloB}. No mês: 1 F`,
      `01Elisa Sintética${rotuloB}. Sem registro no mês`,
    ]);
    // Aluno desativado não entra na consulta.
    await busca.fill("aLVARO");
    await esperar(linhas).toHaveText([new RegExp(`^01${nomeA}`)]);
    await busca.fill("zzyy");
    await esperar(
      relatorio.getByRole("heading", { name: "Nenhum aluno encontrado", exact: true }),
    ).toBeVisible();
    await esperar(linhas).toHaveCount(0);
    await escolherTurma(pagina, relatorio, rotuloB);
    await esperar(busca).toHaveValue("");
    await esperar(linhas).toHaveText([/^01Elisa Sintética/]);
  });
});

it("a janela do aluno separa o mês, as faltas, as saídas e o histórico", async () => {
  await comRelatorio(320, "light", async (pagina, relatorio) => {
    await escolherTurma(pagina, relatorio, rotuloA);
    const alvaro = linha(relatorio, nomeA);
    await alvaro.tap();
    const janela = pagina.getByRole("dialog", { name: nomeA, exact: true });
    await esperar(janela).toHaveAccessibleDescription(`${rotuloA}, número 1, origem ${rotuloB}`);
    await esperar(janela.getByRole("definition")).toHaveText(["2", "1", "50,0%"]);
    const calendario = janela.getByRole("table", { name: "Novembro de 2026", exact: true });
    await esperar(calendario.getByRole("columnheader")).toHaveText([
      "DDomingo",
      "SSegunda-feira",
      "TTerça-feira",
      "QQuarta-feira",
      "QQuinta-feira",
      "SSexta-feira",
      "SSábado",
    ]);
    await esperar(
      calendario.getByRole("columnheader", { name: "Terça-feira", exact: true }),
    ).toHaveCount(1);
    for (const dia of [
      "3 , falta em parte das aulas",
      "4 , falta justificada",
      "5 , falta",
      "6 , presente",
      "9",
    ])
      await esperar(calendario.getByRole("cell", { name: dia, exact: true })).toBeVisible();
    await esperar(janela.getByRole("list", { name: "Faltas" }).getByRole("listitem")).toHaveText([
      "Quinta, 5Faltou a 3 aulas (2 previstas, inclui aula fora da grade)Sem justificativa",
      "Quarta, 4Saúde",
      "Terça, 3Faltou a 1 de 2 aulasSem justificativa",
    ]);
    await esperar(
      janela.getByRole("list", { name: "Saídas antecipadas" }).getByRole("listitem"),
    ).toHaveText(["Sexta, 62ª aula. Liberação: Equipe sintéticaMotivo sintético"]);
    await esperar(janela).toContainText(
      "Desde 02/10/2026: 11 faltas (4 justificadas) em 24 dias letivos.",
    );
    expect(await janela.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await janela.getByRole("button", { name: "Fechar" }).tap();
    await esperar(janela).toHaveCount(0);
    await esperar(alvaro).toBeFocused();

    await linha(relatorio, "Caio Sintético").tap();
    const semChamada = pagina.getByRole("dialog", { name: "Caio Sintético", exact: true });
    await esperar(semChamada).toContainText("Nenhum registro no mês.");
    await esperar(semChamada.getByRole("table")).toHaveCount(0);
    await esperar(semChamada).toContainText("Desde 02/10/2026: 0 faltas em 24 dias letivos.");
    await semChamada.getByRole("button", { name: "Fechar" }).tap();

    // A saída sem chamada também é registro do mês: o calendário aparece, sem os totais.
    await escolherTurma(pagina, relatorio, rotuloC);
    await linha(relatorio, "Davi Sintético").tap();
    const soSaida = pagina.getByRole("dialog", { name: "Davi Sintético", exact: true });
    await esperar(soSaida.getByRole("table", { name: "Novembro de 2026" })).toBeVisible();
    await esperar(soSaida.getByRole("list", { name: "Saídas antecipadas" })).toContainText(
      "Consulta sintética",
    );
    await esperar(soSaida).not.toContainText("Nenhum registro no mês.");
    await esperar(soSaida.getByRole("definition")).toHaveCount(0);
  });
});

it.each(["light", "dark"] as const)(
  "mantém ordem de Tab, foco interno e abertura por Enter e Space (%s)",
  async (tema) => {
    await comRelatorio(1440, tema, async (pagina, relatorio) => {
      const aluno = linha(relatorio, "Davi Sintético");
      for (const controle of [
        relatorio.getByRole("searchbox", { name: "Buscar aluno" }),
        relatorio.getByRole("combobox", { name: "Turma do relatório" }),
        relatorio.getByRole("button", { name: /^Mês do relatório:/ }),
        aluno,
      ]) {
        await pagina.keyboard.press("Tab");
        await esperar(controle).toBeFocused();
      }
      const contraste = await aluno.evaluate((elemento) => {
        const estilo = getComputedStyle(elemento);
        const canvas = document.createElement("canvas").getContext("2d");
        if (!canvas) throw new Error("Canvas indisponível para compor as cores");
        const fundos: string[] = [];
        for (let no: Element | null = elemento; no; no = no.parentElement)
          fundos.unshift(getComputedStyle(no).backgroundColor);
        const luminancia = (camadas: string[]) => {
          canvas.clearRect(0, 0, 1, 1);
          for (const cor of camadas) {
            canvas.fillStyle = cor;
            canvas.fillRect(0, 0, 1, 1);
          }
          const dados = canvas.getImageData(0, 0, 1, 1).data;
          return [0.2126, 0.7152, 0.0722].reduce((soma, peso, i) => {
            const canal = (dados[i] ?? 0) / 255;
            return (
              soma + peso * (canal <= 0.04045 ? canal / 12.92 : ((canal + 0.055) / 1.055) ** 2.4)
            );
          }, 0);
        };
        const razao = (cor: string) => {
          const base = luminancia(fundos);
          const frente = luminancia([...fundos, cor]);
          return (Math.max(base, frente) + 0.05) / (Math.min(base, frente) + 0.05);
        };
        return { foco: razao(estilo.outlineColor), texto: razao(estilo.color) };
      });
      expect(contraste.foco).toBeGreaterThanOrEqual(3);
      expect(contraste.texto).toBeGreaterThanOrEqual(4.5);
      const janela = pagina.getByRole("dialog", { name: "Davi Sintético", exact: true });
      for (const tecla of ["Enter", "Space"]) {
        await pagina.keyboard.press(tecla);
        await esperar(janela).toBeVisible();
        await pagina.keyboard.press("Escape");
        await esperar(janela).toHaveCount(0);
        await esperar(aluno).toBeFocused();
      }
    });
  },
);

async function medirContorno(controle: Locator) {
  await esperar(controle).toBeFocused();
  await controle.scrollIntoViewIfNeeded();
  return controle.evaluate((botao) => {
    const estilo = getComputedStyle(botao);
    const caixa = botao.getBoundingClientRect();
    const espessura = parseFloat(estilo.outlineWidth);
    const deslocamento = parseFloat(estilo.outlineOffset);
    const extensao = deslocamento + espessura;
    const folgas = { esquerda: Infinity, direita: Infinity, topo: Infinity, base: Infinity };
    let cartaoRecorta = false;
    for (let no = botao.parentElement; no; no = no.parentElement) {
      const css = getComputedStyle(no);
      const horizontal = css.overflowX !== "visible";
      const vertical = css.overflowY !== "visible";
      if (!horizontal && !vertical) continue;
      if (horizontal && vertical && no.classList.contains("MuiPaper-root")) cartaoRecorta = true;
      const limites = no.getBoundingClientRect();
      const esquerda = limites.left + no.clientLeft;
      const topo = limites.top + no.clientTop;
      if (horizontal) {
        folgas.esquerda = Math.min(folgas.esquerda, caixa.left - extensao - esquerda);
        folgas.direita = Math.min(
          folgas.direita,
          esquerda + no.clientWidth - caixa.right - extensao,
        );
      }
      if (vertical) {
        folgas.topo = Math.min(folgas.topo, caixa.top - extensao - topo);
        folgas.base = Math.min(folgas.base, topo + no.clientHeight - caixa.bottom - extensao);
      }
    }

    const amostra = document.createElement("span");
    amostra.style.color = "Highlight";
    botao.append(amostra);
    const corDoSistema = getComputedStyle(amostra).color;
    amostra.remove();
    return {
      focoVisivel: botao.matches(":focus-visible"),
      cartaoRecorta,
      espessura,
      deslocamento,
      estilo: estilo.outlineStyle,
      cor: estilo.outlineColor,
      corDoSistema,
      ajusteDeCor: estilo.forcedColorAdjust,
      folgas,
    };
  });
}

// O par de controle e cores forçadas roda no mesmo motor, Chromium.
it.runIf(process.env.FIXTURE_WEBKIT !== "1").each(["none", "active"] as const)(
  "mantém o contorno sem recorte com ProvedorTema (forced-colors: %s)",
  async (coresForcadas) => {
    await comRelatorio(
      1440,
      "light",
      async (pagina, relatorio) => {
        const raiz = pagina.locator("html");
        expect(await pagina.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(
          coresForcadas === "active",
        );
        await escolherTurma(pagina, relatorio, rotuloA);
        await pagina.keyboard.press("Tab");
        await esperar(raiz).toHaveAttribute("data-foco-teclado", "true");
        for (const nome of [nomeA, nomeB, "Caio Sintético"]) {
          await pagina.keyboard.press("Tab");
          const anel = await medirContorno(linha(relatorio, nome));
          expect(anel).toMatchObject({ focoVisivel: true, cartaoRecorta: true, estilo: "solid" });
          if (coresForcadas === "active") {
            // O indicador do sistema nunca fica mais fino que o anel do tema.
            expect(anel.espessura).toBeGreaterThanOrEqual(TOKENS_LAYOUT.controle.foco);
            expect(anel.ajusteDeCor).toBe("auto");
            expect(anel.cor).toBe(anel.corDoSistema);
          } else {
            expect(anel.espessura).toBe(TOKENS_LAYOUT.controle.foco);
          }
          expect(
            Object.values(anel.folgas).every((folga) => Number.isFinite(folga) && folga >= -0.5),
            `Contorno recortado pelo cartão: ${JSON.stringify(anel)}`,
          ).toBe(true);
        }
      },
      coresForcadas,
    );
  },
);

it("limita o mês pelo calendário e conta de novo no mês escolhido", async () => {
  await comRelatorio(390, "dark", async (pagina, relatorio) => {
    await escolherTurma(pagina, relatorio, rotuloA);
    const seletor = relatorio.getByRole("button", { name: /^Mês do relatório:/ });
    const cabecalho = relatorio.getByRole("heading", { name: "3 alunos", exact: true });
    await esperar(seletor).toHaveAccessibleName(/Novembro de 2026/);
    await esperar(cabecalho.locator("xpath=..")).toContainText("No mês: 2 F, 1 FJ, 1 S, 1 saída");
    await seletor.tap();
    const calendario = pagina.getByRole("dialog", { name: "Mês do relatório", exact: true });
    await esperar(calendario.getByRole("button", { name: "Dezembro", exact: true })).toBeDisabled();
    await calendario.getByRole("button", { name: "Outubro", exact: true }).tap();
    await esperar(seletor).toHaveAccessibleName(/Outubro de 2026/);
    await esperar(calendario).toHaveCount(0);
    await esperar(linha(relatorio, nomeA)).toContainText("Sem registro no mês");
    await esperar(cabecalho.locator("xpath=..")).not.toContainText("No mês");
  });
});
