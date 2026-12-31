// Resumo semanal: calendário, seções recolhíveis, atualização e filtros das movimentações.
import { expect, test } from "@playwright/test";
import { rotuloData, rotuloDataCurta } from "@/domain/frequencia";
import { semanaEncerrada } from "@/domain/resumo-semana";
import { comBanco, criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { escolherDomingo, ultimoDomingo } from "../helpers/calendario-historico";
import { abrirDiaSeResumo, aguardarHidratacao, trocarVisao } from "../helpers/pagina";

test.use({ serviceWorkers: "block" });

test.beforeAll(async () => {
  await criarMassaE2E();
});

test.afterAll(async () => {
  await limparMassaE2E();
});

test("o Painel abre a semana escolhida com a Visão geral aberta e as demais seções recolhidas", async ({
  page,
}) => {
  const domingo = ultimoDomingo();
  const semana = semanaEncerrada(domingo) ?? [];
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Painel", "painel", { manterResumo: true });
  await escolherDomingo(page, "#dia-painel", domingo);

  const resumo = page.getByRole("region", { name: "Resumo da semana", exact: true });
  await expect(resumo).toBeVisible();
  await expect(resumo).toContainText(
    `${rotuloDataCurta(semana[0] ?? "")} a ${rotuloDataCurta(semana[5] ?? "")}`,
  );
  await expect(resumo.getByText(/^Atualizado às \d{2}:\d{2}$/)).toBeVisible();
  await expect(resumo).toHaveAttribute("aria-busy", "false");
  await expect(
    page.getByRole("region", { name: "Painel de frequência", exact: true }),
  ).toHaveAttribute("aria-busy", "false");

  const visao = resumo.locator('[data-secao$="-visao"]').first();
  await expect(visao).toHaveAttribute("data-state", "open");
  const movimentacoes = resumo.locator('[data-secao="resumo-movimentacoes"]');
  await expect(movimentacoes).toHaveAttribute("data-state", "closed");
  const pendencias = resumo.locator('[data-secao="resumo-pendenciasSeduc"]');
  await expect(pendencias).toHaveAttribute("data-state", "closed");

  await movimentacoes.locator("button").first().click();
  await expect(movimentacoes).toHaveAttribute("data-state", "open");
  await expect(movimentacoes).toContainText("Nenhuma movimentação nesta semana.");
  await pendencias.locator("button").first().click();
  await expect(pendencias).toHaveAttribute("data-state", "open");
  await expect(pendencias).toContainText("Nenhuma pendência na Seduc nesta semana.");

  await page.getByRole("button", { name: "Atualizar tela", exact: true }).first().click();
  await expect(movimentacoes).toHaveAttribute("data-state", "open");
  await expect(pendencias).toHaveAttribute("data-state", "open");
});

test("o cabeçalho do resumo cabe no celular sem cortar o selo", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const domingo = ultimoDomingo();
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Painel", "painel", { manterResumo: true });
  await escolherDomingo(page, "#dia-painel", domingo);

  const resumo = page.getByRole("region", { name: "Resumo da semana", exact: true });
  await expect(resumo).toBeVisible();
  const cabecalho = resumo.locator("header");
  const selo = cabecalho.getByText("Somente leitura", { exact: true });
  await expect(selo).toBeVisible();
  const atualizado = cabecalho.getByText(/^Atualizado às \d{2}:\d{2}$/);
  await expect(atualizado).toBeVisible();
  expect(
    await atualizado.evaluate((elemento) => {
      const caixa = elemento.getBoundingClientRect();
      const cabecalho = elemento.closest("header")?.getBoundingClientRect();
      return (
        cabecalho !== undefined && caixa.left >= cabecalho.left && caixa.right <= cabecalho.right
      );
    }),
  ).toBe(true);

  expect(
    await resumo.evaluate((elemento) => elemento.scrollWidth <= elemento.clientWidth + 1),
  ).toBe(true);
  expect(
    await cabecalho.evaluate((elemento) => elemento.scrollWidth <= elemento.clientWidth + 1),
  ).toBe(true);
  expect(await selo.evaluate((elemento) => elemento.scrollWidth <= elemento.clientWidth + 1)).toBe(
    true,
  );
});

