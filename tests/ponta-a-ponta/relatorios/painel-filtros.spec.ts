// Painel: situação das turmas por dia e na semana, desistentes e infrequência por período.
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  diaDaSemanaIso,
  diaSeguinte,
  rotuloDiaPorExtenso,
  semanaDeChamada,
  type Aluno,
  type Frequencia,
} from "@/domain/frequencia";
import { datasDoPainel } from "./datas-painel";
import { comBanco } from "../helpers/banco";
import { definirOrigem, lerOrigem, type ConfiguracaoOrigem } from "../helpers/configuracoes";
import { diaCorrente } from "../helpers/dia";
import {
  abrirInfrequenciaPorPeriodo,
  aguardarHidratacao,
  escolherDataNoPeriodo,
  trocarVisao,
} from "../helpers/pagina";

const HOJE = diaCorrente();
// No fim de semana, sem aula na massa, o dia de referência é a sexta-feira.
const DIA = diaSeguinte(HOJE, Math.min(0, 5 - diaDaSemanaIso(HOJE)));
const FERIADO = "E2E Painel Dia sem aula";

async function limparMassa(): Promise<void> {
  await comBanco(async (cliente) => {
    const turmas =
      "select id from turmas where serie_id in (select id from series where nome like 'E2E Painel %')";
    await cliente.query("delete from feriados where nome = $1", [FERIADO]);
    await cliente.query(`delete from frequencias where turma_id in (${turmas})`);
    await cliente.query("delete from alunos where nome like 'E2E Painel %'");
    await cliente.query(`delete from turmas where id in (${turmas})`);
    await cliente.query("delete from series where nome like 'E2E Painel %'");
  });
}

let origemOriginal: ConfiguracaoOrigem | null = null;

test.use({ serviceWorkers: "block" });

test.beforeAll(async () => {
  await limparMassa();
  origemOriginal = await lerOrigem();
  const serieUm: string[] = [];
  await comBanco(async (cliente) => {
    await cliente.query("insert into series (nome, ordem) values ('E2E Painel Vazio', 92)");
    for (const [indice, nome] of ["E2E Painel Um", "E2E Painel Dois"].entries()) {
      const serie = await cliente.query<{ id: string }>(
        "insert into series (nome, ordem) values ($1, $2) returning id",
        [nome, 90 + indice],
      );
      const turmas: (string | undefined)[] = [];
      for (const letra of ["A", "B"]) {
        const turma = await cliente.query<{ id: string }>(
          "insert into turmas (serie_id, nome) values ($1, $2) returning id",
          [serie.rows[0]?.id, letra],
        );
        turmas.push(turma.rows[0]?.id);
        await cliente.query(
          "insert into horarios (turma_id, ordem, inicio, fim, dias_semana, ativo) values ($1, 1, '07:00', '07:50', '{1,2,3,4,5}', true)",
          [turma.rows[0]?.id],
        );
      }
      await cliente.query(
        "insert into alunos (nome, turma_id, turma_original_id, ordem, ativo, desistente_em) values ($1, $2, $2, 1, true, $3)",
        [`E2E Painel Aluno ${indice + 1}`, turmas[0], indice === 0 ? "2020-01-01" : null],
      );
      // Aluno remanejado nas duas séries: chama na turma B e é da turma A de origem.
      await cliente.query(
        "insert into alunos (nome, turma_id, turma_original_id, ordem, ativo) values ($1, $2, $3, 1, true)",
        [`E2E Painel Remanejado ${indice + 1}`, turmas[1], turmas[0]],
      );
      if (indice === 0 && serie.rows[0]) serieUm.push(serie.rows[0].id);
    }
  });
  // Só a série "Um" está indicada em Origem na Chamada; a "Dois" tem dado divergente e não pode mostrar.
  await definirOrigem({
    origemNaChamada: true,
    origemNaChamadaSerieIds: serieUm,
    origemNaChamadaTurmaIds: [],
  });
});

test.afterAll(async () => {
  if (origemOriginal) await definirOrigem(origemOriginal);
  await limparMassa();
});

async function abrirPainel(page: Page): Promise<Locator> {
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Painel", "painel");
  return page.getByRole("region", { name: "Painel de frequência", exact: true });
}

const botaoDoDia = (painel: Locator, dia: string) =>
  painel
    .getByRole("group", { name: "Dia da semana", exact: true })
    .getByRole("button", { name: rotuloDiaPorExtenso(dia) });

const verPor = (painel: Locator, modo: "Dia" | "Semana") =>
  painel
    .getByRole("group", { name: "Ver por dia ou por semana", exact: true })
    .getByRole("button", { name: modo, exact: true })
    .click();

async function conferirLargura(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);
}

