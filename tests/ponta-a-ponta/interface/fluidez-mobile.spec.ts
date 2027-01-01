// Regressões de fluidez no celular: busca, relatórios, foco e rolagem dos controles.
import { selecionarCadastroGestao } from "../../helpers/categorias-configuracoes";
import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { mesSeguinte, rotuloData } from "@/domain/frequencia";
import { escolherAcaoAluno, gatilhoAcoesAluno } from "../../helpers/acoes-aluno";
import { comBanco } from "../helpers/banco";
import { escolherMesNoPeriodo } from "../helpers/calendario";
import { diaCorrente } from "../helpers/dia";
import { diasEscolaresDaFixture } from "../helpers/dias-escolares-fixture";
import {
  selecionarRelatorio,
  abrirDiaSeResumo,
  aguardarHidratacao,
  escolherDataNoPeriodo,
  escolherTurmaNaGrade,
  trocarVisao,
} from "../helpers/pagina";

const serie = "E2E Fluidez";
const turmaA = `${serie} A`;
const alvaro = "E2E Fluidez Álvaro";
const bruna = "E2E Fluidez Bruna";
const caio = "E2E Fluidez Caio";
let mesFixture: string;
let diasFixture: [string, string];
let serieId: string | undefined;

test.use({ viewport: { width: 360, height: 740 }, serviceWorkers: "block" });

async function limpar(): Promise<void> {
  if (!serieId) return;
  await comBanco(async (banco) => {
    await banco.query(
      "delete from frequencias where turma_id in (select id from turmas where serie_id = $1)",
      [serieId],
    );
    await banco.query(
      "delete from alunos where turma_id in (select id from turmas where serie_id = $1)",
      [serieId],
    );
    await banco.query(
      "delete from horarios where turma_id in (select id from turmas where serie_id = $1)",
      [serieId],
    );
    await banco.query("delete from turmas where serie_id = $1", [serieId]);
    await banco.query("delete from series where id = $1", [serieId]);
  });
}

test.beforeEach(async () => {
  serieId = undefined;
  const [primeiroDia, segundoDia] = await diasEscolaresDaFixture(2);
  if (!primeiroDia || !segundoDia)
    throw new Error("A fixture de Alunos exige dois dias escolares.");
  diasFixture = [primeiroDia, segundoDia];
  mesFixture = primeiroDia.slice(0, 7);
  await comBanco(async (banco) => {
    const existente = await banco.query("select 1 from series where nome = $1", [serie]);
    if (existente.rowCount)
      throw new Error("Série da fixture já existe; nenhum dado foi removido.");
    const novoId = randomUUID();
    const criada = await banco.query<{ id: string }>(
      "insert into series (id, nome, ordem) values ($1, $2, 98) returning id",
      [novoId, serie],
    );
    serieId = novoId;
    const turmas = await banco.query<{ id: string; nome: string }>(
      "insert into turmas (nome, serie_id) values ('A', $1), ('B', $1) returning id, nome",
      [criada.rows[0]?.id],
    );
    const idA = turmas.rows.find((turma) => turma.nome === "A")?.id;
    const idB = turmas.rows.find((turma) => turma.nome === "B")?.id;
    if (!idA || !idB) throw new Error("Turmas sintéticas não encontradas.");
    const aula = await banco.query<{ id: string }>(
      "insert into horarios (turma_id, ordem, inicio, fim, dias_semana, ativo) values ($1, 1, '00:00', '23:59', '{1,2,3,4,5,6}', true) returning id",
      [idA],
    );
    await banco.query(
      "insert into alunos (nome, turma_id, turma_original_id, ordem) values ($1, $4, $4, 3), ($2, $4, $4, 1), ($3, $4, $4, 2)",
      [alvaro, bruna, caio, idA],
    );
    await banco.query(
      "insert into alunos (nome, turma_id, turma_original_id, ordem) select 'E2E Fluidez Lista ' || lpad(n::text, 2, '0'), $1, $1, n from generate_series(1, 32) n",
      [idB],
    );
    for (const [dia, justificativa] of [
      [diasFixture[0], null],
      [diasFixture[1], "D"],
    ] as const) {
      const frequencia = await banco.query<{ id: string }>(
        "insert into frequencias (turma_id, dia, atualizado_em) values ($1, $2::date, now()) returning id",
        [idA, dia],
      );
      await banco.query(
        "insert into alunos_chamada (frequencia_id, aluno_id) select $1, id from alunos where turma_id = $2",
        [frequencia.rows[0]?.id, idA],
      );
      await banco.query(
        "insert into faltas (frequencia_id, aluno_id, horario_id, justificativa) select $1, id, $2, $3 from alunos where turma_id = $4 and nome = $5",
        [frequencia.rows[0]?.id, aula.rows[0]?.id, justificativa, idA, alvaro],
      );
    }
  });
});
test.afterEach(limpar);

