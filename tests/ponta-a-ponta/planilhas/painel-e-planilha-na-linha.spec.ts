// Painel que se atualiza ao voltar para a aba do navegador e botão da planilha ao lado
// das abas Saídas e Entradas. Dados sintéticos.
import { expect, test } from "@playwright/test";
import { mesSeguinte, ultimoDiaDeChamada } from "@/domain/frequencia";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { diaCorrente } from "../helpers/dia";
import { aguardarHidratacao, escolherDataNoPeriodo, trocarVisao } from "../helpers/pagina";

test.beforeAll(criarMassaE2E);
test.afterAll(limparMassaE2E);

test.describe("atualização do Painel ao voltar para a aba", () => {
  test.use({ serviceWorkers: "block" });

  test("relê o dia aberto e o mês em uso, sem ninguém tocar em atualizar", async ({ page }) => {
    const mesAtual = diaCorrente().slice(0, 7);
    const dia = ultimoDiaDeChamada(`${mesSeguinte(mesAtual, -1)}-15`);
    await page.goto("/");
    await aguardarHidratacao(page);

    // A resposta sintética usa os alunos da massa, sem gravar frequências no banco.
    const respostaAlunos = await page.request.get("/api/alunos");
    expect(respostaAlunos.status()).toBe(200);
    const { alunos } = (await respostaAlunos.json()) as {
      alunos: { id: string; nome: string; turmaId: string }[];
    };
    const daMassa = alunos.filter((aluno) => /^E2E Aluno (Um|Dois)$/.test(aluno.nome));
    const [primeiro, segundo] = daMassa;
    if (!primeiro || !segundo) throw new Error("Massa E2E incompleta.");
    expect(primeiro.turmaId).toBe(segundo.turmaId);
    let faltou = false;
    const consultas: string[] = [];
    await page.route("**/api/frequencias?*", async (rota) => {
      const { searchParams } = new URL(rota.request().url());
      consultas.push(searchParams.toString());
      const [de, ate] = [searchParams.get("de"), searchParams.get("ate")];
      if (!de || !ate || dia < de || dia > ate) return rota.continue();
      await rota.fulfill({
        json: {
          frequencias: [
            {
              dia,
              turmaId: primeiro.turmaId,
              revisao: 1,
              atualizadoEm: `${dia}T12:00:00.000Z`,
              atualizadoPorNome: "E2E",
              alunos: daMassa.map((aluno) => aluno.id),
              aulas: ["aula-sintetica"],
              faltas: faltou ? [{ alunoId: primeiro.id, horarios: ["aula-sintetica"] }] : [],
            },
          ],
        },
      });
    });
    await trocarVisao(page, "Painel", "painel");
    await escolherDataNoPeriodo(page, "Escolher outro dia", dia);
    const resumo = page.getByRole("group", { name: "Resumo do dia", exact: true });
    await expect(resumo).toContainText("0,0% de infrequência");

    faltou = true;
    consultas.length = 0;
    // O Painel volta a ouvir a aba do navegador em um efeito, depois que o calendário fecha.
    await expect(async () => {
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect(resumo).toContainText("50,0% de infrequência", { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    expect(consultas).toContain(`mes=${mesAtual}`);
  });
});

test("Saídas e entradas: o botão da planilha fica na linha das abas", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/?visao=saidas&aba=saidas");
  await aguardarHidratacao(page);
  const abas = page.getByRole("tablist", { name: "Tipo de registro" });
  const botao = page.getByRole("button", { name: "Enviar saídas e entradas para a planilha" });
  const caixaAbas = await abas.boundingBox();
  const caixaBotao = await botao.boundingBox();
  if (!caixaAbas || !caixaBotao) throw new Error("Abas ou botão da planilha indisponíveis.");
  expect(caixaBotao.width).toBe(TOKENS_LAYOUT.controle.medio);
  expect(caixaBotao.height).toBe(TOKENS_LAYOUT.controle.medio);
  expect(caixaBotao.y + caixaBotao.height / 2).toBeCloseTo(caixaAbas.y + caixaAbas.height / 2, 0);
  expect(caixaBotao.x + caixaBotao.width).toBeLessThanOrEqual(360);

  const raio = (elemento: Element) =>
    Number.parseFloat(getComputedStyle(elemento).borderBottomLeftRadius);
  const selecionada = abas.getByRole("tab", { name: "Saídas", selected: true, exact: true });
  const caixaSelecionada = await selecionada.boundingBox();
  if (!caixaSelecionada) throw new Error("Aba Saídas não selecionada.");
  expect((await abas.evaluate(raio)) - (await selecionada.evaluate(raio))).toBeCloseTo(
    caixaSelecionada.x - caixaAbas.x,
    0,
  );

  // Sem faixa de título vazia: a data vem logo abaixo da linha das abas.
  const data = page.locator("#dia-saidas");
  const caixaData = await data.boundingBox();
  if (!caixaData) throw new Error("Seletor de data indisponível.");
  expect(caixaData.y - (caixaAbas.y + caixaAbas.height)).toBeLessThan(40);

  const estouro = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(estouro).toBe(false);

  // O mesmo botão único atende as duas abas: não há botão separado nas Entradas.
  await page.getByRole("tab", { name: "Entradas", exact: true }).click();
  await expect(botao).toHaveCount(1);
  await expect(botao).toBeVisible();
});

test("Planilha disponível abre a mesma janela por teclado nas Entradas", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Só o estado da integração é simulado; o teste não confirma envio.
  await page.route("**/api/planilha-saidas/estado", (rota) =>
    rota.fulfill({
      json: {
        estado: {
          ativa: true,
          modo: "conservador",
          modoCompletoAte: null,
          configurada: true,
          podeEnviar: true,
        },
      },
    }),
  );
  await page.goto("/?visao=saidas&aba=entradas");
  await aguardarHidratacao(page);
  const botao = page.getByRole("button", { name: "Enviar saídas e entradas para a planilha" });
  await expect(botao).toBeEnabled();
  await botao.focus();
  await page.keyboard.press("Enter");
  const janela = page.getByRole("dialog", { name: /^Enviar saídas e entradas/ });
  await expect(janela).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(janela).toBeHidden();
  await expect(botao).toBeFocused();
});

for (const largura of [390, 1440]) {
  test(`Saídas e Entradas: a Planilha não reduz a largura dos painéis a ${largura} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: largura, height: 900 });
    await page.goto("/?visao=saidas&aba=saidas");
    await aguardarHidratacao(page);

    const abas = page.getByRole("tablist", { name: "Tipo de registro", exact: true });
    const planilha = page.getByRole("button", {
      name: "Enviar saídas e entradas para a planilha",
      exact: true,
    });
    for (const nome of ["Saídas", "Entradas"]) {
      await abas.getByRole("tab", { name: nome, exact: true }).click();
      const painel = page.getByRole("tabpanel", { name: nome, exact: true });
      const proximoDia = painel.getByRole("button", { name: "Dia seguinte", exact: true });
      await expect(proximoDia).toBeVisible();
      const [trilho, botao, conteudo, seta] = await Promise.all([
        abas.boundingBox(),
        planilha.boundingBox(),
        painel.boundingBox(),
        proximoDia.boundingBox(),
      ]);
      if (!trilho || !botao || !conteudo || !seta) {
        throw new Error("Controles ou painel indisponíveis.");
      }
      expect(conteudo.x).toBeCloseTo(trilho.x, 0);
      expect(conteudo.x + conteudo.width).toBeCloseTo(botao.x + botao.width, 0);
      // No celular o dia ocupa a linha; no computador ele não estica até a borda.
      if (largura === 390) expect(seta.x + seta.width).toBeCloseTo(botao.x + botao.width, 0);
    }
  });
}
