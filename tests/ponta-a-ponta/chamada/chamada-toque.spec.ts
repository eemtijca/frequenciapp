// Toque na linha da Chamada: as marcas segmentadas F e P alternam a falta no toque e no clique.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { aguardarHidratacao, liberarSabadoSeNecessario, trocarVisao } from "../helpers/pagina";

test.use({ serviceWorkers: "block" });

test.beforeAll(async () => {
  await criarMassaE2E();
});

test.afterAll(async () => {
  await limparMassaE2E();
});

async function abrirChamada(page: Page) {
  await page.goto("/");
  await aguardarHidratacao(page);
  await trocarVisao(page, "Chamada", "chamada");
  const painel = page.locator('section[aria-label="Fazer chamada"]');
  const pilula = painel
    .getByRole("group", { name: "Turma atual" })
    .getByRole("button", { name: /E2E Ano A/ });
  if (await pilula.isVisible().catch(() => false)) await pilula.click();
  await liberarSabadoSeNecessario(painel);
  const aluno = painel.getByRole("button", { name: /^E2E Aluno Um/ });
  await expect(aluno).toHaveAttribute("aria-pressed", "false");
  // Liberar o sábado insere a faixa de situação e desce a lista; o toque por
  // coordenadas só mede a posição depois disso e com o diálogo fora da tela.
  await expect(aluno).toBeEnabled();
  await expect(page.getByRole("alertdialog", { includeHidden: true })).not.toBeAttached();
  return { painel, aluno };
}

async function centroDaMarca(painel: Locator, nome: string) {
  const marca = painel.getByRole("button", { name: nome, exact: true });
  await marca.scrollIntoViewIfNeeded();
  await expect(marca).toBeInViewport();
  const caixa = await marca.boundingBox();
  if (!caixa) throw new Error(`Marca ${nome} sem posição.`);
  return { x: caixa.x + caixa.width / 2, y: caixa.y + caixa.height / 2 };
}

test.describe("toque", () => {
  test.use({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });

  test("o toque na marca F marca a falta e o toque na marca P volta a presente", async ({
    page,
  }) => {
    const { painel, aluno } = await abrirChamada(page);
    const falta = await centroDaMarca(painel, "Falta: E2E Aluno Um");
    await page.touchscreen.tap(falta.x, falta.y);
    await expect(aluno).toHaveAttribute("aria-pressed", "true");
    // A linha cresce com o campo de justificativa; o segundo toque usa o centro atual.
    const presente = await centroDaMarca(painel, "Presente: E2E Aluno Um");
    await page.touchscreen.tap(presente.x, presente.y);
    await expect(aluno).toHaveAttribute("aria-pressed", "false");
  });
});

test("o clique na marca F com o mouse pressionado marca a falta", async ({ page }) => {
  const { painel, aluno } = await abrirChamada(page);
  const falta = await centroDaMarca(painel, "Falta: E2E Aluno Um");
  await page.mouse.move(falta.x, falta.y);
  await page.mouse.down();
  // Segurar o botão mantém o estado :active sobre a marca segmentada.
  await page.waitForTimeout(200);
  await page.mouse.up();
  await expect(aluno).toHaveAttribute("aria-pressed", "true");
  // A justificativa é opcional: o campo aparece abaixo do aluno, com a lista fechada.
  await expect(
    painel.getByRole("combobox", { name: "Justificativa da falta de E2E Aluno Um" }),
  ).toHaveAttribute("aria-expanded", "false");
});