async function abrirGestaoAlunos(page: Page): Promise<Locator> {
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Gestão", "gestao");
  await selecionarCadastroGestao(page, "Alunos");
  return page.getByRole("region", { name: "Gestão da escola", exact: true });
}

async function escolherTurmaNoRelatorio(page: Page, relatorio: Locator, turma: string) {
  await relatorio.getByRole("combobox", { name: "Turma do relatório", exact: true }).click();
  await page.getByRole("option", { name: turma, exact: true }).click();
}

async function aguardarQuadros(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolver) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolver())),
      ),
  );
}

function painelDaTela(page: Page): Locator {
  return page.locator('[data-pager="principal"] > section:not([hidden])');
}

async function posicaoDaTela(page: Page): Promise<{ painel: number; janela: number }> {
  return {
    painel: await painelDaTela(page).evaluate((elemento) => elemento.scrollTop),
    janela: await page.evaluate(() => window.scrollY),
  };
}

test("buscar sem acento e limpar conserva a ordem do cadastro e permite editar", async ({
  page,
}) => {
  const painel = await abrirGestaoAlunos(page);
  const grupo = painel.locator(`tbody[data-turma="${turmaA}"]`);
  const nomes = grupo.getByRole("rowheader").locator("p");
  await expect(nomes).toHaveText([bruna, caio, alvaro]);
  const busca = painel.getByRole("searchbox", {
    name: "Buscar aluno",
    exact: true,
  });
  await busca.pressSequentially("alvaro");
  await expect(busca).toBeFocused();
  await expect(nomes).toHaveText([alvaro]);
  await expect(painel.getByRole("button", { name: "Limpar busca", exact: true })).toHaveCount(1);
  await painel.getByRole("button", { name: "Limpar busca", exact: true }).click();
  await expect(nomes).toHaveText([bruna, caio, alvaro]);
  await escolherAcaoAluno(grupo, alvaro, "Editar");
  const dialogo = page.getByRole("dialog", {
    name: `Editar ${alvaro}`,
    exact: true,
  });
  await expect(dialogo.getByRole("textbox", { name: "Nome", exact: true })).toHaveValue(alvaro);
  await dialogo.getByRole("combobox", { name: "Turma atual", exact: true }).click();
  const filtro = dialogo.getByRole("combobox", { name: "Turma atual", exact: true });
  await filtro.pressSequentially("e2e fluidez");
  await expect(
    page.getByRole("listbox", { name: "Opções", exact: true }).getByRole("option"),
  ).toHaveCount(2);
  await filtro.press("Escape");
  await expect(dialogo).toBeVisible();
  await expect(dialogo.getByRole("combobox", { name: "Turma atual", exact: true })).toBeFocused();
  await dialogo.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText("Aluno atualizado.", { exact: true })).toBeVisible();
  await expect(gatilhoAcoesAluno(painel, alvaro)).toBeVisible();
});

