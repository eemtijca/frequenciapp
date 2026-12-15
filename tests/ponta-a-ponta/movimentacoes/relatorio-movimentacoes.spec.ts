// Relatório de saídas e entradas: turmas, períodos civis, recuperação de rede e navegação móvel.
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Aluno, Turma } from "@/domain/frequencia";
import type {
  MovimentacaoRelatorio,
  RelatorioMovimentacoes,
} from "@/domain/relatorio-movimentacoes";
import { comBanco, criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import {
  aguardarHidratacao,
  conferirEsqueletoDaVisao,
  exporRelatorios,
  selecionarRelatorio,
} from "../helpers/pagina";

test.use({ serviceWorkers: "block" });
test.beforeAll(async () => {
  await criarMassaE2E();
  await comBanco((cliente) =>
    cliente.query(
      "insert into turmas (serie_id, nome) select id, 'B' from series where nome = 'E2E Ano'",
    ),
  );
});
test.afterAll(limparMassaE2E);

const ENDERECO = "**/api/relatorios/movimentacoes?**";

async function turmasDoTeste(page: Page) {
  const { turmas } = (await (await page.request.get("/api/turmas")).json()) as {
    turmas: Turma[];
  };
  const turmaA = turmas.find((turma) => turma.rotulo === "E2E Ano A");
  const turmaB = turmas.find((turma) => turma.rotulo === "E2E Ano B");
  if (!turmaA || !turmaB) throw new Error("Turmas do relatório não encontradas.");
  return [turmaA, turmaB];
}

function resultado(url: string, turmas: Turma[]): RelatorioMovimentacoes {
  const parametros = new URL(url).searchParams;
  const de = parametros.get("de") ?? "";
  const ate = parametros.get("ate") ?? "";
  const filtro = parametros.get("turmaId");
  const grupos = turmas.map((turma, indice) => {
    const movimentacoes: MovimentacaoRelatorio[] = [
      {
        id: `e2e-saida-${indice}`,
        tipo: "SAIDA",
        alunoId: `e2e-aluno-${indice}`,
        alunoNome: `E2E Estudante da turma ${turma.nome}`,
        dia: de,
        horario: "10:15",
        momento: "aula_3",
        motivo: "Consulta de acompanhamento",
        responsavel: "E2E Coordenação",
      },
    ];
    if (indice === 0)
      movimentacoes.push({
        id: "e2e-entrada-a",
        tipo: "ENTRADA",
        alunoId: "e2e-outro-aluno",
        alunoNome: "E2E Estudante com nome completo para conferir a largura no celular",
        dia: ate,
        horario: "08:05",
        momento: "aula_2",
        motivo: "Atraso do transporte escolar",
        responsavel: "E2E Secretaria",
      });
    return {
      turmaId: turma.id,
      turmaRotulo: turma.rotulo,
      saidas: 1,
      entradas: indice === 0 ? 1 : 0,
      total: movimentacoes.length,
      movimentacoes,
    };
  });
  const selecionadas = grupos.filter((grupo) => !filtro || grupo.turmaId === filtro);
  return {
    de,
    ate,
    totais: selecionadas.reduce(
      (total, grupo) => ({
        saidas: total.saidas + grupo.saidas,
        entradas: total.entradas + grupo.entradas,
        total: total.total + grupo.total,
      }),
      { saidas: 0, entradas: 0, total: 0 },
    ),
    turmas: selecionadas,
  };
}

async function abrir(page: Page) {
  await page.goto("/");
  await aguardarHidratacao(page);
  await selecionarRelatorio(page, "Saídas e Entradas");
  return page.getByRole("region", { name: "Relatório de saídas e entradas", exact: true });
}

function totais(painel: Locator) {
  return painel.locator("dl").first().locator("dd");
}

async function escolherDia(page: Page, painel: Locator, rotulo: string, dia: string) {
  await painel.getByRole("button", { name: new RegExp(`^${rotulo}:`) }).click();
  const calendario = page.getByRole("dialog", { name: rotulo, exact: true });
  const data = new Date(`${dia}T12:00:00Z`);
  const mes = new Intl.DateTimeFormat("pt-BR", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(data);
  const mesCompleto = `${mes.charAt(0).toUpperCase()}${mes.slice(1)}`;
  for (let indice = 0; indice < 60; indice += 1) {
    if (await calendario.getByRole("group", { name: `Dias de ${mesCompleto}` }).count()) break;
    const grade = calendario.getByRole("group", { name: /^Dias de / });
    const anterior = await grade.getAttribute("aria-label");
    await calendario.getByRole("button", { name: "Mês anterior", exact: true }).click();
    await expect(grade).not.toHaveAttribute("aria-label", anterior ?? "");
  }
  const dataCompleta = new Intl.DateTimeFormat("pt-BR", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(data);
  await calendario.getByRole("button", { name: new RegExp(`^${dataCompleta}(,|$)`) }).click();
  await expect(calendario).toHaveCount(0);
}

test("agrupa duas turmas, filtra os registros e mantém os destinos legíveis no celular", async ({
  page,
}, info) => {
  const turmas = await turmasDoTeste(page);
  await page.route(ENDERECO, (rota) =>
    rota.fulfill({ json: resultado(rota.request().url(), turmas) }),
  );
  const painel = await abrir(page);
  await expect(totais(painel)).toHaveText(["2", "1"]);
  const grupoA = painel.getByRole("region", { name: "Turma E2E Ano A", exact: true });
  const grupoB = painel.getByRole("region", { name: "Turma E2E Ano B", exact: true });
  await expect(grupoA.getByRole("listitem")).toHaveCount(2);
  await expect(grupoB.getByRole("listitem")).toHaveCount(1);
  await expect(grupoA).toContainText("Atraso do transporte escolar");
  await expect(grupoA).toContainText("E2E Secretaria");

  const opcao = (nav: Locator, name: string) =>
    name === "Saídas e Entradas"
      ? nav.getByRole("button", { name: "Relatório de saídas e entradas", exact: true })
      : nav.getByRole("button", { name, exact: true });
  const menu = page.getByRole("dialog", { name: "Mais", exact: true });
  for (const largura of [360, 320]) {
    await page.setViewportSize({ width: largura, height: 780 });
    const nav = await exporRelatorios(page);
    const destino = opcao(nav, "Saídas e Entradas");
    await expect(destino).toHaveAttribute("aria-current", "page");
    const rotulo = destino.getByText("Saídas e Entradas", { exact: true });
    await expect(rotulo).toBeVisible();
    expect(await rotulo.evaluate((elemento) => elemento.scrollWidth <= elemento.clientWidth)).toBe(
      true,
    );
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    const seletor = painel.getByRole("button", { name: /^Data do relatório:/ });
    expect(
      await seletor.locator(".numerais-tabulares").evaluate((elemento) => {
        const botao = elemento.closest("button")?.getBoundingClientRect();
        const caixa = elemento.getBoundingClientRect();
        return Boolean(botao && caixa.left >= botao.left && caixa.right <= botao.right);
      }),
    ).toBe(true);
  }
  const nav = await exporRelatorios(page);
  await opcao(nav, "Saídas e Entradas").focus();
  await expect(opcao(nav, "Saídas e Entradas")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(opcao(nav, "Por aluno")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect(page.getByRole("heading", { name: "Por aluno", exact: true })).toBeFocused();
  await exporRelatorios(page);
  await opcao(nav, "Por aluno").focus();
  await expect(opcao(nav, "Por aluno")).toHaveAttribute("aria-current", "page");
  await expect(opcao(nav, "Por aluno")).toBeFocused();
  await expect(opcao(nav, "Saídas e Entradas")).not.toHaveAttribute("aria-current");
  await page.keyboard.press("Tab");
  await expect(opcao(nav, "Saídas e Entradas")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(menu).toBeHidden();
  await expect(
    painel.getByRole("heading", { name: "Saídas e Entradas", exact: true }),
  ).toBeFocused();
  await exporRelatorios(page);
  await expect(opcao(nav, "Saídas e Entradas")).toHaveAttribute("aria-current", "page");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  await painel.getByRole("combobox", { name: "Turma do relatório de movimentações" }).click();
  await page.getByRole("option", { name: "E2E Ano B", exact: true }).click();
  await expect(totais(painel)).toHaveText(["1", "0"]);
  await expect(grupoA).toHaveCount(0);
  await expect(grupoB).toBeVisible();
  await page.screenshot({
    path: info.outputPath(`relatorio-movimentacoes-${info.project.name}.png`),
  });
});

test("consulta dia, semana completa entre meses e período personalizado com fins de semana", async ({
  page,
}) => {
  const turmas = await turmasDoTeste(page);
  const consultas: { de: string; ate: string }[] = [];
  await page.route(ENDERECO, (rota) => {
    const dados = resultado(rota.request().url(), turmas);
    consultas.push({ de: dados.de, ate: dados.ate });
    if (dados.de !== dados.ate) {
      const grupo = dados.turmas[0];
      const saida = grupo?.movimentacoes[0];
      if (saida) {
        const sabado = new Date(`${dados.ate}T12:00:00Z`);
        sabado.setUTCDate(sabado.getUTCDate() - 1);
        saida.dia = sabado.toISOString().slice(0, 10);
        saida.motivo = "E2E Saída de sábado";
      }
      const entrada = grupo?.movimentacoes[1];
      if (entrada) entrada.motivo = "E2E Entrada de domingo";
    }
    return rota.fulfill({ json: dados });
  });
  const painel = await abrir(page);
  await expect(totais(painel)).toHaveText(["2", "1"]);
  const hoje = consultas[0]?.de;
  if (!hoje) throw new Error("Consulta inicial do relatório não recebida.");
  expect(consultas[0]?.ate).toBe(hoje);
  await expect(painel.getByRole("button", { name: "Dia", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await painel.getByRole("button", { name: "Semana", exact: true }).click();
  const segundaAtual = new Date(`${hoje}T12:00:00Z`);
  segundaAtual.setUTCDate(segundaAtual.getUTCDate() - ((segundaAtual.getUTCDay() + 6) % 7));
  await expect
    .poll(() => consultas.at(-1))
    .toEqual({ de: segundaAtual.toISOString().slice(0, 10), ate: hoje });
  await expect(
    painel.getByRole("button", { name: "Próxima semana do relatório", exact: true }),
  ).toBeDisabled();

  const fronteira = new Date(Date.UTC(Number(hoje.slice(0, 4)) - 1, 8, 1, 12));
  if (fronteira.getUTCDay() === 1) fronteira.setUTCMonth(9);
  const inicio = new Date(fronteira);
  inicio.setUTCDate(inicio.getUTCDate() - ((inicio.getUTCDay() + 6) % 7));
  const fim = new Date(inicio);
  fim.setUTCDate(fim.getUTCDate() + 6);
  const de = inicio.toISOString().slice(0, 10);
  const ate = fim.toISOString().slice(0, 10);
  expect(de.slice(0, 7)).not.toBe(ate.slice(0, 7));
  await escolherDia(page, painel, "Data do relatório", fronteira.toISOString().slice(0, 10));
  await expect.poll(() => consultas.at(-1)).toEqual({ de, ate });
  await expect(painel.getByText("E2E Saída de sábado", { exact: true })).toBeVisible();
  await expect(painel.getByText("E2E Entrada de domingo", { exact: true })).toBeVisible();
  await painel.getByRole("button", { name: "Período personalizado", exact: true }).click();
  await escolherDia(page, painel, "Data inicial do relatório", de);
  await escolherDia(page, painel, "Data final do relatório", ate);
  await expect.poll(() => consultas.at(-1)).toEqual({ de, ate });
  await expect(painel.getByText("E2E Entrada de domingo", { exact: true })).toBeVisible();
});

test("oculta dados antigos na falha, permite tentar novamente e distingue o período vazio", async ({
  page,
}) => {
  // As respostas são interceptadas: este cenário cobre erro HTTP e recuperação online.
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => true }));
  const turmas = await turmasDoTeste(page);
  let estado: "dados" | "erro" | "vazio" = "dados";
  await page.route(ENDERECO, (rota) => {
    if (estado === "erro")
      return rota.fulfill({ status: 503, json: { error: "E2E Falha temporária do relatório." } });
    const dados = resultado(rota.request().url(), estado === "vazio" ? [] : turmas);
    return rota.fulfill({ json: dados });
  });
  const painel = await abrir(page);
  await expect(totais(painel)).toHaveText(["2", "1"]);
  estado = "erro";
  const [falha] = await Promise.all([
    page.waitForResponse(
      (item) =>
        item.request().method() === "GET" &&
        new URL(item.url()).pathname === "/api/relatorios/movimentacoes",
    ),
    painel.getByRole("button", { name: "Dia anterior do relatório", exact: true }).click(),
  ]);
  expect(falha.status()).toBe(503);
  await expect(painel.getByRole("status")).toContainText("E2E Falha temporária do relatório.");
  await expect(totais(painel)).toHaveCount(0);
  await expect(painel.getByRole("region", { name: /^Turma / })).toHaveCount(0);
  estado = "dados";
  const [resposta] = await Promise.all([
    page.waitForResponse((item) => item.request().method() === "GET" && item.url() === falha.url()),
    page.getByRole("button", { name: "Atualizar tela", exact: true }).first().click(),
  ]);
  expect(resposta.status()).toBe(200);
  await expect(totais(painel)).toHaveText(["2", "1"]);
  await expect(painel.getByText("E2E Falha temporária do relatório.", { exact: true })).toHaveCount(
    0,
  );
  estado = "vazio";
  await painel.getByRole("button", { name: "Dia anterior do relatório", exact: true }).click();
  await expect(totais(painel)).toHaveText(["0", "0"]);
  await expect(painel.getByText(/Nenhuma saída ou entrada/)).toBeVisible();
  await expect(painel.getByText("E2E Falha temporária do relatório.", { exact: true })).toHaveCount(
    0,
  );
});

test("uma resposta atrasada não substitui o dia escolhido depois", async ({ page }) => {
  const turmas = await turmasDoTeste(page);
  let atrasar = false;
  let urlAntiga = "";
  let liberar: () => void = () => undefined;
  let concluir: () => void = () => undefined;
  const espera = new Promise<void>((resolver) => {
    liberar = resolver;
  });
  const respostaEntregue = new Promise<void>((resolver) => {
    concluir = resolver;
  });
  await page.route(ENDERECO, async (rota) => {
    const dados = resultado(rota.request().url(), turmas);
    const antiga = atrasar && !urlAntiga;
    if (antiga) {
      urlAntiga = rota.request().url();
      await espera;
    }
    for (const grupo of dados.turmas)
      for (const item of grupo.movimentacoes)
        item.motivo = antiga ? "E2E Resposta antiga" : "E2E Resposta vigente";
    try {
      await rota.fulfill({ json: dados });
    } finally {
      if (antiga) concluir();
    }
  });
  try {
    const painel = await abrir(page);
    await expect(totais(painel)).toHaveText(["2", "1"]);
    atrasar = true;
    await painel.getByRole("button", { name: "Dia anterior do relatório", exact: true }).click();
    await expect.poll(() => urlAntiga).not.toBe("");
    await expect(totais(painel)).toHaveCount(0);
    await painel.getByRole("button", { name: "Dia anterior do relatório", exact: true }).click();
    await expect(painel.getByText("E2E Resposta vigente", { exact: true })).toHaveCount(3);
    liberar();
    await respostaEntregue;
    await page.evaluate(
      () =>
        new Promise<void>((resolver) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolver())),
        ),
    );
    await expect(painel.getByText("E2E Resposta antiga", { exact: true })).toHaveCount(0);
    await expect(painel.getByText("E2E Resposta vigente", { exact: true })).toHaveCount(3);
  } finally {
    liberar();
  }
});

for (const { ambiente, viewport, movel } of [
  { ambiente: "desktop", viewport: { width: 1280, height: 900 }, movel: false },
  { ambiente: "celular", viewport: { width: 390, height: 844 }, movel: true },
]) {
  test(`ao voltar à aba, aguarda dados novos sem exibir os totais da visita anterior (${ambiente})`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const turmas = await turmasDoTeste(page);
    let consultas = 0;
    let repetir = false;
    let liberar: () => void = () => undefined;
    const espera = new Promise<void>((resolver) => {
      liberar = resolver;
    });
    await page.route(ENDERECO, async (rota) => {
      consultas += 1;
      const dados = resultado(rota.request().url(), turmas);
      // A primeira visita pode consultar duas vezes no modo estrito do desenvolvimento.
      // Só a volta à aba espera e troca os totais.
      if (repetir) {
        await espera;
        dados.turmas = dados.turmas.filter((grupo) => grupo.turmaRotulo === "E2E Ano B");
        dados.totais = { saidas: 1, entradas: 0, total: 1 };
      }
      await rota.fulfill({ json: dados });
    });
    try {
      const painel = await abrir(page);
      await expect(totais(painel)).toHaveText(["2", "1"]);
      await expect(painel).toHaveAttribute("aria-busy", "false");
      const iniciais = consultas;
      expect(iniciais).toBeGreaterThan(0);
      repetir = true;
      await selecionarRelatorio(page, "Histórico");
      await expect(painel).toBeHidden();
      await page.evaluate(
        () =>
          new Promise<void>((resolver) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolver())),
          ),
      );
      expect(consultas).toBe(iniciais);
      // A resposta fica retida até depois das asserções de carregamento.
      const nav = await exporRelatorios(page);
      const gaveta = page.getByRole("dialog", {
        name: "Mais",
        exact: true,
        includeHidden: true,
      });
      if (movel) await expect(gaveta).toBeVisible();
      await nav
        .getByRole("button", {
          name: movel ? "Relatório de saídas e entradas" : "Saídas e Entradas",
          exact: true,
        })
        .click();
      if (movel) await expect(gaveta).not.toBeAttached();
      await expect.poll(() => consultas).toBe(iniciais + 1);
      const conteudo = page.locator('main#conteudo[data-visao="relatorios"]');
      const pager = conteudo.locator('[data-pager="principal"]');
      const alvo = pager.locator('section[aria-label="Relatório de saídas e entradas"]');
      await expect(pager).toHaveAttribute("aria-busy", "true");
      await expect(pager).toHaveAttribute("inert", "");
      await conferirEsqueletoDaVisao(conteudo);
      if (!movel) {
        const barra = page.getByRole("complementary", {
          name: "Navegação do aplicativo",
          exact: true,
        });
        await expect(barra).toBeVisible();
        await barra.getByRole("button", { name: "Histórico", exact: true }).click({ trial: true });
      }
      await expect(alvo).toHaveAttribute("aria-busy", "true");
      await expect(totais(alvo)).toHaveCount(0);
      await expect(alvo.locator('section[aria-label^="Turma "]')).toHaveCount(0);
      liberar();
      await expect(painel).toBeVisible();
      await expect(totais(painel)).toHaveText(["1", "0"]);
      await expect(painel).toHaveAttribute("aria-busy", "false");
      await expect(
        painel.getByRole("region", { name: "Turma E2E Ano B", exact: true }),
      ).toBeVisible();
      await expect(
        painel.getByRole("region", { name: "Turma E2E Ano A", exact: true }),
      ).toHaveCount(0);
    } finally {
      liberar();
    }
  });
}

test("agrupa por aluno, escolhe o aluno na relação da turma e filtra duas ou mais", async ({
  page,
  isMobile,
}, testInfo) => {
  const turmas = await turmasDoTeste(page);
  const { alunos } = (await (await page.request.get("/api/alunos")).json()) as {
    alunos: Aluno[];
  };
  const doTeste = alunos
    .filter((aluno) => aluno.turmaId === turmas[0]?.id)
    .sort((a, b) => a.ordem - b.ordem);
  const [ana, bruno] = doTeste;
  if (!ana || !bruno) throw new Error("Alunos do relatório não encontrados.");
  const registro = (extra: Partial<MovimentacaoRelatorio>): MovimentacaoRelatorio => ({
    id: "e2e-m",
    tipo: "SAIDA",
    alunoId: ana.id,
    alunoNome: ana.nome,
    dia: "2026-10-05",
    horario: "09:00",
    momento: "aula_3",
    motivo: "Consulta de acompanhamento",
    responsavel: "E2E Coordenação",
    ...extra,
  });
  const movimentosA = [
    registro({ id: "e2e-m1" }),
    registro({ id: "e2e-m2", tipo: "ENTRADA", dia: "2026-10-06", motivo: "Atraso do ônibus" }),
    registro({ id: "e2e-m3", alunoId: bruno.id, alunoNome: bruno.nome }),
  ];
  await page.route(ENDERECO, (rota) =>
    rota.fulfill({
      json: {
        de: "2026-10-05",
        ate: "2026-10-06",
        totais: { saidas: 2, entradas: 1, total: 3 },
        turmas: [
          {
            turmaId: turmas[0]?.id ?? "",
            turmaRotulo: "E2E Ano A",
            saidas: 2,
            entradas: 1,
            total: 3,
            movimentacoes: movimentosA,
          },
        ],
      } satisfies RelatorioMovimentacoes,
    }),
  );
  const painel = await abrir(page);
  await expect(painel.getByRole("region", { name: "Turma E2E Ano A", exact: true })).toBeVisible();

  const porAluno = painel.getByRole("button", { name: "Por aluno", exact: true });
  await porAluno.click();
  await expect(porAluno).toHaveAttribute("aria-pressed", "true");
  const grupoAna = painel.getByRole("region", { name: `Aluno ${ana.nome}`, exact: true });
  const grupoBruno = painel.getByRole("region", { name: `Aluno ${bruno.nome}`, exact: true });
  await expect(painel.getByRole("region", { name: /^Turma / })).toHaveCount(0);
  await expect(grupoAna.getByText("1 saída", { exact: true })).toBeVisible();
  await expect(grupoAna.getByText("1 entrada", { exact: true })).toBeVisible();
  await expect(grupoAna.getByRole("listitem")).toHaveCount(2);
  await expect(grupoAna).toContainText("Atraso do ônibus");
  await expect(grupoBruno.getByText("1 saída", { exact: true })).toBeVisible();
  await expect(grupoBruno.getByText("0 entradas", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 360, height: 780 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);

  // O campo lista os alunos da turma escolhida, em vez de pedir o nome digitado.
  await expect(painel.getByRole("searchbox")).toHaveCount(0);
  const seletor = painel.getByRole("combobox", { name: "Aluno do relatório de movimentações" });
  await painel.getByRole("combobox", { name: "Turma do relatório de movimentações" }).click();
  await page.getByRole("option", { name: "E2E Ano A", exact: true }).click();
  await seletor.click();
  await expect(page.getByRole("option", { name: "Todos os alunos", exact: true })).toBeVisible();
  for (const aluno of doTeste)
    await expect(page.getByRole("option", { name: aluno.nome, exact: true })).toBeVisible();
  const busca = seletor;
  if (isMobile) await busca.tap();
  else await busca.click();
  await expect(busca).toBeFocused();
  // O navegador emulado não abre teclado virtual; a altura menor reproduz seu resize.
  await page.setViewportSize({ width: 360, height: 500 });
  await expect(busca).toBeVisible({ timeout: 2_000 });
  await expect(busca).toBeFocused();
  await busca.press("Control+A");
  await busca.pressSequentially(bruno.nome);
  await expect(busca).toHaveValue(bruno.nome);
  await expect(busca).toBeFocused();
  await expect(page.getByRole("option", { name: ana.nome, exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("busca-aberta.png") });
  await page.getByRole("option", { name: bruno.nome, exact: true }).click();
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(grupoAna).toHaveCount(0);
  await expect(grupoBruno).toBeVisible();

  await painel.getByRole("combobox", { name: "Turma do relatório de movimentações" }).click();
  await page.getByRole("option", { name: "Todas as turmas", exact: true }).click();
  await seletor.click();
  await busca.press("Control+A");
  await busca.fill("E2E Nome inexistente");
  await expect(page.getByText("Nenhuma opção encontrada.", { exact: true })).toBeVisible();
  await busca.press("Enter");
  await expect(busca).toBeVisible();
  await busca.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(seletor).toBeFocused();
  await expect(grupoBruno).toBeVisible();
  await seletor.press("ArrowDown");
  await busca.press("Control+A");
  await busca.pressSequentially("Aluno");
  const opcao = page.getByRole("option").nth(1);
  const proximo = (await opcao.innerText()).trim();
  await opcao.click();
  await expect(busca).toHaveValue(proximo);
  await expect(seletor).toBeFocused();
  await seletor.click();
  await busca.fill("Todos os alunos");
  await busca.press("Enter");
  // No WebKit móvel o popover pode ser reaberto pelo foco depois da escolha;
  // Escape o fecha sem desfazer o aluno selecionado.
  await busca.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(grupoAna).toBeVisible();

  await painel.getByRole("combobox", { name: "Filtro de alunos do relatório" }).click();
  await page.getByRole("option", { name: "Duas ou mais no período", exact: true }).click();
  await expect(grupoAna).toBeVisible();
  await expect(grupoBruno).toHaveCount(0);

  await painel.getByRole("button", { name: "Por turma", exact: true }).click();
  await expect(painel.getByRole("region", { name: "Turma E2E Ano A", exact: true })).toBeVisible();
  await expect(painel.getByRole("region", { name: /^Aluno / })).toHaveCount(0);
});
