// Sábado letivo na Chamada: começa bloqueado, a liberação vale por turma e dia, e o rascunho
// a recupera. Dados sintéticos.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { diaLocal, diaSeguinte } from "@/domain/frequencia";
import { procurarDia } from "../../helpers/calendario-fixture";
import { lerFeriados } from "../../helpers/feriados-banco";
import { comBanco } from "../helpers/banco";
import {
  abrirTurmaNaChamada,
  desbloquearChamada,
  escolherDataNoPeriodo,
  escolherTurmaNaChamada,
  liberarSabadoSeNecessario,
  rascunhoGravado,
  salvarChamada,
  situacaoDaChamada,
} from "../helpers/pagina";

test.use({ serviceWorkers: "block" });

const SERIE = "E2E Sábado Letivo";
interface TurmaDoTeste {
  id: string;
  alunoId: string;
  horarios: string[];
}
interface GradeDoTeste {
  turma_id: string;
  ordem: number;
  dias_semana: number[];
  ativo: boolean;
}
const turmas = new Map<string, TurmaDoTeste>();
let gradeOriginal: GradeDoTeste[] = [];

let sabadoDisponivel = "";

async function limparChamadas(): Promise<void> {
  await comBanco((cliente) =>
    cliente.query(
      "delete from frequencias where turma_id in (select id from turmas where serie_id in (select id from series where nome = $1))",
      [SERIE],
    ),
  );
}

async function limparMassa(): Promise<void> {
  await limparChamadas();
  await comBanco(async (cliente) => {
    await cliente.query("delete from alunos where nome like 'E2E Sábado Aluna %'");
    await cliente.query(
      "delete from turmas where serie_id in (select id from series where nome = $1)",
      [SERIE],
    );
    await cliente.query("delete from series where nome = $1", [SERIE]);
  });
}

async function lerGrade(): Promise<GradeDoTeste[]> {
  return comBanco(async (cliente) => {
    const resultado = await cliente.query<GradeDoTeste>(
      "select h.turma_id, h.ordem, h.dias_semana, h.ativo from horarios h join turmas t on t.id = h.turma_id join series s on s.id = t.serie_id where s.nome = $1 order by t.nome, h.ordem",
      [SERIE],
    );
    return resultado.rows;
  });
}

const daTurma = (turma: string) => new RegExp(`^${SERIE} ${turma}$`);

async function abrirTurma(page: Page, turma: string, dia: string): Promise<Locator> {
  const secao = await abrirTurmaNaChamada(page, daTurma(turma));
  await escolherDataNoPeriodo(page, "Data da chamada", dia);
  return secao;
}

const aluno = (secao: Locator, turma: string) =>
  secao.getByRole("button", { name: new RegExp(`^E2E Sábado Aluna ${turma}:`) });

const acaoDeLiberar = (secao: Locator) =>
  secao.getByRole("button", { name: "Desbloquear sábado letivo", exact: true });

/** Salva a chamada aberta e devolve o que a tela enviou. */
async function salvar(page: Page, secao: Locator) {
  const envio = page.waitForRequest(
    (pedido) => pedido.method() === "POST" && new URL(pedido.url()).pathname === "/api/frequencias",
  );
  await salvarChamada(secao);
  return (await envio).postDataJSON() as { sabadoLetivo?: boolean };
}

