// Confere o download adiado do MUI X, a montagem sem observação de visibilidade e a contenção de falhas.
import { expect, test, type Page } from "@playwright/test";
import { comBanco, criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { diaDeChamada, hojeEDomingo } from "../helpers/dia";
import {
  abrirInfrequenciaPorPeriodo,
  aguardarHidratacao,
  barraDaChamada,
  escolherDataNoPeriodo,
  trocarVisao,
} from "../helpers/pagina";

test.use({ serviceWorkers: "block" });
test.beforeAll(async () => {
  await criarMassaE2E();
  await comBanco(async (cliente) => {
    const turma = await cliente.query<{ id: string }>(
      "select id from turmas where serie_id in (select id from series where nome='E2E Ano')",
    );
    const turmaId = turma.rows[0]?.id;
    const chamada = await cliente.query<{ id: string }>(
      "insert into frequencias (turma_id,dia,atualizado_em) values ($1,$2,now()) returning id",
      [turmaId, diaDeChamada()],
    );
    const id = chamada.rows[0]?.id;
    await cliente.query(
      "insert into alunos_chamada (frequencia_id,aluno_id) select $1,id from alunos where turma_id=$2",
      [id, turmaId],
    );
    await cliente.query(
      "insert into faltas (frequencia_id,aluno_id,horario_id) select $1,a.id,h.id from alunos a join horarios h on h.turma_id=a.turma_id where a.nome='E2E Aluno Um'",
      [id],
    );
  });
});
test.afterAll(limparMassaE2E);

/** Junta os arquivos baixados com a biblioteca de gráficos e, se pedido, recusa cada um. */
async function medirBiblioteca(page: Page, recusar = false) {
  const arquivos = new Set<string>();
  await page.route(/\/_next\/static\/chunks\/.*\.js(?:\?|$)/, async (rota) => {
    const resposta = await rota.fetch();
    const codigo = await resposta.text();
    if (codigo.includes("MuiChartsSurface")) {
      arquivos.add(rota.request().url());
      if (recusar) {
        await rota.abort("failed");
        return;
      }
    }
    await rota.fulfill({ response: resposta });
  });
  return arquivos;
}

/** Gera o gráfico do período com a chamada da massa, que tem uma falta. */
async function gerarGrafico(page: Page) {
  const quadro = await abrirInfrequenciaPorPeriodo(page);
  // No domingo, dia 1º, a última chamada é do mês anterior.
  await escolherDataNoPeriodo(page, "Data inicial do gráfico", diaDeChamada());
  await quadro.getByRole("button", { name: "Gerar gráfico", exact: true }).click();
  await quadro.locator("[data-grafico-sob-demanda]").scrollIntoViewIfNeeded();
  return quadro;
}

test("baixa a biblioteca só quando um gráfico é pedido e a reaproveita depois", async ({
  page,
}) => {
  const arquivos = await medirBiblioteca(page);
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Painel", "painel");
  await expect(page.getByRole("region", { name: "Painel de frequência" })).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await page.waitForLoadState("networkidle");
  // No domingo, o resumo da semana já monta os próprios gráficos.
  if (!hojeEDomingo()) expect([...arquivos]).toEqual([]);
  const quadro = await gerarGrafico(page);
  await expect(quadro.locator(".MuiChartsSurface-root")).toHaveCount(1);
  const baixados = arquivos.size;
  expect(baixados).toBeGreaterThan(0);

  await trocarVisao(page, "Chamada", "chamada");
  await trocarVisao(page, "Painel", "painel");
  await expect(quadro.locator(".MuiChartsSurface-root")).toHaveCount(1);
  expect(arquivos.size).toBe(baixados);
});

test("continua exibindo gráficos quando a observação de visibilidade não está disponível", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, "IntersectionObserver");
  });
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Painel", "painel");
  const quadro = await gerarGrafico(page);
  await expect(quadro.locator(".MuiChartsSurface-root")).toHaveCount(1);
});

test("isola uma falha no download do gráfico sem bloquear a chamada", async ({ page }) => {
  const arquivos = await medirBiblioteca(page, true);
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Painel", "painel");
  const quadro = await gerarGrafico(page);
  await expect(quadro.getByRole("alert")).toContainText("Não foi possível carregar o gráfico");
  expect(arquivos.size).toBeGreaterThan(0);
  await trocarVisao(page, "Chamada", "chamada");
  await expect(
    barraDaChamada(page.getByRole("region", { name: "Fazer chamada", exact: true })),
  ).toBeVisible();
});
