// Exportações protegidas nos três pontos do app, com senha local,
// cancelamento, extração real e ausência de download em caso de falha.
import { readFile } from "node:fs/promises";
import { expect, test, type Download, type Locator, type Page } from "@playwright/test";
import {
  abrirConfiguracoesDaGestao,
  selecionarCadastroGestao,
  selecionarCategoriaConfiguracoes,
} from "../../helpers/categorias-configuracoes";
import { ADMIN_E2E, criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import {
  baixarOriginal,
  exportarDaGrade,
  lerZipProtegido,
  preencherSenhaDoZip,
} from "../helpers/downloads";
import {
  aguardarHidratacao,
  escolherTurmaNaGrade,
  selecionarRelatorio,
  trocarVisao,
} from "../helpers/pagina";

const SENHA = "E2E frase exclusiva de exportação 2026!";
test.use({ serviceWorkers: "block" });
test.beforeAll(criarMassaE2E);
test.afterAll(limparMassaE2E);

async function abrirDownload(page: Page, tipo: "grade" | "relacao" | "copia"): Promise<Locator> {
  await page.goto("/");
  await aguardarHidratacao(page);
  if (tipo === "grade") {
    await selecionarRelatorio(page, "Grade");
    await escolherTurmaNaGrade(page, /^E2E Ano A$/);
    return exportarDaGrade(page, "Arquivo CSV");
  }
  await trocarVisao(page, "Gestão", "gestao");
  if (tipo === "relacao") {
    await selecionarCadastroGestao(page, "Alunos");
    await page.getByRole("button", { name: "Exportar relação" }).click();
  } else {
    await abrirConfiguracoesDaGestao(page);
    await selecionarCategoriaConfiguracoes(page, "Dados");
    await page
      .locator('[data-secao="config-copia"]')
      .getByRole("button", { name: "Baixar cópia" })
      .click();
  }
  return page.getByRole("dialog", { name: "Preparar download" });
}

for (const { tipo, zip, arquivo } of [
  { tipo: "grade", zip: "frequenciapp-grade.zip", arquivo: "grade.csv" },
  { tipo: "relacao", zip: "frequenciapp-relacao-alunos.zip", arquivo: "relacao-alunos.csv" },
  { tipo: "copia", zip: "frequenciapp-copia.zip", arquivo: "copia.json" },
] as const) {
  test(`baixa ${tipo} com AES-256 e senha apenas no navegador`, async ({ page }) => {
    const pedidos: string[] = [];
    page.on("request", (pedido) => pedidos.push(pedido.url() + (pedido.postData() ?? "")));
    const dialogo = await abrirDownload(page, tipo);
    await expect(dialogo.getByLabel("ZIP protegido por senha")).toBeChecked();
    await preencherSenhaDoZip(dialogo, SENHA);
    if (tipo === "copia")
      await dialogo.getByLabel("Senha atual do administrador").fill(ADMIN_E2E.senha);
    const downloads: Download[] = [];
    page.on("download", (baixado) => downloads.push(baixado));
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      dialogo
        .getByRole("button", { name: "Baixar ZIP protegido" })
        .click({ clickCount: 2, delay: 30 }),
    ]);
    await expect(dialogo).toHaveCount(0);
    expect(downloads).toHaveLength(1);
    expect(download.suggestedFilename()).toBe(zip);
    const arquivos = await lerZipProtegido(download, SENHA);
    expect([...arquivos.keys()]).toEqual([arquivo]);
    const conteudo = arquivos.get(arquivo)?.toString("utf8") ?? "";
    if (tipo === "copia") {
      const dados = JSON.parse(conteudo) as { alunos: { nome: string }[] };
      expect(dados.alunos.some((aluno) => aluno.nome === "E2E Aluno Um")).toBe(true);
    } else {
      expect(conteudo).toMatch(/^\uFEFF[\s\S]*E2E Aluno Um/);
    }
    expect(pedidos.join("\n")).not.toContain(SENHA);
    const persistido = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
    expect(persistido).not.toContain(SENHA);
    // A senha e a opção são reiniciadas em cada exportação.
    const proximo = await abrirDownload(page, tipo);
    await expect(proximo.getByLabel("Senha do ZIP", { exact: true })).toHaveValue("");
    await expect(proximo.getByLabel("ZIP protegido por senha")).toBeChecked();
  });
}