test.beforeAll(async () => {
  await limparMassa();
  await comBanco(async (cliente) => {
    const hoje = diaLocal(new Date(), process.env.TZ_APP ?? "America/Fortaleza");
    sabadoDisponivel = procurarDia(hoje, -1, [6], await lerFeriados(cliente), 365, [0, -1, -5, -7]);
    const serie = await cliente.query<{ id: string }>(
      "insert into series (nome, ordem) values ($1, 94) returning id",
      [SERIE],
    );
    for (const nome of ["A", "B", "C"]) {
      const turma = await cliente.query<{ id: string }>(
        "insert into turmas (serie_id, nome, criado_em) values ($1, $2, '2020-01-01T12:00:00Z') returning id",
        [serie.rows[0]?.id, nome],
      );
      const id = turma.rows[0]?.id ?? "";
      const estudante = await cliente.query<{ id: string }>(
        "insert into alunos (nome, turma_id, turma_original_id, ordem, ativo, criado_em) values ($1, $2, $2, 1, true, '2020-01-01T12:00:00Z') returning id",
        [`E2E Sábado Aluna ${nome}`, id],
      );
      const horarios = await cliente.query<{ id: string; ativo: boolean }>(
        "insert into horarios (turma_id, ordem, inicio, fim, dias_semana, ativo) values ($1, 1, '07:00', '07:50', $2, true), ($1, 2, '07:50', '08:40', $2, true), ($1, 3, '08:40', '09:30', array[6], false) returning id, ativo",
        [id, nome === "C" ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5]],
      );
      turmas.set(nome, {
        id,
        alunoId: estudante.rows[0]?.id ?? "",
        horarios: horarios.rows.filter((horario) => horario.ativo).map((horario) => horario.id),
      });
    }
  });
  gradeOriginal = await lerGrade();
});

test.beforeEach(limparChamadas);

test.afterAll(limparMassa);

test("libera o sábado depois de confirmar, salva e exige o desbloqueio comum para corrigir", async ({
  page,
}) => {
  const dia = sabadoDisponivel;
  const turma = turmas.get("A");
  const secao = await abrirTurma(page, "A", dia);
  const situacao = situacaoDaChamada(secao);
  await expect(situacao).toHaveText("Sábado bloqueado");
  await expect(aluno(secao, "A")).toBeDisabled();
  await expect(secao.getByRole("button", { name: "Salvar chamada" })).toHaveCount(0);
  await acaoDeLiberar(secao).click();
  await page
    .getByRole("alertdialog", { name: "Desbloquear sábado letivo?", exact: true })
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
  await expect(aluno(secao, "A")).toBeDisabled();

  await liberarSabadoSeNecessario(secao);
  await expect(situacao).toHaveText("Chamada não iniciada");
  await aluno(secao, "A").click();
  expect(await salvar(page, secao)).toMatchObject({
    dia,
    turmaId: turma?.id,
    sabadoLetivo: true,
    revisao: 0,
    faltas: [{ alunoId: turma?.alunoId, horarios: turma?.horarios }],
  });

  await desbloquearChamada(secao);
  await secao.getByRole("button", { name: "Presente: E2E Sábado Aluna A", exact: true }).click();
  expect(await salvar(page, secao)).toMatchObject({
    dia,
    sabadoLetivo: true,
    revisao: 1,
    faltas: [],
  });

  // Salvo, o sábado não volta a pedir a liberação.
  await abrirTurma(page, "A", dia);
  await expect(situacao).toHaveText(/^Salva /);
  await expect(acaoDeLiberar(secao)).toHaveCount(0);
  await expect(aluno(secao, "A")).toBeDisabled();
  expect(await lerGrade()).toEqual(gradeOriginal);
});

test("a liberação não alcança outra turma ou data, e o rascunho a recupera", async ({ page }) => {
  const dia = sabadoDisponivel;
  const anterior = diaSeguinte(dia, -7);
  const secao = await abrirTurma(page, "A", dia);
  const situacao = situacaoDaChamada(secao);
  await liberarSabadoSeNecessario(secao);
  await expect(situacao).toHaveText("Chamada não iniciada");
  await escolherTurmaNaChamada(secao, daTurma("B"));
  await expect(situacao).toHaveText("Sábado bloqueado");
  await expect(aluno(secao, "B")).toBeDisabled();
  await escolherDataNoPeriodo(page, "Data da chamada", anterior);
  await escolherTurmaNaChamada(secao, daTurma("A"));
  await expect(situacao).toHaveText("Sábado bloqueado");
  await expect(aluno(secao, "A")).toBeDisabled();

  await liberarSabadoSeNecessario(secao);
  await aluno(secao, "A").click();
  await expect(situacao).toHaveText("Alterações não salvas");
  await abrirTurma(page, "A", anterior);
  await expect(situacao).toHaveText("Alterações não salvas");
  await expect(aluno(secao, "A")).toHaveAttribute("aria-pressed", "true");
  await expect(aluno(secao, "A")).toBeEnabled();
  expect(await salvar(page, secao)).toMatchObject({ dia: anterior, sabadoLetivo: true });
});