async function alunosDaMassa(page: Page): Promise<Map<string, Aluno>> {
  const { alunos } = (await (await page.request.get("/api/alunos")).json()) as { alunos: Aluno[] };
  return new Map(alunos.map((aluno) => [aluno.nome.replace("E2E Painel ", ""), aluno]));
}

function chamada(aluno: Aluno | undefined, dia: string, falta?: "F" | "FJ"): Frequencia {
  if (!aluno) throw new Error("Massa sintética do Painel não encontrada.");
  return {
    dia,
    turmaId: aluno.turmaId,
    alunos: [aluno.id],
    faltas: falta
      ? [
          {
            alunoId: aluno.id,
            horarios: ["aula-sintetica"],
            ...(falta === "FJ" && { justificativa: "D" }),
          },
        ]
      : [],
    revisao: 1,
    atualizadoEm: `${dia}T12:00:00Z`,
    atualizadoPorNome: null,
  };
}

test("mostra a situação de cada turma no dia e na semana e leva à chamada dela", async ({
  page,
}) => {
  const painel = await abrirPainel(page);
  await botaoDoDia(painel, DIA).click();
  const linha = (turma: string) =>
    painel.getByRole("button", { name: new RegExp(`^Abrir a chamada de E2E Painel ${turma}, `) });
  for (const turma of ["Um B", "Dois A", "Dois B"]) {
    await expect(linha(turma)).toHaveAccessibleName(/, sem chamada/);
  }
  // Turma só com desistente e série sem turma não ficam pendentes.
  await expect(linha("Um A")).toHaveCount(0);
  await expect(painel.getByRole("heading", { name: "E2E Painel Vazio" })).toHaveCount(0);
  await expect(painel.getByText(/^Pela turma original/)).toHaveCount(0);

  const { turmas } = (await (await page.request.get("/api/turmas")).json()) as {
    turmas: { id: string; rotulo: string; horarios: { id: string }[] }[];
  };
  const alunos = await alunosDaMassa(page);
  for (const [nome, faltoso] of [
    ["Um B", alunos.get("Remanejado 1")],
    ["Dois A", undefined],
  ] as const) {
    const turma = turmas.find((item) => item.rotulo === `E2E Painel ${nome}`);
    if (!turma) throw new Error(`Turma da massa não encontrada: ${nome}.`);
    const salva = await page.request.post("/api/frequencias", {
      data: {
        dia: DIA,
        turmaId: turma.id,
        revisao: 0,
        faltas: faltoso
          ? [{ alunoId: faltoso.id, horarios: turma.horarios.map(({ id }) => id) }]
          : [],
        confirmarHistorico: true,
      },
    });
    expect(salva.status(), await salva.text()).toBe(200);
  }
  await page
    .getByRole("button", { name: "Atualizar tela", exact: true })
    .locator("visible=true")
    .first()
    .click();
  await expect(linha("Um B")).toHaveAccessibleName(/, salva às \d{2}:\d{2}, 1 falta$/);
  await expect(linha("Dois A")).toHaveAccessibleName(/, salva às \d{2}:\d{2}, todos presentes$/);
  await expect(linha("Dois B")).toHaveAccessibleName(/, sem chamada/);
  // O remanejado da série "Dois" também tem outra origem, mas a série não foi escolhida.
  await expect(painel.getByText(/^Pela turma original/)).toHaveText(
    "Pela turma original: E2E Painel Um A, 1 falta.",
  );

  await verPor(painel, "Semana");
  const semana = painel.getByRole("region", { name: "Faltas da semana por turma", exact: true });
  const naSemana = (turma: string) =>
    semana
      .getByRole("row", { name: new RegExp(`^E2E Painel ${turma}`) })
      .getByRole("cell")
      .nth(semanaDeChamada(DIA).indexOf(DIA));
  await expect(naSemana("Um B")).toContainText("1 falta, acima do esperado");
  await expect(naSemana("Dois A")).toContainText("0 faltas");
  await expect(naSemana("Dois B")).toContainText("sem chamada");

  await verPor(painel, "Dia");
  await linha("Dois B").click();
  const secao = page.getByRole("region", { name: "Fazer chamada", exact: true });
  await expect(
    secao.getByRole("button", { name: "Turma da chamada: E2E Painel Dois B", exact: true }),
  ).toBeVisible();
  await expect(secao.locator("#dia-frequencia")).toHaveAccessibleName(
    new RegExp(DIA.split("-").reverse().join("/")),
  );
});