test("baixa o CSV original com o nome da turma de origem e avisa", async ({ page }) => {
  const download = await baixarOriginal(await abrirDownload(page, "grade"));
  expect(download.suggestedFilename()).toMatch(/e2e-ano-a.*\.csv$/);
  const conteudo = await readFile(await download.path(), "utf8");
  expect(conteudo).toMatch(/^\uFEFFAluno;Turma atual;/);
  expect(conteudo).toContain("E2E Aluno Um");
  await expect(page.getByText("Arquivo baixado.")).toBeVisible();
});

test("cancelar e senhas inválidas não solicitam a cópia nem geram download", async ({ page }) => {
  let consultas = 0;
  const downloads: Download[] = [];
  page.on("download", (arquivo) => downloads.push(arquivo));
  page.on("request", (pedido) => {
    if (new URL(pedido.url()).pathname === "/api/backup/exportar") consultas += 1;
  });
  const dialogo = await abrirDownload(page, "copia");
  await dialogo.getByRole("button", { name: "Baixar ZIP protegido" }).click();
  await expect(dialogo.getByRole("alert")).toContainText("senha atual do administrador");
  await dialogo.getByLabel("Senha atual do administrador").fill(ADMIN_E2E.senha);
  await dialogo.getByRole("button", { name: "Baixar ZIP protegido" }).click();
  await expect(dialogo.getByRole("alert")).toContainText("12 e 128");
  await dialogo.getByLabel("Senha do ZIP", { exact: true }).fill(SENHA);
  await dialogo.getByLabel("Confirmar senha do ZIP").fill(`${SENHA} errada`);
  await dialogo.getByRole("button", { name: "Baixar ZIP protegido" }).click();
  await expect(dialogo.getByRole("alert")).toContainText("confirmação");
  await dialogo.getByRole("button", { name: "Cancelar" }).click();
  expect(consultas).toBe(0);
  expect(downloads).toHaveLength(0);
  const novo = await abrirDownload(page, "copia");
  await expect(novo.getByLabel("Senha do ZIP", { exact: true })).toHaveValue("");
  await novo.getByRole("button", { name: "Cancelar" }).click();
});

for (const { tipo, nome, rota, erro, zip } of [
  {
    tipo: "grade",
    nome: "auditoria",
    rota: "**/api/exportacoes/registro",
    erro: "Não foi possível registrar a exportação.",
    zip: "frequenciapp-grade.zip",
  },
  {
    tipo: "copia",
    nome: "cópia",
    rota: "**/api/backup/exportar",
    erro: "Não foi possível preparar a cópia.",
    zip: "frequenciapp-copia.zip",
  },
] as const) {
  test(`falha na ${nome} não gera arquivo e permite tentar novamente`, async ({ page }) => {
    const downloads: Download[] = [];
    page.on("download", (arquivo) => downloads.push(arquivo));
    const dialogo = await abrirDownload(page, tipo);
    if (tipo === "copia")
      await dialogo.getByLabel("Senha atual do administrador").fill(ADMIN_E2E.senha);
    await page.route(rota, (pedido) => pedido.fulfill({ status: 503, json: { error: erro } }));
    await preencherSenhaDoZip(dialogo, SENHA);
    const baixar = dialogo.getByRole("button", { name: "Baixar ZIP protegido" });
    await baixar.click();
    await expect(dialogo.getByRole("alert")).toContainText(erro);
    expect(downloads).toHaveLength(0);
    await page.unroute(rota);
    const [download] = await Promise.all([page.waitForEvent("download"), baixar.click()]);
    expect(download.suggestedFilename()).toBe(zip);
  });
}

test("permite JSON original somente após escolher a opção sem senha", async ({ page }) => {
  const dialogo = await abrirDownload(page, "copia");
  await dialogo.getByLabel("Senha atual do administrador").fill(ADMIN_E2E.senha);
  await dialogo.getByLabel("Senha do ZIP", { exact: true }).fill(SENHA);
  await dialogo.getByLabel("Arquivo original sem senha").check();
  await expect(dialogo.getByText(/conteúdo ficará acessível/)).toBeVisible();
  await expect(dialogo.getByLabel("Senha do ZIP", { exact: true })).toHaveCount(0);
  const download = await baixarOriginal(dialogo);
  expect(download.suggestedFilename()).toMatch(/^frequenciapp-copia-.*\.json$/);
  expect(JSON.parse(await readFile(await download.path(), "utf8"))).toHaveProperty("alunos");
});
