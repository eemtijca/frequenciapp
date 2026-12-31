// Chamada com saída por aula: a falta em parte das aulas e a justificativa valem na recarga,
// no Histórico e na Grade. O modo por aula é ligado pela configuração.
import { expect, test } from "@playwright/test";
import { criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { escolherMesNoPeriodo } from "../helpers/calendario";
import { diaDeChamada } from "../helpers/dia";
import {
  abrirChamada,
  escolherTurmaNaGrade,
  salvarChamada,
  selecionarRelatorio,
} from "../helpers/pagina";

test.beforeAll(async ({ request }) => {
  await criarMassaE2E();
  await request.patch("/api/configuracoes", { data: { frequenciaPorAula: true } });
});

test.afterAll(async ({ request }) => {
  await request.patch("/api/configuracoes", { data: { frequenciaPorAula: false } });
  await limparMassaE2E();
});

test("a falta em parte das aulas e a justificada chegam aos relatórios", async ({ page }) => {
  const dia = diaDeChamada();
  const secao = await abrirChamada(page, /^E2E Ano A$/);
  const um = secao.getByRole("button", { name: /^E2E Aluno Um:/ });
  const dois = secao.getByRole("button", { name: /^E2E Aluno Dois:/ });

  await um.click();
  const aulas = secao.getByRole("button", {
    name: "Aulas em que E2E Aluno Um faltou",
    exact: true,
  });
  await expect(aulas).toHaveText("Todas as aulas");
  await aulas.click();
  await secao.getByRole("button", { name: "3ª 08:40", exact: true }).click();
  await expect(aulas).toHaveText("2 de 3 aulas");

  await dois.click();
  await secao
    .getByRole("combobox", { name: "Justificativa da falta de E2E Aluno Dois", exact: true })
    .click();
  await page.getByRole("option", { name: "Doente", exact: true }).click();
  await expect(
    secao.getByText("0 presentes, 2 faltas, 1 em parte das aulas", { exact: true }),
  ).toBeVisible();
  await salvarChamada(secao);

  // A marcação sobrevive à recarga.
  await abrirChamada(page, /^E2E Ano A$/);
  await expect(um).toHaveAccessibleName(/^E2E Aluno Um: falta em 2 de 3 aulas\./);
  await expect(dois).toHaveAccessibleName(/^E2E Aluno Dois: falta justificada, Doente\./);

  const historico = await selecionarRelatorio(page, "Histórico");
  await escolherMesNoPeriodo(page, historico, "Mês do histórico", dia.slice(0, 7));
  await expect(historico.getByText(/1 saída parcial/).first()).toBeVisible();

  const grade = await selecionarRelatorio(page, "Grade");
  await escolherTurmaNaGrade(page, /^E2E Ano A$/);
  await escolherMesNoPeriodo(page, grade, "Mês da consulta", dia.slice(0, 7));
  for (const leitura of [
    `E2E Aluno Um presente em parte das aulas em ${dia}, 2 de 3 aulas`,
    `E2E Aluno Dois com falta justificada em ${dia}`,
  ])
    await expect(grade.getByRole("img", { name: leitura, exact: true })).toBeVisible();
});