test("conta os desistentes até o dia e abre o cadastro de alunos", async ({ page }) => {
  const painel = await abrirPainel(page);
  const desistentes = painel
    .getByRole("region", { name: "Desistentes", exact: true })
    .getByRole("button");
  await expect(desistentes).toContainText("E2E Painel Um A");
  await desistentes.click();
  await expect(page.getByRole("heading", { level: 1, name: "Alunos" })).toBeAttached();
  await expect(page.locator("main").first()).toHaveAttribute("data-visao", "gestao");
});

test("distingue dia sem chamada, com faltas, com todos presentes e feriado", async ({ page }) => {
  const [segunda, terca, quarta, quinta] = datasDoPainel(HOJE);
  await comBanco((cliente) =>
    cliente.query("insert into feriados (dia, nome, atualizado_em) values ($1, $2, now())", [
      quinta,
      FERIADO,
    ]),
  );
  const alunos = await alunosDaMassa(page);
  const chamados = ["Remanejado 1", "Aluno 2", "Remanejado 2"].map((nome) => alunos.get(nome));
  await page.route(`**/api/frequencias?de=${segunda}&ate=*`, (rota) =>
    rota.fulfill({
      json: {
        frequencias: chamados.flatMap((aluno, indice) => [
          chamada(aluno, terca, indice === 0 ? "F" : undefined),
          chamada(aluno, quarta),
        ]),
      },
    }),
  );
  await page.setViewportSize({ width: 320, height: 780 });
  const painel = await abrirPainel(page);
  await escolherDataNoPeriodo(page, "Escolher outro dia", segunda);
  const resumo = painel.getByRole("group", { name: "Resumo do dia", exact: true });
  await expect(resumo).toHaveText("Nenhuma chamada salva");

  await botaoDoDia(painel, terca).click();
  await expect(resumo).toContainText("33,3% de infrequência");
  await expect(resumo.getByText("Acima do limite", { exact: true })).toBeVisible();

  await botaoDoDia(painel, quarta).click();
  await expect(resumo).toContainText("0,0% de infrequência");
  await expect(resumo.getByText("Esperado", { exact: true })).toBeVisible();

  await botaoDoDia(painel, quinta).click();
  await expect(resumo).toHaveText(`Feriado: ${FERIADO}`);
  await expect(painel.getByRole("button", { name: /^Abrir a chamada de / })).toHaveCount(0);
  await conferirLargura(page);

  await verPor(painel, "Semana");
  const escola = painel.getByRole("row", { name: /^Escola/ }).getByRole("cell");
  await expect(escola).toHaveText(["", "33,3%", "0,0%", "", ""]);
  await conferirLargura(page);
});

