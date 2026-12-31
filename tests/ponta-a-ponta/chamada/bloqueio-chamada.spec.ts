// Bloqueio da Chamada depois de salvar: a correção é um pedido explícito, vale só para a turma
// aberta, e nenhum toque acidental edita ou reenvia a frequência.
import { expect, test } from "@playwright/test";
import { comBanco } from "../helpers/banco";
import { diaDeChamada } from "../helpers/dia";
import {
  abrirChamada,
  desbloquearChamada,
  escolherTurmaNaChamada,
  liberarSabadoSeNecessario,
  salvarChamada,
  situacaoDaChamada,
} from "../helpers/pagina";

async function limparMassa(): Promise<void> {
  await comBanco(async (cliente) => {
    await cliente.query(
      "delete from frequencias where turma_id in (select id from turmas where serie_id in (select id from series where nome = 'E2E Bloqueio'))",
    );
    await cliente.query("delete from alunos where nome like 'E2E Bloqueio %'");
    await cliente.query(
      "delete from turmas where serie_id in (select id from series where nome = 'E2E Bloqueio')",
    );
    await cliente.query("delete from series where nome = 'E2E Bloqueio'");
  });
}

test.beforeAll(async () => {
  const criadoEm = `${diaDeChamada()}T12:00:00Z`;
  await limparMassa();
  await comBanco(async (cliente) => {
    const serie = await cliente.query<{ id: string }>(
      "insert into series (nome, ordem) values ('E2E Bloqueio', 96) returning id",
    );
    const serieId = serie.rows[0]?.id;
    const turmaA = await cliente.query<{ id: string }>(
      "insert into turmas (serie_id, nome, criado_em) values ($1, 'A', $2) returning id",
      [serieId, criadoEm],
    );
    const turmaB = await cliente.query<{ id: string }>(
      "insert into turmas (serie_id, nome, criado_em) values ($1, 'B', $2) returning id",
      [serieId, criadoEm],
    );
    const aId = turmaA.rows[0]?.id;
    const bId = turmaB.rows[0]?.id;
    await cliente.query(
      "insert into horarios (turma_id, ordem, inicio, fim, dias_semana, ativo) values ($1, 1, '07:00', '07:50', $3, true), ($2, 1, '07:00', '07:50', $3, true)",
      [aId, bId, [1, 2, 3, 4, 5, 6, 7]],
    );
    await cliente.query(
      "insert into alunos (nome, turma_id, turma_original_id, ordem, ativo, criado_em) values ('E2E Bloqueio Um', $1, $1, 1, true, $3), ('E2E Bloqueio Dois', $2, $2, 1, true, $3)",
      [aId, bId, criadoEm],
    );
  });
});

test.afterAll(async () => {
  await limparMassa();
});

test("salva, bloqueia, libera a correção e bloqueia de novo", async ({ page }) => {
  let salvamentos = 0;
  page.on("request", (requisicao) => {
    if (
      requisicao.method() === "POST" &&
      new URL(requisicao.url()).pathname === "/api/frequencias"
    ) {
      salvamentos += 1;
    }
  });
  const secao = await abrirChamada(page, /^E2E Bloqueio A$/);
  const situacao = situacaoDaChamada(secao);
  const turma = secao.locator("#turma-chamada");
  const aluno = secao.getByRole("button", { name: /^E2E Bloqueio Um:/ });
  const editar = secao.getByRole("button", { name: "Editar", exact: true });
  await aluno.click();
  await salvarChamada(secao);
  await expect(situacao).toHaveText(/^Salva às \d{2}:\d{2}$/);
  await expect(aluno).toBeDisabled();
  await expect(secao.getByRole("button", { name: "Salvar chamada" })).toHaveCount(0);

  // O calendário passa a marcar o dia salvo.
  await secao.locator("#dia-frequencia").click();
  await expect(
    page.locator(`[data-seletor-periodo-painel] [data-dia="${diaDeChamada()}"]`),
  ).toHaveAccessibleName(/, chamada salva/);
  await page.keyboard.press("Escape");

  // A chamada salva oferece a próxima turma pendente, e o foco vai para o campo da turma.
  await secao.getByRole("button", { name: "Ir para a E2E Bloqueio B", exact: true }).click();
  await expect(turma).toHaveText("E2E Bloqueio B");
  await expect(turma).toBeFocused();
  await liberarSabadoSeNecessario(secao);
  await expect(secao.getByRole("button", { name: /^E2E Bloqueio Dois:/ })).toBeEnabled();
  await escolherTurmaNaChamada(secao, /^E2E Bloqueio A$/);
  await expect(editar).toBeVisible();
  await expect(aluno).toBeDisabled();

  await editar.click();
  await page
    .getByRole("alertdialog", { name: "Desbloquear a chamada?", exact: true })
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
  await expect(aluno).toBeDisabled();
  await desbloquearChamada(secao);
  await expect(aluno).toBeEnabled();
  await expect(situacao).toHaveText("Correção liberada");
  await secao.getByRole("button", { name: "Cancelar a correção", exact: true }).click();
  await expect(aluno).toBeDisabled();
  expect(salvamentos).toBe(1);

  await desbloquearChamada(secao);
  await secao.getByRole("button", { name: "Presente: E2E Bloqueio Um", exact: true }).click();
  await expect(situacao).toHaveText("Alterações não salvas");
  await salvarChamada(secao);
  await expect(aluno).toHaveAccessibleName(/^E2E Bloqueio Um: presente\./);
  await expect(aluno).toBeDisabled();
  expect(salvamentos).toBe(2);

  // A recarga mantém o bloqueio, e a barra diz o dia de uma gravação antiga no fuso da escola.
  await comBanco((cliente) =>
    cliente.query(
      "update frequencias set atualizado_em = $1 where turma_id in (select t.id from turmas t join series s on s.id = t.serie_id where s.nome = 'E2E Bloqueio' and t.nome = 'A')",
      ["2026-01-01T01:30:00.000Z"],
    ),
  );
  await abrirChamada(page, /^E2E Bloqueio A$/);
  await expect(situacao).toHaveText("Salva em 31/12/2025 às 22:30");
  await expect(aluno).toBeDisabled();
});
