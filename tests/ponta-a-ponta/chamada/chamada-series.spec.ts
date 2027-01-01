// Turmas da Chamada: a janela acompanha o que foi salvo em cada dia, e o rascunho resiste à
// recarga, à falha de gravação e à versão salva em outro aparelho. Dados sintéticos.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { diaDaSemanaIso, diaSeguinte, rotuloData } from "@/domain/frequencia";
import { procurarDia } from "../../helpers/calendario-fixture";
import { lerFeriados } from "../../helpers/feriados-banco";
import { comBanco } from "../helpers/banco";
import { ultimoDomingo } from "../helpers/calendario-historico";
import { diaDeChamada } from "../helpers/dia";
import {
  abrirChamada,
  abrirDiaSeResumo,
  abrirTurmaNaChamada,
  barraDaChamada,
  confirmarSalvarChamada,
  desbloquearChamada,
  escolherDataNoPeriodo,
  rascunhoGravado,
  salvarChamada,
  situacaoDaChamada,
  trocarVisao,
} from "../helpers/pagina";

test.use({ serviceWorkers: "block" });

const SERIE = "E2E Turmas";
const TURMA_A = /^E2E Turmas A$/;
let turmaId = "";
let diaAnterior = "";

async function limpar(): Promise<void> {
  await comBanco(async (cliente) => {
    const daSerie =
      "select t.id from turmas t join series s on s.id = t.serie_id where s.nome = $1";
    await cliente.query(`delete from frequencias where turma_id in (${daSerie})`, [SERIE]);
    await cliente.query(`delete from alunos where turma_id in (${daSerie})`, [SERIE]);
    await cliente.query(`delete from turmas where id in (${daSerie})`, [SERIE]);
    await cliente.query("delete from series where nome = $1", [SERIE]);
  });
}

test.beforeEach(async () => {
  await limpar();
  const criadoEm = `${diaDeChamada()}T12:00:00Z`;
  await comBanco(async (cliente) => {
    diaAnterior = procurarDia(
      diaSeguinte(diaDeChamada(), -1),
      -1,
      [1, 2, 3, 4, 5],
      await lerFeriados(cliente),
      31,
    );
    const serie = await cliente.query<{ id: string }>(
      "insert into series (nome, ordem) values ($1, 80) returning id",
      [SERIE],
    );
    // A turma C não tem alunos, e a D só tem quem já desistiu.
    for (const [nome, desistenteEm] of [["A"], ["B"], ["C"], ["D", "2020-01-01"]] as const) {
      const turma = await cliente.query<{ id: string }>(
        "insert into turmas (serie_id, nome, criado_em) values ($1, $2, $3) returning id",
        [serie.rows[0]?.id, nome, criadoEm],
      );
      const id = turma.rows[0]?.id ?? "";
      if (nome === "A") turmaId = id;
      if (nome === "C") continue;
      await cliente.query(
        "insert into alunos (nome, turma_id, turma_original_id, ordem, ativo, desistente_em, criado_em) values ($1, $2, $2, 1, true, $3, $4)",
        [`${SERIE} Aluno ${nome}`, id, desistenteEm ?? null, criadoEm],
      );
      await cliente.query(
        "insert into horarios (turma_id, ordem, inicio, fim, dias_semana) values ($1, 1, '07:00', '07:50', $2)",
        [id, [1, 2, 3, 4, 5, 6]],
      );
    }
  });
});

test.afterAll(limpar);

const alunoDaTurmaA = (secao: Locator) =>
  secao.getByRole("button", { name: /^E2E Turmas Aluno A:/ });

