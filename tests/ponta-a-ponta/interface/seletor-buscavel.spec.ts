// Busca compartilhada dentro de diálogo e em lista longa, com toque e área reduzida.
import { selecionarCadastroGestao } from "../../helpers/categorias-configuracoes";
import { expect, test } from "@playwright/test";
import { comBanco, criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { aguardarHidratacao, trocarVisao } from "../helpers/pagina";

test.beforeAll(async () => {
  await criarMassaE2E();
  await comBanco((banco) =>
    banco.query(
      "insert into alunos (nome, turma_id, turma_original_id, ordem) select 'E2E Lista ' || lpad(n::text, 2, '0'), t.id, t.id, n + 2 from turmas t join series s on s.id = t.serie_id cross join generate_series(1, 30) n where s.nome = 'E2E Ano' and t.nome = 'A'",
    ),
  );
});
test.afterAll(limparMassaE2E);

test("buscar uma turma mantém o formulário aberto ao reduzir a tela e cancelar a lista", async ({
  page,
}) => {
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Gestão", "gestao");
  await selecionarCadastroGestao(page, "Alunos");
  await page.getByRole("button", { name: "Novo aluno", exact: true }).click();
  const formulario = page.getByRole("dialog", { name: "Novo aluno", exact: true });
  const turma = formulario.getByRole("combobox", { name: "Turma atual", exact: true });
  // A lista acompanha a janela: reduza antes de abrir para testar o painel estreito.
  await page.setViewportSize({ width: 360, height: 500 });
  await turma.click();
  const busca = turma;
  await busca.press("Control+A");
  await busca.pressSequentially("E2E Ano");
  await expect(busca).toHaveValue("E2E Ano");
  await expect(busca).toBeFocused();
  await expect(formulario).toBeVisible();
  await busca.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(turma).toBeFocused();
  await expect(formulario).toBeVisible();
  await turma.click();
  await busca.press("Control+A");
  await busca.pressSequentially("E2E Ano A");
  await busca.press("Enter");
  await expect(turma).toHaveValue("E2E Ano A");
  await expect(formulario).toBeVisible();
  await formulario.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(formulario).toHaveCount(0);
});

test("a lista longa rola dentro do painel e seleciona por toque ou teclado", async ({
  page,
  isMobile,
}) => {
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Saídas e Entradas", "saidas");
  const aluno = page.locator("#saida-aluno");
  await aluno.click();
  const busca = aluno;
  const lista = page.getByRole("listbox");
  await expect(lista.getByRole("option")).toHaveCount(32);
  await lista.evaluate((elemento) => {
    elemento.scrollTop = elemento.scrollHeight;
  });
  const ultima = lista.getByRole("option", { name: /E2E Lista 30/ });
  await expect(ultima).toBeInViewport();
  if (isMobile) await ultima.tap();
  else await ultima.click();
  await expect(aluno).toHaveValue("E2E Lista 30 · E2E Ano A");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await aluno.click();
  await busca.press("Control+A");
  await busca.pressSequentially("E2E Aluno Dois");
  await expect(lista.getByRole("option")).toHaveCount(1);
  // O filtro deixa uma única opção; a seta destaca essa opção para o Enter.
  await busca.press("ArrowDown");
  await busca.press("Enter");
  await expect(aluno).toHaveValue("E2E Aluno Dois · E2E Ano A");
  await aluno.click();
  await busca.press("Control+A");
  await busca.pressSequentially("E2E Lista 01");
  await expect(lista.getByRole("option")).toHaveCount(1);
  // Clicar fora cancela a escolha sem alterar o aluno selecionado.
  await page.getByRole("heading", { name: "Registrar saída", exact: true }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(aluno).toHaveValue("E2E Aluno Dois · E2E Ano A");
});