test("o resumo se atualiza em silêncio e preserva a seção aberta", async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.setInterval.bind(window);
    window.setInterval = ((handler: TimerHandler, timeout = 0, ...args: unknown[]) =>
      original(handler, timeout >= 60_000 ? 200 : timeout, ...args)) as typeof window.setInterval;
  });
  let cargas = 0;
  page.on("request", (requisicao) => {
    if (new URL(requisicao.url()).pathname === "/api/frequencias") cargas += 1;
  });

  const domingo = ultimoDomingo();
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Painel", "painel", { manterResumo: true });
  await escolherDomingo(page, "#dia-painel", domingo);
  const resumo = page.getByRole("region", { name: "Resumo da semana", exact: true });
  await expect(resumo).toBeVisible();
  const movimentacoes = resumo.locator('[data-secao="resumo-movimentacoes"]');
  await movimentacoes.locator("button").first().click();
  await expect(movimentacoes).toHaveAttribute("data-state", "open");
  const antes = cargas;
  await expect.poll(() => cargas, { timeout: 5_000 }).toBeGreaterThan(antes);
  await expect(movimentacoes).toHaveAttribute("data-state", "open");
  await expect(page.getByText(/Resumo atualizado/)).toHaveCount(0);
});

test("Saídas e Entradas usa o resumo da aba e limpa o filtro de turma ao abrir um dia", async ({
  page,
}) => {
  const domingo = ultimoDomingo();
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Saídas e Entradas", "saidas");

  await page.getByRole("tab", { name: "Entradas", exact: true }).click();
  await abrirDiaSeResumo(page);
  const filtro = page.locator("#entrada-turma");
  await expect(filtro).toBeVisible();
  await filtro.click();
  await page.getByRole("option", { name: /^E2E Ano A$/ }).click();
  await expect(filtro).toContainText("E2E Ano A");

  await escolherDomingo(page, "#entrada-dia", domingo);
  const resumo = page.getByRole("region", { name: "Resumo da semana", exact: true });
  await expect(resumo).toBeVisible();
  await expect(resumo).toContainText("Resumo de todas as turmas");
  await expect(resumo).toContainText("Entradas da semana");
  await expect(resumo.locator('[data-secao="resumo-movimentacoes-visao"]')).toHaveAttribute(
    "data-state",
    "open",
  );
  await expect(resumo.locator('[data-secao="resumo-movimentacoes-turmas"]')).toHaveAttribute(
    "data-state",
    "closed",
  );

  await resumo.locator("[data-dia]").first().click();
  await expect(page.locator("#entrada-turma")).toContainText("Todas as turmas");
  await expect(page.getByRole("heading", { name: "Registrar entrada", exact: true })).toBeVisible();
});

test("Saídas também limpa o filtro de turma ao abrir um dia pelo resumo", async ({ page }) => {
  const domingo = ultimoDomingo();
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Saídas e Entradas", "saidas");
  const filtro = page.locator("#saida-turma");
  await expect(filtro).toBeVisible();
  await filtro.click();
  await page.getByRole("option", { name: /^E2E Ano A$/ }).click();
  await expect(filtro).toContainText("E2E Ano A");

  await escolherDomingo(page, "#dia-saidas", domingo);
  const resumo = page.getByRole("region", { name: "Resumo da semana", exact: true });
  await expect(resumo).toContainText("Saídas da semana");
  await resumo.locator("[data-dia]").first().click();
  await expect(page.locator("#saida-turma")).toContainText("Todas as turmas");
  await expect(page.getByRole("heading", { name: "Registrar saída", exact: true })).toBeVisible();
});