test("selecionar todos respeita a busca e a edição usa os dados atuais da linha", async ({
  page,
}) => {
  const painel = await abrirGestaoAlunos(page);
  const busca = painel.getByRole("searchbox", {
    name: "Buscar aluno",
    exact: true,
  });
  await busca.fill("alvaro");
  await painel.getByRole("button", { name: "Definir origem", exact: true }).click();
  await painel.getByRole("button", { name: "Selecionar todos", exact: true }).click();
  await expect(painel.getByText("1 aluno selecionado", { exact: true })).toBeVisible();
  await expect(
    painel.getByRole("button", { name: `Selecionar ${alvaro}`, exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await painel.getByRole("button", { name: "Limpar busca", exact: true }).click();
  await expect(
    painel.getByRole("button", { name: `Selecionar ${bruna}`, exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  await expect(
    painel.getByRole("button", { name: `Selecionar ${caio}`, exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  await expect(
    painel.getByRole("button", {
      name: /^Selecionar E2E Fluidez/,
      pressed: true,
    }),
  ).toHaveCount(1);
  await painel.getByRole("button", { name: "Cancelar", exact: true }).click();

  await busca.fill("bruna");
  await painel.getByRole("button", { name: "Definir origem", exact: true }).click();
  await painel.getByRole("button", { name: "Selecionar todos", exact: true }).click();
  await expect(painel.getByText("1 aluno selecionado", { exact: true })).toBeVisible();
  await painel.getByRole("button", { name: "Limpar busca", exact: true }).click();
  await expect(
    painel.getByRole("button", { name: `Selecionar ${bruna}`, exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    painel.getByRole("button", { name: `Selecionar ${alvaro}`, exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  await expect(
    painel.getByRole("button", {
      name: /^Selecionar E2E Fluidez/,
      pressed: true,
    }),
  ).toHaveCount(1);
  await painel.getByRole("button", { name: "Cancelar", exact: true }).click();

  await escolherAcaoAluno(painel, alvaro, "Editar");
  const primeiro = page.getByRole("dialog", {
    name: `Editar ${alvaro}`,
    exact: true,
  });
  await expect(primeiro.getByRole("textbox", { name: "Nome", exact: true })).toHaveValue(alvaro);
  await primeiro.getByRole("button", { name: "Cancelar", exact: true }).click();
  await escolherAcaoAluno(painel, bruna, "Editar");
  const dialogo = page.getByRole("dialog", {
    name: `Editar ${bruna}`,
    exact: true,
  });
  const nome = dialogo.getByRole("textbox", { name: "Nome", exact: true });
  await expect(nome).toHaveValue(bruna);
  const atualizado = `${bruna} Revisada`;
  await nome.fill(atualizado);
  await dialogo.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText("Aluno atualizado.", { exact: true })).toBeVisible();
  await escolherAcaoAluno(painel, atualizado, "Editar");
  const reaberto = page.getByRole("dialog", {
    name: `Editar ${atualizado}`,
    exact: true,
  });
  await expect(reaberto.getByRole("textbox", { name: "Nome", exact: true })).toHaveValue(
    atualizado,
  );
  await reaberto.getByRole("button", { name: "Cancelar", exact: true }).click();
});

test("Por aluno: a busca conserva o número da Chamada, os totais e o detalhe do mês", async ({
  page,
}) => {
  await page.goto("/");
  await aguardarHidratacao(page);
  const relatorio = await selecionarRelatorio(page, "Por aluno");
  await escolherMesNoPeriodo(page, relatorio, "Mês do relatório", mesFixture);
  await escolherTurmaNoRelatorio(page, relatorio, turmaA);
  const linhas = relatorio.getByRole("listitem");
  await expect(linhas).toHaveText([
    `01${bruna}Sem faltas no mês`,
    `02${caio}Sem faltas no mês`,
    `03${alvaro}No mês: 1 F, 1 FJ`,
  ]);
  const busca = relatorio.getByRole("searchbox", { name: "Buscar aluno", exact: true });
  await busca.pressSequentially("fluidez alvaro");
  await expect(busca).toBeFocused();
  await expect(linhas).toHaveText([`03${alvaro}${turmaA}. No mês: 1 F, 1 FJ`]);
  const aluno = linhas.getByRole("button");
  await aluno.click();
  const detalhe = page.getByRole("dialog", { name: alvaro, exact: true });
  await expect(detalhe).toHaveAccessibleDescription(`${turmaA}, número 3`);
  const dia = (iso: string) => new RegExp(`, ${Number(iso.slice(8))}(?!\\d)`);
  const faltas = detalhe.getByRole("list", { name: "Faltas", exact: true }).getByRole("listitem");
  await expect(faltas).toHaveCount(2);
  await expect(faltas.filter({ hasText: "Sem justificativa" })).toHaveText(dia(diasFixture[0]));
  await expect(faltas.filter({ hasNotText: "Sem justificativa" })).toHaveText(dia(diasFixture[1]));
  await detalhe.getByRole("button", { name: "Fechar", exact: true }).click();
  await expect(aluno).toBeFocused();
  await relatorio.getByRole("button", { name: "Limpar busca", exact: true }).click();
  await expect(linhas).toHaveCount(3);
});

test("a grade suspende a consulta fora da aba e a retoma conservando turma, período e busca", async ({
  page,
}) => {
  const consultas: string[] = [];
  const consultaDeUmDia = (urlTexto: string): boolean => {
    const url = new URL(urlTexto);
    const de = url.searchParams.get("de");
    const ate = url.searchParams.get("ate");
    return url.pathname === "/api/frequencias" && de !== null && de === ate;
  };
  page.on("request", (pedido) => {
    if (consultaDeUmDia(pedido.url())) consultas.push(pedido.url());
  });
  await page.goto("/");
  await aguardarHidratacao(page);
  const grade = await selecionarRelatorio(page, "Grade");
  await escolherTurmaNaGrade(page, new RegExp(`^${turmaA}$`));
  await grade.getByRole("searchbox", { name: "Buscar aluno", exact: true }).fill("alvaro");
  await grade.getByRole("combobox", { name: "Período da consulta", exact: true }).click();
  const [diaComChamada] = diasFixture;
  const primeira = page.waitForResponse(
    (resposta) => consultaDeUmDia(resposta.url()) && resposta.url().includes(diaComChamada),
  );
  await page.getByRole("option", { name: "Um dia", exact: true }).click();
  // Hoje pode ser fim de semana, sem coluna na tabela.
  await escolherDataNoPeriodo(page, "Data", diaComChamada);
  await (await primeira).finished();
  const antes = consultas.length;

  const historico = await selecionarRelatorio(page, "Histórico");
  const mensal = page.waitForResponse((resposta) => {
    const url = new URL(resposta.url());
    return url.pathname === "/api/frequencias" && url.searchParams.has("mes");
  });
  const mesAnterior = mesSeguinte(diaCorrente().slice(0, 7), -1);
  await escolherMesNoPeriodo(page, historico, "Mês do histórico", mesAnterior);
  await (await mensal).finished();
  await aguardarQuadros(page);
  expect(consultas).toHaveLength(antes);

  const retomada = page.waitForResponse((resposta) => consultaDeUmDia(resposta.url()));
  await selecionarRelatorio(page, "Grade");
  await (await retomada).finished();
  await expect(grade.getByRole("searchbox", { name: "Buscar aluno", exact: true })).toHaveValue(
    "alvaro",
  );
  await expect(
    grade.getByRole("combobox", { name: "Período da consulta", exact: true }),
  ).toContainText("Um dia");
  await expect(grade.getByRole("button", { name: /^Data: / })).toHaveAccessibleName(
    new RegExp(rotuloData(diaComChamada)),
  );
  await expect(
    grade.getByRole("combobox", { name: "Turma de origem da grade", exact: true }),
  ).toContainText(turmaA);
  await expect(grade.getByRole("row").filter({ hasText: alvaro })).toHaveCount(1);
  const aposAba = consultas.length;
  await trocarVisao(page, "Horários", "horarios");
  await aguardarQuadros(page);
  expect(consultas).toHaveLength(aposAba);
  const volta = page.waitForResponse((resposta) => new URL(resposta.url()).searchParams.has("de"));
  await trocarVisao(page, "Relatórios", "relatorios", { relatorio: "Grade" });
  await (await volta).finished();
  await expect(grade.getByRole("searchbox", { name: "Buscar aluno", exact: true })).toHaveValue(
    "alvaro",
  );
});

test("buscar e percorrer horários com teclado rola apenas o painel de opções", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 500 });
  await page.goto("/?visao=saidas&aba=saidas");
  await aguardarHidratacao(page);
  await abrirDiaSeResumo(page);
  const aluno = page.locator("#saida-aluno");
  await aluno.scrollIntoViewIfNeeded();
  await painelDaTela(page).evaluate((elemento) => {
    elemento.scrollTop = Math.max(1, elemento.scrollTop);
  });
  await aluno.click();
  const busca = aluno;
  await busca.fill("E2E Fluidez Lista");
  await expect(busca).toBeFocused();
  const lista = page.getByRole("listbox");
  await expect(lista.getByRole("option")).toHaveCount(32);
  const posicaoBusca = await posicaoDaTela(page);
  expect(posicaoBusca.painel).toBeGreaterThan(0);
  // As primeiras setas iniciam o destaque no MUI; depois a lista acompanha o item ativo.
  for (let indice = 0; indice < 31; indice++) await busca.press("ArrowDown");
  await expect(busca).toBeFocused();
  const destacada = lista.locator('[role="option"].Mui-focused');
  // O destaque não volta ao começo quando o campo se redesenha no meio da navegação.
  await expect(destacada).toHaveText(/E2E Fluidez Lista 31/);
  await expect(destacada).toBeInViewport();
  expect(await lista.evaluate((elemento) => elemento.scrollTop)).toBeGreaterThan(0);
  await busca.press("End");
  await expect(lista.getByRole("option", { name: /E2E Fluidez Lista 32/ })).toBeInViewport();
  expect(await posicaoDaTela(page)).toEqual(posicaoBusca);
  await busca.press("Enter");
  await expect(aluno).toHaveValue(/^E2E Fluidez Lista 32/);
  await expect(aluno).toBeFocused();

  const campoHorario = page
    .locator("#saida-horario")
    .locator('xpath=ancestor::div[contains(@class,"MuiPickersInputBase-root")]')
    .first();
  const botaoHorario = campoHorario.getByRole("button", { name: /^Escolha uma hora/ });
  await campoHorario.scrollIntoViewIfNeeded();
  await botaoHorario.click();
  const painel = page
    .getByRole("dialog")
    .filter({ has: page.getByRole("listbox", { name: "Selecione horas", exact: true }) });
  const horas = painel.getByRole("listbox", { name: "Selecione horas", exact: true });
  const minutos = painel.getByRole("listbox", { name: "Selecione minutos", exact: true });
  await expect(horas.getByRole("option", { selected: true })).toBeFocused();
  await aguardarQuadros(page);
  const posicaoHorario = await posicaoDaTela(page);
  await page.keyboard.press("End");
  await expect(horas.getByRole("option", { name: "23 horas", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(minutos.getByRole("option", { selected: true })).toBeFocused();
  for (let passo = 0; passo < 12; passo++) await page.keyboard.press("PageDown");
  await expect(minutos.getByRole("option", { name: "59 minutos", exact: true })).toBeFocused();
  await expect(minutos.getByRole("option", { name: "59 minutos", exact: true })).toBeInViewport();
  expect(await posicaoDaTela(page)).toEqual(posicaoHorario);
  await page.keyboard.press("Enter");
  await painel.getByRole("button", { name: "OK", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(painel).toHaveCount(0);
  await expect(page.locator("#saida-horario")).toHaveValue("23:59");
  await expect(botaoHorario).toBeFocused();
  await botaoHorario.click();
  await page.keyboard.press("Escape");
  await expect(painel).toHaveCount(0);
  await expect(botaoHorario).toBeFocused();
  expect(await posicaoDaTela(page)).toEqual(posicaoHorario);
});

test("preserva a rolagem ao trocar de visão", async ({ page }) => {
  await page.goto("/");
  await aguardarHidratacao(page);
  const relatorio = await selecionarRelatorio(page, "Por aluno");
  await escolherTurmaNoRelatorio(page, relatorio, `${serie} B`);
  await expect(relatorio.getByRole("listitem")).toHaveCount(32);

  const painel = painelDaTela(page);
  await painel.evaluate((elemento) => {
    elemento.scrollTop = Math.min(600, elemento.scrollHeight - elemento.clientHeight);
  });
  const antes = await painel.evaluate((elemento) => elemento.scrollTop);
  expect(antes).toBeGreaterThan(0);

  await trocarVisao(page, "Painel", "painel");
  await trocarVisao(page, "Relatórios", "relatorios", { relatorio: "Por aluno" });
  await expect
    .poll(() => painelDaTela(page).evaluate((elemento) => elemento.scrollTop))
    .toBeGreaterThanOrEqual(antes - 1);
});

test("a confirmação de exclusão permite alcançar as ações na tela baixa e cancelar", async ({
  page,
}) => {
  const nomeCompleto =
    "E2E Fluidez Álvaro de Almeida Fernandes Rodrigues Monteiro Cavalcante Albuquerque Nascimento Silva";
  await comBanco((banco) =>
    banco.query(
      "update alunos set nome = $1 where nome = $2 and turma_id in (select id from turmas where serie_id = $3)",
      [nomeCompleto, alvaro, serieId],
    ),
  );
  const painel = await abrirGestaoAlunos(page);
  await escolherAcaoAluno(painel, nomeCompleto, "Excluir");
  const confirmacao = page.getByRole("alertdialog", {
    name: `Excluir ${nomeCompleto}?`,
    exact: true,
  });
  await expect(confirmacao).toBeVisible();
  await page.setViewportSize({ width: 360, height: 320 });
  await expect
    .poll(() =>
      confirmacao.evaluate((elemento) => {
        const caixa = elemento.getBoundingClientRect();
        return caixa.top >= 0 && caixa.bottom <= innerHeight;
      }),
    )
    .toBe(true);
  const excluir = confirmacao.getByRole("button", {
    name: "Excluir",
    exact: true,
  });
  await excluir.scrollIntoViewIfNeeded();
  await expect(excluir).toBeInViewport();
  await expect(excluir).toBeEnabled();
  const cancelar = confirmacao.getByRole("button", {
    name: "Cancelar",
    exact: true,
  });
  await cancelar.scrollIntoViewIfNeeded();
  await expect(cancelar).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await cancelar.click();
  await expect(confirmacao).toHaveCount(0);
  await expect(gatilhoAcoesAluno(painel, nomeCompleto)).toBeVisible();
});