test.describe("infrequência por período", () => {
  const doPeriodo = (de: string, ate: string) => (url: URL) =>
    url.pathname === "/api/frequencias" &&
    url.searchParams.get("de") === de &&
    url.searchParams.get("ate") === ate;
  const INICIO = `${HOJE.slice(0, 7)}-01`;

  async function abrirPeriodo(page: Page) {
    await abrirPainel(page);
    return abrirInfrequenciaPorPeriodo(page);
  }

  const gerar = (quadro: Locator) =>
    quadro.getByRole("button", { name: "Gerar gráfico", exact: true }).click();

  test("gera entre meses, filtra série e turma e conserva o resultado", async ({ page }) => {
    const alunos = await alunosDaMassa(page);
    const [um, dois] = [alunos.get("Remanejado 1"), alunos.get("Remanejado 2")];
    await page.route(doPeriodo("2026-08-31", "2026-09-01"), (rota) =>
      rota.fulfill({
        json: {
          frequencias: [
            chamada(um, "2026-08-31", "F"),
            chamada(um, "2026-09-01"),
            chamada(dois, "2026-09-01", "FJ"),
          ],
        },
      }),
    );
    const quadro = await abrirPeriodo(page);
    await escolherDataNoPeriodo(page, "Data inicial do gráfico", "2026-08-31");
    await escolherDataNoPeriodo(page, "Data final do gráfico", "2026-09-01");
    const turma = quadro.getByRole("combobox", { name: "Turma", exact: true });
    await expect(turma).toBeDisabled();
    await gerar(quadro);
    await quadro.locator("[data-grafico-sob-demanda]").scrollIntoViewIfNeeded();
    await expect(quadro.getByRole("img", { name: "Faltas do período por série" })).toBeVisible();
    await expect(quadro.getByText("De 31/08/2026 a 01/09/2026", { exact: true })).toBeVisible();
    const resumo = quadro.getByRole("group", { name: "Resumo do período" });
    await expect(resumo.locator("strong")).toHaveText(["2", "3", "0", "66,7%"]);

    await quadro.getByRole("combobox", { name: "Série", exact: true }).click();
    await page.getByRole("option", { name: "E2E Painel Um", exact: true }).click();
    await expect(resumo).toHaveCount(0);
    await turma.click();
    await page.getByRole("option", { name: "E2E Painel Um B", exact: true }).click();
    await gerar(quadro);
    await quadro.locator("[data-grafico-sob-demanda]").scrollIntoViewIfNeeded();
    await expect(
      quadro.getByRole("img", { name: "Faltas do período por turma da E2E Painel Um" }),
    ).toBeVisible();
    await expect(resumo.locator("strong")).toHaveText(["1", "2", "0", "50,0%"]);
    await expect(quadro.getByRole("table", { name: /^Legenda de / })).not.toContainText(
      "E2E Painel Dois",
    );

    await trocarVisao(page, "Chamada", "chamada");
    await trocarVisao(page, "Painel", "painel");
    await expect(resumo.locator("strong")).toHaveText(["1", "2", "0", "50,0%"]);
    await expect(turma).toContainText("E2E Painel Um B");
  });

  test("distingue período vazio, presença sem falta e falha com nova tentativa", async ({
    page,
  }) => {
    const alunos = await alunosDaMassa(page);
    let resposta: { status?: number; json: object } = { json: { frequencias: [] } };
    await page.route(doPeriodo(INICIO, HOJE), (rota) => rota.fulfill(resposta));
    const quadro = await abrirPeriodo(page);
    const resumo = quadro.getByRole("group", { name: "Resumo do período" });
    await gerar(quadro);
    await expect(quadro.getByText("Nenhuma chamada salva neste período e recorte")).toBeVisible();
    await expect(resumo).toContainText("Sem dados");

    resposta = { json: { frequencias: [chamada(alunos.get("Remanejado 1"), INICIO)] } };
    await gerar(quadro);
    await expect(
      quadro.getByText("Nenhuma falta registrada neste período e recorte"),
    ).toBeVisible();
    await expect(resumo).toContainText("0%");

    resposta = { status: 503, json: { error: "Não foi possível carregar o período." } };
    await gerar(quadro);
    await expect(quadro.getByRole("alert")).toHaveText("Não foi possível carregar o período.");
    await expect(resumo).toHaveCount(0);

    resposta = { json: { frequencias: [] } };
    await gerar(quadro);
    await expect(quadro.getByRole("alert")).toHaveCount(0);
    await expect(quadro.getByText("Nenhuma chamada salva neste período e recorte")).toBeVisible();
  });

  test("recusa intervalo invertido e maior que 366 dias sem consultar a API", async ({ page }) => {
    const consultas: string[] = [];
    page.on("request", (pedido) => {
      const { searchParams } = new URL(pedido.url());
      if (searchParams.get("ate") === "2026-08-31") consultas.push(pedido.url());
    });
    const quadro = await abrirPeriodo(page);
    // Define os dois extremos: o início padrão depende da data de execução.
    await escolherDataNoPeriodo(page, "Data inicial do gráfico", "2026-09-01");
    await escolherDataNoPeriodo(page, "Data final do gráfico", "2026-08-31");
    await gerar(quadro);
    await expect(quadro.getByRole("alert")).toHaveText(
      "A data final deve ser igual ou posterior à inicial.",
    );
    await escolherDataNoPeriodo(page, "Data inicial do gráfico", "2025-08-01");
    await gerar(quadro);
    await expect(quadro.getByRole("alert")).toHaveText(
      "O período é grande demais. Escolha até 366 dias.",
    );
    expect(consultas).toEqual([]);
  });

  test("no celular, os controles e o gráfico cabem em 360 pixels", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    const alunos = await alunosDaMassa(page);
    await page.route(doPeriodo(INICIO, HOJE), (rota) =>
      rota.fulfill({
        json: {
          frequencias: [
            chamada(alunos.get("Remanejado 1"), INICIO),
            chamada(alunos.get("Remanejado 2"), INICIO, "FJ"),
          ],
        },
      }),
    );
    const quadro = await abrirPeriodo(page);
    await gerar(quadro);
    // O gráfico só é montado quando chega perto da tela.
    await quadro.locator("[data-grafico-sob-demanda]").scrollIntoViewIfNeeded();
    const grafico = quadro.getByRole("img", { name: "Faltas do período por série" });
    await expect(grafico).toBeVisible();
    // A dica flutuante precisa continuar inteira na tela estreita.
    await grafico.hover({ position: { x: 88, y: 22 } });
    const dica = grafico.locator(".MuiChartsTooltip-root");
    await expect(dica).toBeVisible();
    await expect
      .poll(async () => {
        const caixa = await dica.boundingBox();
        return Boolean(caixa && caixa.x >= -1 && caixa.x + caixa.width <= 361);
      })
      .toBe(true);
    await conferirLargura(page);
  });
});