/** Abre a janela e confere a conta da série e a situação das turmas, de A a D. */
async function conferirTurmas(secao: Locator, conta: string, situacoes: string[]): Promise<void> {
  const page = secao.page();
  const janela = page.getByRole("dialog", { name: "Escolher a turma", exact: true });
  await secao.locator("#turma-chamada").click();
  const grupo = janela.getByRole("group", { name: `Turmas de ${SERIE}`, exact: true });
  await expect(grupo.getByText(/^\d+ de \d+ salvas$/)).toHaveText(conta ? [conta] : []);
  for (const [indice, situacao] of situacoes.entries()) {
    const nome = [`${SERIE} ${"ABCD".charAt(indice)}`, situacao].filter(Boolean).join(": ");
    await expect(grupo.getByRole("button", { name: nome, exact: true })).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(janela).toHaveCount(0);
}

/** Outra pessoa salva a turma A com todos presentes. */
async function salvarPelaApi(page: Page, revisao: number): Promise<void> {
  const dia = diaDeChamada();
  const resposta = await page.request.post("/api/frequencias", {
    data: {
      dia,
      turmaId,
      revisao,
      faltas: [],
      ...(diaDaSemanaIso(dia) === 6 && { sabadoLetivo: true }),
    },
  });
  expect(resposta.ok()).toBe(true);
}

test("a janela de turmas acompanha o salvamento, a data e o resumo da semana", async ({ page }) => {
  const secao = await abrirChamada(page, TURMA_A);
  await conferirTurmas(secao, "0 de 2 salvas", [
    "Pendente",
    "Pendente",
    "Sem alunos",
    "Sem alunos",
  ]);
  await salvarChamada(secao);
  await conferirTurmas(secao, "1 de 2 salvas", ["Salva", "Pendente", "Sem alunos", "Sem alunos"]);
  await escolherDataNoPeriodo(page, "Data da chamada", diaAnterior);
  await conferirTurmas(secao, "0 de 2 salvas", [
    "Pendente",
    "Pendente",
    "Sem alunos",
    "Sem alunos",
  ]);
  // O domingo resume a semana: nenhuma turma aparece como pendente.
  await escolherDataNoPeriodo(page, "Data da chamada", ultimoDomingo());
  await conferirTurmas(secao, "", ["", "", "", ""]);
});

test("o rascunho da correção segura a turma, e o conflito devolve a versão salva", async ({
  page,
}) => {
  const dia = diaDeChamada();
  await salvarPelaApi(page, 0);
  const secao = await abrirTurmaNaChamada(page, TURMA_A);
  const situacao = situacaoDaChamada(secao);
  const aluno = alunoDaTurmaA(secao);
  await desbloquearChamada(secao);
  await aluno.click();
  await expect(situacao).toHaveText("Alterações não salvas");
  await secao.locator("#turma-chamada").click();
  await expect(
    page.getByText("Salve ou descarte as alterações para mudar a data ou a turma.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Escolher a turma", exact: true })).toHaveCount(0);

  // A recarga devolve o rascunho, e a chamada salva continua travada até o desbloqueio.
  await abrirTurmaNaChamada(page, TURMA_A);
  await expect(
    page.getByText("Rascunho recuperado. Desbloqueie a chamada, confira e salve.", { exact: true }),
  ).toBeVisible();
  await expect(aluno).toHaveAttribute("aria-pressed", "true");
  await expect(aluno).toBeDisabled();
  await desbloquearChamada(secao);

  await salvarPelaApi(page, 1);
  await confirmarSalvarChamada(secao);
  await expect(situacao).toHaveText("Salva em outro aparelho");
  await expect(secao.getByText("A chamada foi salva em outro aparelho")).toBeVisible();
  await expect(aluno).toHaveAttribute("aria-pressed", "true");

  // Nenhuma recarga perde a marcação nem a deixa passar por cima da outra versão.
  for (const recarga of ["primeira", "segunda"]) {
    await test.step(`${recarga} recarga`, async () => {
      await abrirTurmaNaChamada(page, TURMA_A);
      await expect(situacao).toHaveText("Salva em outro aparelho");
      await expect(aluno).toHaveAttribute("aria-pressed", "true");
      expect(await rascunhoGravado(page, dia, turmaId)).not.toBeNull();
    });
  }
  await barraDaChamada(secao)
    .getByRole("button", { name: "Recarregar versão salva", exact: true })
    .click();
  await expect(situacao).toHaveText(/^Salva às \d{2}:\d{2}$/);
  await expect(aluno).toHaveAccessibleName(/^E2E Turmas Aluno A: presente\./);
  expect(await rascunhoGravado(page, dia, turmaId)).toBeNull();
  const resposta = await page.request.get(`/api/frequencias?dia=${dia}&turmaId=${turmaId}`);
  expect(await resposta.json()).toMatchObject({ frequencia: { revisao: 2, faltas: [] } });
});

test("depois de recarregar, a Chamada volta ao dia e à turma do rascunho", async ({ page }) => {
  const secao = await abrirTurmaNaChamada(page, /^E2E Turmas B$/);
  await escolherDataNoPeriodo(page, "Data da chamada", diaAnterior);
  const aluno = secao.getByRole("button", { name: /^E2E Turmas Aluno B:/ });
  await aluno.click();
  await expect(situacaoDaChamada(secao)).toHaveText("Alterações não salvas");

  async function conferirRascunho() {
    await expect(
      secao.getByRole("button", { name: "Turma da chamada: E2E Turmas B", exact: true }),
    ).toBeVisible();
    await expect(secao.locator("#dia-frequencia")).toHaveAccessibleName(
      new RegExp(`^Data da chamada: .*${rotuloData(diaAnterior)}`),
    );
    await expect(aluno).toHaveAttribute("aria-pressed", "true");
  }
  await page.reload();
  await conferirRascunho();

  await trocarVisao(page, "Painel", "painel");
  await page.reload();
  await abrirDiaSeResumo(page);
  await trocarVisao(page, "Chamada", "chamada");
  await conferirRascunho();

  // No Painel recarregado, os atalhos levam ao rascunho, e nunca a outra turma por cima dele.
  await trocarVisao(page, "Painel", "painel");
  await page.reload();
  await abrirDiaSeResumo(page);
  await escolherDataNoPeriodo(page, "Escolher outro dia", diaAnterior);
  const atalho = (turma: string) =>
    page.getByRole("button", { name: new RegExp(`^Abrir a chamada de E2E Turmas ${turma},`) });
  await atalho("A").click();
  await expect(
    page.getByText("Salve ou descarte o rascunho da Chamada antes de mudar de dia ou turma.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator("main").first()).toHaveAttribute("data-visao", "painel");
  await atalho("B").click();
  await conferirRascunho();
});

test("a falha ao gravar o rascunho avisa e conserva a cópia anterior", async ({ page }) => {
  const dia = diaDeChamada();
  const secao = await abrirChamada(page, TURMA_A);
  await alunoDaTurmaA(secao).click();
  await expect.poll(() => rascunhoGravado(page, dia, turmaId)).not.toBeNull();
  const copia = await rascunhoGravado(page, dia, turmaId);
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (chave: string, valor: string) {
      if (this === sessionStorage && chave.startsWith("frequencia:rascunho:"))
        throw new DOMException("Falha sintética", "QuotaExceededError");
      original.call(this, chave, valor);
    };
  });
  await secao.getByRole("button", { name: "Presente: E2E Turmas Aluno A", exact: true }).click();
  await expect(page.getByText(/As alterações mais recentes estão apenas nesta aba/)).toBeVisible();
  expect(await rascunhoGravado(page, dia, turmaId)).toBe(copia);

  await abrirTurmaNaChamada(page, TURMA_A);
  await expect(situacaoDaChamada(secao)).toHaveText("Alterações não salvas");
  await expect(alunoDaTurmaA(secao)).toHaveAttribute("aria-pressed", "true");
});
