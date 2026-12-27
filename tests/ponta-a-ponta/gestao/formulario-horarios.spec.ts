// Importação no gerador com Picker e planilha simulados. O rascunho usa a API da escola.
import { expect, test, type Page } from "@playwright/test";
import type { RascunhoSemanal } from "@/domain/gerador-horarios/plano";
import { comBanco } from "../helpers/banco";
import { aguardarHidratacao } from "../helpers/pagina";

const gerador = "/api/gerador-horarios";
const formulario = `${gerador}/formulario`;
const origem = { arquivo: "E2E Disponibilidade", aba: "Respostas ao formulário 1" };
const id = "planilha-formulario-sintetica";
const docente = "E2E Formulário";
const email = "e2e-docente@escola.exemplo";
const segunda = { dia: 1, tempoId: 1 };
const terca = { dia: 2, tempoId: 2 };

async function limpar() {
  await comBanco(async (banco) => {
    await banco.query(
      "delete from planejamentos_semanais where plano #>> '{professores,0,nome}' = $1",
      [docente],
    );
  });
}

test.use({ serviceWorkers: "block" });
test.beforeEach(limpar);
test.afterEach(limpar);

async function ler(page: Page): Promise<RascunhoSemanal> {
  const resposta = await page.request.get(gerador);
  expect(resposta.ok()).toBeTruthy();
  return resposta.json();
}

async function abrirProfessores(page: Page) {
  await page.goto("/?visao=gerador-horarios");
  await aguardarHidratacao(page);
  await page.getByRole("tab", { name: "Professores" }).click();
}

async function salvar(page: Page) {
  const botao = page.getByRole("button", { name: "Salvar rascunho", exact: true });
  const gravacao = page.waitForResponse(
    (resposta) => resposta.url().endsWith(gerador) && resposta.request().method() === "PUT",
  );
  await botao.click();
  expect((await gravacao).status()).toBe(200);
  await expect(botao).toBeHidden();
  return ler(page);
}

async function simularSeletor(page: Page) {
  await page.route("**/api/planilha/google/acesso*", (rota) =>
    rota.fulfill({ json: { acesso: "e2e", pickerApiKey: "e2e", projectNumber: "123" } }),
  );
  await page.route("https://apis.google.com/js/api.js", (rota) =>
    rota.fulfill({
      contentType: "application/javascript",
      body: `
        window.gapi = { load: (_, pronto) => pronto() };
        window.google = { picker: {
          ViewId: { SPREADSHEETS: "planilhas" },
          DocsViewMode: { LIST: "lista" },
          Action: { PICKED: "picked" },
          DocsView: class { setMode() { return this; } },
          PickerBuilder: class {
            setOAuthToken() { return this; }
            setDeveloperKey() { return this; }
            setAppId() { return this; }
            setOrigin() { return this; }
            addView() { return this; }
            setCallback(responder) { this.responder = responder; return this; }
            build() { return this; }
            setVisible(visivel) {
              if (visivel) this.responder({ action: "picked", docs: [{ id: "${id}", name: "${origem.arquivo}" }] });
            }
          }
        } };
      `,
    }),
  );
  let vinculada = false;
  await page.route(`**${formulario}`, (rota) => {
    const pedido = rota.request();
    if (pedido.method() === "POST") {
      expect(pedido.postDataJSON()).toEqual({ id });
      return rota.fulfill({ json: { abas: [{ id: 0, nome: origem.aba }] } });
    }
    if (pedido.method() === "DELETE") vinculada = false;
    if (pedido.method() === "PUT") {
      expect(pedido.postDataJSON()).toMatchObject({
        id,
        abaId: 0,
        semana: { dias: [1, 2, 3, 4, 5] },
      });
      vinculada = true;
    }
    return rota.fulfill({ json: { origem: vinculada ? origem : null, conectado: true } });
  });
}