test("o sábado com aulas na grade também começa bloqueado, e o dia útil não pede liberação", async ({
  page,
}) => {
  const secao = await abrirTurma(page, "C", sabadoDisponivel);
  const situacao = situacaoDaChamada(secao);
  await expect(situacao).toHaveText("Sábado bloqueado");
  await liberarSabadoSeNecessario(secao);
  expect(await salvar(page, secao)).toMatchObject({ dia: sabadoDisponivel, sabadoLetivo: true });

  const sexta = diaSeguinte(sabadoDisponivel, -1);
  await escolherDataNoPeriodo(page, "Data da chamada", sexta);
  await expect(situacao).toHaveText("Chamada não iniciada");
  await expect(acaoDeLiberar(secao)).toHaveCount(0);
  const pedido = await salvar(page, secao);
  expect(pedido).toMatchObject({ dia: sexta, faltas: [] });
  expect(pedido.sabadoLetivo).toBeUndefined();
});

test("a falha de leitura não libera a edição e preserva o rascunho até tentar novamente", async ({
  page,
}) => {
  const dia = sabadoDisponivel;
  const turma = turmas.get("A");
  if (!turma) throw new Error("Turma do sábado letivo não encontrada.");
  const faltas = [{ alunoId: turma.alunoId, horarios: turma.horarios }];
  const secao = await abrirTurma(page, "A", dia);
  const situacao = situacaoDaChamada(secao);
  await liberarSabadoSeNecessario(secao);
  await aluno(secao, "A").click();
  await expect.poll(() => rascunhoGravado(page, dia, turma.id)).not.toBeNull();
  const rascunho = JSON.parse((await rascunhoGravado(page, dia, turma.id)) ?? "{}") as object;
  expect(rascunho).toMatchObject({ sabadoLetivo: true, revisao: 0, faltas });

  let falhar = true;
  await page.route("**/api/frequencias?dia=**", async (rota) => {
    if (falhar && new URL(rota.request().url()).searchParams.get("dia") === dia) {
      await rota.fulfill({
        status: 503,
        json: { error: "Não foi possível carregar a frequência." },
      });
    } else {
      await rota.continue();
    }
  });
  await abrirTurma(page, "A", dia);
  await expect(situacao).toHaveText("Falha ao carregar");
  await expect(aluno(secao, "A")).toHaveCount(0);
  await expect(acaoDeLiberar(secao)).toHaveCount(0);
  // Dá para sair daqui por outra turma ou outro dia.
  await expect(secao.locator("#turma-chamada")).toBeEnabled();
  await expect(secao.locator("#dia-frequencia")).toBeEnabled();
  expect(JSON.parse((await rascunhoGravado(page, dia, turma.id)) ?? "{}")).toEqual(rascunho);

  falhar = false;
  await secao.getByRole("button", { name: "Tentar novamente", exact: true }).click();
  await expect(situacao).toHaveText("Alterações não salvas");
  await expect(aluno(secao, "A")).toHaveAttribute("aria-pressed", "true");
  await expect(aluno(secao, "A")).toBeEnabled();
  expect(await salvar(page, secao)).toMatchObject({
    dia,
    turmaId: turma.id,
    sabadoLetivo: true,
    faltas,
  });
  expect(await rascunhoGravado(page, dia, turma.id)).toBeNull();
});
