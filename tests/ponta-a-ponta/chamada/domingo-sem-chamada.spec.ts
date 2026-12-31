// Domingo não tem chamada: no calendário ele abre o resumo da semana, aos domingos as telas do
// dia começam nesse resumo, e a API recusa a gravação.
import { expect, test } from "@playwright/test";
import { ehDomingo, rotuloData, rotuloDataCurta } from "@/domain/frequencia";
import { semanaEncerrada } from "@/domain/resumo-semana";
import { comBanco, criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { navegarCalendario, ultimoDomingo } from "../helpers/calendario-historico";
import { diaCorrente } from "../helpers/dia";
import {
  abrirTurmaNaChamada,
  aguardarHidratacao,
  barraDaChamada,
  escolherDataNoPeriodo,
  trocarVisao,
} from "../helpers/pagina";

test.use({ serviceWorkers: "block" });

test.beforeAll(async () => {
  await criarMassaE2E();
  // Uma grade antiga com domingo não pode trazer o domingo de volta.
  await comBanco((cliente) =>
    cliente.query(
      "update horarios set dias_semana = $1 where turma_id in (select t.id from turmas t join series s on s.id = t.serie_id where s.nome = 'E2E Ano')",
      [[1, 2, 3, 4, 5, 6, 7]],
    ),
  );
});

test.afterAll(limparMassaE2E);

/** Nome do campo da data enquanto a tela mostra o resumo da semana encerrada no domingo. */
function nomeDoResumo(domingo: string): string {
  const semana = semanaEncerrada(domingo) ?? [];
  return `Resumo da semana: ${rotuloDataCurta(semana[0] ?? "")} a ${rotuloDataCurta(semana.at(-1) ?? "")}`;
}

test("o domingo fecha a semana do calendário, abre o resumo e devolve a chamada do dia", async ({
  page,
}) => {
  const domingo = ultimoDomingo();
  const segunda = semanaEncerrada(domingo)?.[0] ?? "";
  const secao = await abrirTurmaNaChamada(page, /^E2E Ano A$/);
  const campo = secao.locator("#dia-frequencia");
  await campo.click();
  const calendario = page.getByRole("dialog", { name: "Data da chamada", exact: true });
  await navegarCalendario(calendario, domingo.slice(0, 7));
  const dias = calendario.locator("button[data-dia]");
  const ordem = await dias.evaluateAll((celulas) =>
    celulas.map((celula) => celula.getAttribute("data-dia")),
  );
  expect(ordem.indexOf(domingo) % 7).toBe(6);
  const celula = calendario.locator(`button[data-dia="${domingo}"]`);
  await expect(celula).toHaveAccessibleName(/resumo da semana anterior/);
  await celula.click();

  const resumo = secao.getByRole("region", { name: "Resumo da semana", exact: true });
  await expect(campo).toHaveAttribute("aria-label", nomeDoResumo(domingo));
  await expect(resumo).toBeVisible();
  await expect(barraDaChamada(secao)).toHaveCount(0);

  await escolherDataNoPeriodo(page, "Resumo da semana", segunda);
  await expect(campo).toHaveAttribute(
    "aria-label",
    new RegExp(`^Data da chamada: .*${rotuloData(segunda)}`),
  );
  await expect(resumo).toHaveCount(0);
  await expect(barraDaChamada(secao)).toBeVisible();
});

test("as telas do dia abrem em hoje e, aos domingos, no resumo da semana", async ({ page }) => {
  const hoje = diaCorrente();
  await page.goto("/");
  await aguardarHidratacao(page);
  for (const [nome, visao, campo, rotulo] of [
    ["Painel", "painel", "#dia-painel", "Escolher outro dia"],
    ["Chamada", "chamada", "#dia-frequencia", "Data da chamada"],
    ["Chamada Parcial", "chamada-parcial", "#dia-chamada-parcial", "Data da chamada parcial"],
  ] as const) {
    await trocarVisao(page, nome, visao, { manterResumo: true });
    await expect(page.locator(campo)).toHaveAttribute(
      "aria-label",
      ehDomingo(hoje) ? nomeDoResumo(hoje) : new RegExp(`^${rotulo}: .*${rotuloData(hoje)}`),
    );
  }
});

test("a API recusa a chamada de domingo mesmo com domingo na grade da turma", async ({
  request,
}) => {
  const turmaId = await comBanco(async (cliente) => {
    const resultado = await cliente.query<{ id: string }>(
      "select t.id from turmas t join series s on s.id = t.serie_id where s.nome = 'E2E Ano'",
    );
    return resultado.rows[0]?.id;
  });
  const resposta = await request.post("/api/frequencias", {
    data: { dia: ultimoDomingo(), turmaId, faltas: [], revisao: 0 },
  });
  expect(resposta.status()).toBe(400);
  expect(await resposta.json()).toMatchObject({ error: "Domingo não tem aula nem chamada." });
});