test("a administração vincula a aba e confirma a troca de bloqueios antes de salvar", async ({
  page,
}) => {
  await simularSeletor(page);
  await page.route(`**${formulario}/respostas`, (rota) =>
    rota.fulfill({ json: { origem, respostas: [{ linha: 2, email, indisponiveis: [terca] }] } }),
  );
  await abrirProfessores(page);
  await page.getByRole("button", { name: "Adicionar professor" }).click();
  const cadastro = page.getByRole("dialog", { name: "Adicionar professor" });
  await cadastro.getByLabel("Nome do professor").fill(docente);
  await cadastro.getByLabel("E-mail do formulário").fill(email.toUpperCase());
  await cadastro.getByLabel("Limite semanal de aulas").fill("8");
  await cadastro
    .getByRole("button", { name: "Indisponível segunda-feira das 07:20 às 08:10" })
    .click();
  await cadastro.getByRole("button", { name: "Adicionar professor" }).click();
  const inicial = await salvar(page);
  expect(inicial.plano.professores[0]).toMatchObject({ email, indisponiveis: [segunda] });

  await page.getByRole("button", { name: "Importar respostas" }).click();
  const modelo = page.getByRole("button", { name: "Como montar o formulário" });
  await modelo.click();
  await expect(page.getByText("07:20 - 08:10", { exact: false })).toBeVisible();
  await modelo.click();
  await page.getByRole("button", { name: "Escolher planilha" }).click();
  await page.getByRole("button", { name: "Vincular aba" }).click();
  await expect(page.getByRole("button", { name: "Trocar planilha" })).toBeVisible();
  const conferir = page.getByRole("button", { name: "Conferir respostas" });
  await conferir.click();
  const previa = page.getByRole("dialog", { name: "Disponibilidade dos professores" });
  await expect(previa).toContainText("Alterada");
  await expect(previa).toContainText("07:20");
  await expect(previa).toContainText("08:10");
  await previa.getByRole("button", { name: "Cancelar" }).click();
  await expect(previa).toBeHidden();
  await expect(page.getByRole("button", { name: "Salvar rascunho" })).toHaveCount(0);
  await conferir.click();
  const aplicar = previa.getByRole("button", { name: "Aplicar ao rascunho" });
  const escolha = previa.getByRole("checkbox", { name: `Aplicar resposta de ${docente}` });
  await escolha.uncheck();
  await expect(aplicar).toBeDisabled();
  await escolha.check();
  await aplicar.click();
  await expect(previa).toBeHidden();
  expect(await ler(page)).toEqual(inicial);
  const salvo = await salvar(page);
  expect(salvo.plano.professores[0]).toMatchObject({
    email,
    limiteSemanal: 8,
    indisponiveis: [terca],
  });
  await conferir.click();
  await expect(previa).toContainText("Sem alteração");
  await expect(aplicar).toBeDisabled();
  await previa.getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Desvincular" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Desvincular" }).click();
  await expect(page.getByRole("button", { name: "Escolher planilha" })).toBeVisible();
  expect(await ler(page)).toEqual(salvo);
});

test("a coordenação confere pendências e aplica só as respostas completas com vínculo único", async ({
  page,
  browser,
}) => {
  const inicial = await ler(page);
  const professores = [
    email,
    "e2e-b@escola.exemplo",
    "e2e-c@escola.exemplo",
    "e2e-d@escola.exemplo",
    null,
  ].map((endereco, i) => ({
    id: i + 1,
    nome: i === 0 ? docente : `${docente} ${i}`,
    ...(endereco ? { email: endereco } : {}),
    limiteSemanal: null,
    indisponiveis: [segunda],
  }));
  const salvo = await page.request.put(gerador, {
    data: { revisao: inicial.revisao, plano: { ...inicial.plano, professores } },
  });
  expect(salvo.ok()).toBeTruthy();
  const configuracoes = await page.request.get("/api/configuracoes");
  expect(configuracoes.ok()).toBeTruthy();
  const permissao = (await configuracoes.json()).configuracoes.geradorParaCoordenacao;
  const coord = await browser.newPage({
    storageState: "tests/ponta-a-ponta/.auth/coordenacao.json",
    serviceWorkers: "block",
  });
  try {
    const liberacao = await page.request.patch("/api/configuracoes", {
      data: { geradorParaCoordenacao: true },
    });
    expect(liberacao.ok()).toBeTruthy();
    await coord.route(`**${formulario}`, (rota) => rota.fulfill({ json: { origem } }));
    await coord.route(`**${formulario}/respostas`, (rota) => {
      expect(rota.request().postDataJSON()).toEqual({
        semana: { dias: inicial.plano.dias, tempos: inicial.plano.tempos },
      });
      return rota.fulfill({
        json: {
          origem,
          respostas: [
            { linha: 2, email, indisponiveis: [terca] },
            { linha: 3, email: "e2e-b@escola.exemplo", indisponiveis: [] },
            { linha: 4, email: "e2e-b@escola.exemplo", indisponiveis: [terca] },
            { linha: 5, email: "e2e-c@escola.exemplo", indisponiveis: null },
            { linha: 6, email: "e2e-extra@escola.exemplo", indisponiveis: [] },
          ],
        },
      });
    });
    await abrirProfessores(coord);
    await coord.getByRole("button", { name: "Importar respostas" }).click();
    const conferir = coord.getByRole("button", { name: "Conferir respostas" });
    await expect(conferir).toBeVisible();
    await expect(
      coord.getByRole("button", { name: /Trocar planilha|Escolher planilha|Desvincular/ }),
    ).toHaveCount(0);
    await conferir.click();
    const previa = coord.getByRole("dialog", { name: "Disponibilidade dos professores" });
    for (const rotulo of ["Duplicada", "Incompleta", "Pendente", "Sem e-mail", "Sem vínculo"]) {
      await expect(previa).toContainText(rotulo);
    }
    await previa.getByRole("button", { name: "Aplicar ao rascunho" }).click();
    const resultado = await salvar(coord);
    expect(resultado.plano.professores).toEqual([
      { ...professores[0], indisponiveis: [terca] },
      ...professores.slice(1),
    ]);
  } finally {
    await coord.close();
    const restaurada = await page.request.patch("/api/configuracoes", {
      data: { geradorParaCoordenacao: permissao },
    });
    expect(restaurada.ok()).toBeTruthy();
  }
});
