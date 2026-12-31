// Situação da Chamada: a barra distingue a chamada por fazer do rascunho, da salva e da leitura
// que não chegou.
import { expect, test, type Page } from "@playwright/test";
import { comBanco, criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { diaDeChamada } from "../helpers/dia";
import {
  abrirChamada,
  barraDaChamada,
  liberarSabadoSeNecessario,
  salvarChamada,
  situacaoDaChamada,
} from "../helpers/pagina";

test.use({ serviceWorkers: "block" });

const TURMA = /^E2E Ano A$/;
let turmaId = "";

test.beforeEach(async () => {
  await criarMassaE2E();
  turmaId = await comBanco(async (cliente) => {
    const { rows } = await cliente.query<{ turma_id: string }>(
      "select turma_id from alunos where nome = 'E2E Aluno Um'",
    );
    return rows[0]?.turma_id ?? "";
  });
});

test.afterAll(limparMassaE2E);

async function lerChamada(page: Page) {
  const resposta = await page.request.get(
    `/api/frequencias?dia=${diaDeChamada()}&turmaId=${turmaId}`,
  );
  expect(resposta.status()).toBe(200);
  const { frequencia } = (await resposta.json()) as {
    frequencia: { faltas: { alunoId: string; justificativa?: string }[] } | null;
  };
  return frequencia;
}

test("recupera o rascunho na recarga e só o descarta depois de confirmar", async ({ page }) => {
  const secao = await abrirChamada(page, TURMA);
  const situacao = situacaoDaChamada(secao);
  const aluno = secao.getByRole("button", { name: /^E2E Aluno Um:/ });
  await expect(situacao).toHaveText("Chamada não iniciada");
  await aluno.click();
  await expect(situacao).toHaveText("Alterações não salvas");

  await abrirChamada(page, TURMA);
  await expect(situacao).toHaveText("Alterações não salvas");
  await expect(aluno).toHaveAttribute("aria-pressed", "true");
  expect(await lerChamada(page)).toBeNull();

  // Com alterações, o campo da data avisa em vez de abrir.
  await secao.locator("#dia-frequencia").click();
  await expect(
    page.getByText("Salve ou descarte as alterações para mudar a data ou a turma.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Data da chamada", exact: true })).toHaveCount(0);

  const descartar = barraDaChamada(secao).getByRole("button", { name: "Descartar", exact: true });
  const janela = page.getByRole("alertdialog", { name: "Descartar as alterações?", exact: true });
  await descartar.click();
  await janela.getByRole("button", { name: "Continuar marcando", exact: true }).click();
  await expect(aluno).toHaveAttribute("aria-pressed", "true");
  await descartar.click();
  await janela.getByRole("button", { name: "Descartar", exact: true }).click();
  await liberarSabadoSeNecessario(secao);
  await expect(situacao).toHaveText("Chamada não iniciada");
  await expect(aluno).toHaveAttribute("aria-pressed", "false");
});

test("salva a turma inteira presente sem marcar ninguém", async ({ page }) => {
  const secao = await abrirChamada(page, TURMA);
  await salvarChamada(secao);
  await expect(situacaoDaChamada(secao)).toHaveText(/^Salva às \d{2}:\d{2}$/);
  await expect(secao.getByText("2 presentes", { exact: true })).toBeVisible();
  expect((await lerChamada(page))?.faltas).toEqual([]);
});

test("a leitura pendente ou com falha não passa por chamada não iniciada", async ({ page }) => {
  const secao = await abrirChamada(page, TURMA);
  const situacao = situacaoDaChamada(secao);
  let responder: () => void = () => undefined;
  const espera = new Promise<void>((resolver) => {
    responder = resolver;
  });
  const caminho = "**/api/frequencias?dia=**";
  await page.route(caminho, async (rota) => {
    await espera;
    await rota.fulfill({
      status: 503,
      json: { error: "Não foi possível carregar a frequência." },
    });
  });
  await page.getByRole("button", { name: "Atualizar tela", exact: true }).first().click();
  await expect(situacao).toHaveText("Carregando...");
  await expect(
    secao.getByRole("status").filter({ hasText: "Carregando chamada..." }),
  ).toBeVisible();
  responder();
  await expect(situacao).toHaveText("Falha ao carregar");
  await expect(secao.getByRole("list", { name: "Alunos da chamada", exact: true })).toHaveCount(0);

  await page.unroute(caminho);
  await secao.getByRole("button", { name: "Tentar novamente", exact: true }).click();
  await liberarSabadoSeNecessario(secao);
  await expect(situacao).toHaveText("Chamada não iniciada");
});
