// Grade no navegador: proporção de aulas, detalhe do aluno e os PDFs que saem do retrato.
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Turma } from "@/domain/frequencia";
import type { RetratoGrade } from "@/domain/relatorio-grade";
import { criarMassaE2E, limparMassaE2E } from "../helpers/banco";
import { escolherMesNoPeriodo } from "../helpers/calendario";
import { diaCorrente, diaDeChamada } from "../helpers/dia";
import {
  baixarZipProtegido,
  continuarExportacao,
  escolherSaidaDaGrade,
  exportarDaGrade,
  lerZipProtegido,
} from "../helpers/downloads";
import { aguardarHidratacao, escolherTurmaNaGrade, selecionarRelatorio } from "../helpers/pagina";

const SENHA = "E2E frase exclusiva de exportação 2026!";
const HOJE = diaCorrente();
const DIA = diaDeChamada();
const MES = DIA.slice(0, 7);

test.use({ serviceWorkers: "block" });
test.beforeAll(criarMassaE2E);
test.afterAll(limparMassaE2E);

/** E2E Aluno Um falta às duas primeiras das três aulas do dia. */
async function gravarParcial(page: Page): Promise<void> {
  const { turmas } = (await (await page.request.get("/api/turmas")).json()) as { turmas: Turma[] };
  const turma = turmas.find((item) => item.rotulo === "E2E Ano A");
  const { alunos } = (await (await page.request.get("/api/alunos")).json()) as {
    alunos: { id: string; nome: string }[];
  };
  const aluno = alunos.find((item) => item.nome === "E2E Aluno Um");
  if (!turma || !aluno) throw new Error("Massa não encontrada.");
  const url = `/api/frequencias?dia=${DIA}&turmaId=${turma.id}`;
  const { frequencia } = (await (await page.request.get(url)).json()) as {
    frequencia: { revisao: number } | null;
  };
  const aulas = [...turma.horarios].sort((a, b) => a.ordem - b.ordem).map(({ id }) => id);
  const salva = await page.request.post("/api/frequencias", {
    data: {
      dia: DIA,
      turmaId: turma.id,
      revisao: frequencia?.revisao ?? 0,
      faltas: [{ alunoId: aluno.id, horarios: aulas.slice(0, 2) }],
      confirmarHistorico: true,
    },
  });
  expect(salva.ok(), await salva.text()).toBe(true);
}

async function abrirGrade(page: Page): Promise<Locator> {
  await gravarParcial(page);
  await page.goto("/");
  await aguardarHidratacao(page);
  const grade = await selecionarRelatorio(page, "Grade");
  await escolherTurmaNaGrade(page, /^E2E Ano A$/);
  // No domingo, dia 1º, a última chamada é do mês anterior.
  if (MES !== HOJE.slice(0, 7)) await escolherMesNoPeriodo(page, grade, "Mês da consulta", MES);
  return grade;
}

test("mostra a proporção de aulas e o detalhe, e baixa o relatório com o retrato do período", async ({
  page,
}) => {
  const pedidos: string[] = [];
  page.on("request", (pedido) => pedidos.push(pedido.url() + (pedido.postData() ?? "")));
  const grade = await abrirGrade(page);

  const marca = grade.getByRole("img", {
    name: `E2E Aluno Um presente em parte das aulas em ${DIA}, 2 de 3 aulas`,
    exact: true,
  });
  await expect(marca).toHaveText("S2/3");
  const linha = grade
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: "E2E Aluno Um", exact: true }) });
  await expect(linha.locator('[data-resumo="parciais"]')).toHaveText("1");
  await linha.getByRole("button", { name: "Ver faltas de E2E Aluno Um no período" }).click();
  const detalhe = page.getByRole("dialog", { name: "E2E Aluno Um", exact: true });
  await expect(detalhe.getByRole("list", { name: "Faltas" }).getByRole("listitem")).toHaveText(
    /, \d{1,2}Faltou a 2 de 3 aulas: 1ª, 2ªSem justificativa$/,
  );
  await detalhe.getByRole("button", { name: "Fechar", exact: true }).click();

  const resposta = page.waitForResponse(
    (item) => new URL(item.url()).pathname === "/api/relatorios/grade/retrato",
  );
  const download = await baixarZipProtegido(
    await exportarDaGrade(page, "Relatório da grade"),
    SENHA,
  );
  expect(download.suggestedFilename()).toBe("frequenciapp-relatorio.zip");
  const parametros = new URL((await resposta).url()).searchParams;
  expect(parametros.get("de")).toBe(`${MES}-01`);
  // O PDF para no dia de hoje, mesmo com o mês em andamento.
  const ate = parametros.get("ate") ?? "";
  if (MES === HOJE.slice(0, 7)) expect(ate).toBe(HOJE);
  else expect(ate.slice(0, 7)).toBe(MES);

  const { retrato } = (await (await resposta).json()) as RetratoGrade;
  const texto = (await lerZipProtegido(download, SENHA)).get("relatorio.pdf")?.toString("latin1");
  expect(texto?.slice(0, 5)).toBe("%PDF-");
  for (const trecho of [
    "E2E Aluno Um",
    "2 de 3",
    "Presença parcial",
    retrato.hash,
    retrato.emTexto,
  ])
    expect(texto).toContain(trecho);
  const enviados = pedidos.join("\n");
  expect(enviados).toContain('"tipo":"relatorio"');
  expect(enviados).toContain(`"retrato":"${retrato.hash}"`);
  expect(enviados).not.toContain(SENHA);
  const persistido = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(persistido).not.toContain(SENHA);
});

test("baixa a folha mensal de todas as turmas em um ZIP, sem pedir ao Google", async ({ page }) => {
  const enderecos: string[] = [];
  page.on("request", (pedido) => enderecos.push(pedido.url()));
  await abrirGrade(page);
  const janela = await escolherSaidaDaGrade(page, "Folha mensal");
  await janela.getByRole("button", { name: "Todas as turmas", exact: true }).click();
  if (MES === HOJE.slice(0, 7))
    await janela.getByLabel("O mês ainda está aberto. Gerar a folha parcial.").check();
  const download = await baixarZipProtegido(await continuarExportacao(janela), SENHA);
  expect(download.suggestedFilename()).toBe("frequenciapp-folhas.zip");

  const folhas = await lerZipProtegido(download, SENHA);
  const nomes = [...folhas.keys()];
  expect(nomes.join("\n")).toMatch(/^E2E Ano A \u2014 \S+ \d{4}\.pdf$/m);
  expect(nomes.join("\n")).not.toContain("Aluno");
  for (const pdf of folhas.values()) expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  expect(enderecos.some((url) => url.includes("incluirInativos=true"))).toBe(true);
  expect(enderecos.filter((url) => /google/i.test(new URL(url).hostname))).toEqual([]);
});
