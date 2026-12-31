// Chamada retroativa sem composição comprovada: confirmação com motivo opcional,
// cancelamento sem gravação e auditoria na mesma transação. Dados sintéticos.
import { expect, test } from "@playwright/test";
import { diaLocal, diaSeguinte } from "@/domain/frequencia";
import { procurarDia } from "../../helpers/calendario-fixture";
import { lerFeriados } from "../../helpers/feriados-banco";
import { comBanco } from "../helpers/banco";
import { abrirTurmaNaChamada, escolherDataNoPeriodo } from "../helpers/pagina";

test.use({ serviceWorkers: "block" });

const SERIE = "E2E Retroativa";
let turmaId = "";
let alunoId = "";
let dia = "";

async function limparMassa(): Promise<void> {
  await comBanco(async (cliente) => {
    await cliente.query(
      "delete from frequencias where turma_id in (select id from turmas where serie_id in (select id from series where nome = $1))",
      [SERIE],
    );
    await cliente.query("delete from alunos where nome = 'E2E Retroativa Aluna'");
    await cliente.query(
      "delete from turmas where serie_id in (select id from series where nome = $1)",
      [SERIE],
    );
    await cliente.query("delete from series where nome = $1", [SERIE]);
  });
}

test.beforeAll(async () => {
  await limparMassa();
  await comBanco(async (cliente) => {
    const hoje = diaLocal(new Date(), process.env.TZ_APP ?? "America/Fortaleza");
    dia = procurarDia(diaSeguinte(hoje, -1), -1, [1, 2, 3, 4, 5], await lerFeriados(cliente), 365);
    const serie = await cliente.query<{ id: string }>(
      "insert into series (nome, ordem) values ($1, 96) returning id",
      [SERIE],
    );
    const turma = await cliente.query<{ id: string }>(
      "insert into turmas (serie_id, nome) values ($1, 'A') returning id",
      [serie.rows[0]?.id],
    );
    turmaId = turma.rows[0]?.id ?? "";
    const aluna = await cliente.query<{ id: string }>(
      "insert into alunos (nome, turma_id, turma_original_id, ordem, ativo) values ('E2E Retroativa Aluna', $1, $1, 1, true) returning id",
      [turmaId],
    );
    alunoId = aluna.rows[0]?.id ?? "";
    await cliente.query(
      "insert into horarios (turma_id, ordem, inicio, fim, dias_semana, ativo) values ($1, 1, '07:00', '07:50', array[1,2,3,4,5], true)",
      [turmaId],
    );
  });
});

test.afterAll(limparMassa);

test.beforeEach(async () => {
  await comBanco((cliente) =>
    cliente.query("delete from frequencias where turma_id = $1 and dia = $2", [turmaId, dia]),
  );
});

for (const motivo of ["Chamada do diário de papel", ""]) {
  test(`cancela e confirma a chamada histórica ${motivo ? "com" : "sem"} motivo`, async ({
    page,
  }) => {
    const pedidos: string[] = [];
    page.on("request", (pedido) => {
      const url = new URL(pedido.url());
      if (url.pathname !== "/api/frequencias") return;
      if (pedido.method() === "POST") pedidos.push("POST");
      if (url.searchParams.get("verificarHistorico") === "true") pedidos.push(pedido.method());
    });
    const secao = await abrirTurmaNaChamada(page, new RegExp(`^${SERIE} A$`));
    await escolherDataNoPeriodo(page, "Data da chamada", dia);
    await secao.getByRole("button", { name: /^E2E Retroativa Aluna:/ }).click();

    const salvar = secao.getByRole("button", { name: "Salvar chamada", exact: true });
    const historica = page.getByRole("alertdialog", {
      name: "Confirmar chamada histórica?",
      exact: true,
    });
    await salvar.click();
    await expect(historica.getByRole("list", { name: "Alunos com falta" })).toContainText(
      "E2E Retroativa Aluna",
    );
    expect(pedidos).toEqual(["GET"]);
    await historica.getByLabel("Motivo (opcional)").fill("x");
    await historica.getByRole("button", { name: "Confirmar e salvar", exact: true }).click();
    await expect(historica).toContainText("O motivo deve ter pelo menos 3 caracteres.");
    await historica.getByRole("button", { name: "Continuar revisando", exact: true }).click();
    await expect(historica).toBeHidden();
    await expect(salvar).toBeFocused();
    const antes = await comBanco((cliente) =>
      cliente.query("select 1 from frequencias where turma_id = $1 and dia = $2", [turmaId, dia]),
    );
    expect(antes.rowCount).toBe(0);

    await salvar.click();
    // A tentativa cancelada não deixa motivo nem erro para a próxima.
    await expect(historica.getByLabel("Motivo (opcional)")).toHaveValue("");
    await expect(historica).not.toContainText("O motivo deve ter pelo menos 3 caracteres.");
    await historica.getByLabel("Motivo (opcional)").fill(motivo);
    expect(pedidos).toEqual(["GET", "GET"]);
    const envio = page.waitForRequest(
      (pedido) =>
        pedido.method() === "POST" && new URL(pedido.url()).pathname === "/api/frequencias",
    );
    await historica.getByRole("button", { name: "Confirmar e salvar", exact: true }).click();
    expect((await envio).postDataJSON()).toMatchObject({ listaRevisada: [alunoId] });
    await expect(secao.getByRole("button", { name: "Editar", exact: true })).toBeVisible();
    expect(pedidos).toEqual(["GET", "GET", "POST"]);

    const auditoria = await comBanco(async (cliente) => {
      const resultado = await cliente.query(
        "select tipo, motivo, to_char(dia, 'YYYY-MM-DD') as dia, alunos_snapshot from confirmacoes_historicas where turma_id = $1 and dia = $2",
        [turmaId, dia],
      );
      return resultado.rows;
    });
    expect(auditoria).toEqual([
      { tipo: "CHAMADA_RETROATIVA", motivo, dia, alunos_snapshot: [alunoId] },
    ]);
  });
}

test("a verificação segura o descarte, e a confirmação pedida pelo servidor recomeça o foco", async ({
  page,
}) => {
  let responder = () => {};
  const espera = new Promise<void>((resolver) => {
    responder = resolver;
  });
  await page.route("**/api/frequencias?*verificarHistorico=true*", async (rota) => {
    await espera;
    await rota.fulfill({ json: { requerConfirmacaoHistorica: false } });
  });
  const secao = await abrirTurmaNaChamada(page, new RegExp(`^${SERIE} A$`));
  await escolherDataNoPeriodo(page, "Data da chamada", dia);
  await secao.getByRole("button", { name: /^E2E Retroativa Aluna:/ }).click();
  const descartar = secao.getByRole("button", { name: "Descartar", exact: true });
  await expect(descartar).toBeEnabled();
  await secao.getByRole("button", { name: "Salvar chamada", exact: true }).click();
  await expect(descartar).toBeDisabled();
  responder();

  // Sem o aviso prévio, a recusa do servidor chega enquanto a primeira janela ainda sai.
  const revisao = page.getByRole("alertdialog", { name: "Salvar a chamada?", exact: true });
  await revisao.getByRole("button", { name: "Salvar", exact: true }).click();
  const historica = page.getByRole("alertdialog", {
    name: "Confirmar chamada histórica?",
    exact: true,
  });
  await expect(historica).toBeVisible();
  await expect(
    historica.getByRole("button", { name: "Continuar revisando", exact: true }),
  ).toBeFocused();
  await expect(historica.getByLabel("Motivo (opcional)")).toHaveValue("");
});