test("os registros antigos do domingo abrem a pedido e fecham ao trocar de dia", async ({
  page,
}) => {
  const domingo = ultimoDomingo();
  // A API recusa domingo: só registros anteriores a essa regra existem no banco.
  await comBanco(async (cliente) => {
    const { rows } = await cliente.query<{ id: string; turma: string }>(
      "select id, turma_id as turma from alunos where nome = 'E2E Aluno Um'",
    );
    const aluno = rows[0];
    if (!aluno) throw new Error("Aluno da massa não encontrado.");
    await cliente.query(
      "insert into saidas_antecipadas (aluno_id, dia, momento, texto) values ($1, $2, 'aula_1', 'Saída sintética de domingo') on conflict do nothing",
      [aluno.id, domingo],
    );
    await cliente.query(
      "insert into entradas_atrasadas (aluno_id, turma_id, turma_rotulo, dia, horario, motivo, registrado_por_nome) values ($1, $2, 'E2E Ano A', $3, '08:10', 'Entrada sintética de domingo', 'Equipe E2E') on conflict do nothing",
      [aluno.id, aluno.turma, domingo],
    );
  });
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Saídas e Entradas", "saidas");
  const resumo = page.getByRole("region", { name: "Resumo da semana", exact: true });
  const abrir = resumo.getByRole("button", { name: "Ver registros do domingo", exact: true });
  const voltar = page.getByRole("button", { name: "Voltar ao resumo", exact: true });

  await escolherDomingo(page, "#dia-saidas", domingo);
  await abrir.click();
  const saidas = page.getByRole("list", { name: `Saídas de ${rotuloData(domingo)}`, exact: true });
  const remover = saidas.getByRole("button", { name: "Remover saída de E2E Aluno Um" });
  await expect(saidas).toContainText("Saída sintética de domingo");
  const desbloquear = page.getByRole("button", { name: /^Desbloquear remoção das saídas de/ });
  await desbloquear.click();
  await expect(remover).toBeVisible();

  // Ao reabrir, a lista volta bloqueada.
  await voltar.click();
  await abrir.click();
  await expect(saidas).toContainText("Saída sintética de domingo");
  await expect(remover).toHaveCount(0);
  await desbloquear.click();

  // A volta ao mesmo domingo recomeça no resumo, com a lista fechada e bloqueada.
  await resumo.locator("[data-dia]").first().click();
  await expect(page.getByRole("heading", { name: "Registrar saída", exact: true })).toBeVisible();
  await escolherDomingo(page, "#dia-saidas", domingo);
  await expect(resumo).toBeVisible();
  await expect(saidas).toHaveCount(0);
  await abrir.click();
  await expect(saidas).toContainText("Saída sintética de domingo");
  await expect(remover).toHaveCount(0);

  await desbloquear.click();
  await remover.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remover" }).click();
  await expect(
    page.getByText("Nenhuma saída registrada neste dia.", { exact: true }),
  ).toBeVisible();
  await voltar.click();
  await expect(page.getByRole("heading", { name: /^Saídas de / })).toHaveCount(0);

  await page.getByRole("tab", { name: "Entradas", exact: true }).click();
  await escolherDomingo(page, "#entrada-dia", domingo);
  const entradas = page.getByRole("list", { name: `Entradas em ${rotuloData(domingo)}` });
  for (const visita of ["primeira", "segunda"]) {
    await test.step(`${visita} visita`, async () => {
      await expect(entradas).toHaveCount(0);
      await abrir.click();
      await expect(entradas).toContainText("Entrada sintética de domingo");
      await resumo.locator("[data-dia]").first().click();
      await expect(resumo).toHaveCount(0);
      await escolherDomingo(page, "#entrada-dia", domingo);
    });
  }
  await abrir.click();
  await page.route("**/api/entradas/*", (rota) =>
    rota.fulfill({ status: 503, json: { error: "Falha de teste ao remover a entrada." } }),
  );
  await entradas.getByRole("button", { name: "Remover entrada de E2E Aluno Um" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remover" }).click();
  const falha = page.getByText("Falha de teste ao remover a entrada.");
  await expect(falha).toBeVisible();
  // A falha pertence à lista: no resumo e na próxima abertura ela não aparece.
  await voltar.click();
  await expect(entradas).toHaveCount(0);
  await expect(falha).toHaveCount(0);
  await abrir.click();
  await expect(entradas).toBeVisible();
  await expect(falha).toHaveCount(0);
});
