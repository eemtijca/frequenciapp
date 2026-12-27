// Folha mensal no navegador: falha em turma, ZIP sem senha e arquivo original.
import { readFile } from "node:fs/promises";
import {
  chromium,
  expect as esperar,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Uint8ArrayReader, ZipReader } from "@zip.js/zip.js";
import type { RetratoGrade } from "@/domain/relatorio-grade";
import { criarServidorFixture, type ServidorFixture } from "../../apoio/vite";

const DIAS = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"];

let servidor: ServidorFixture;
let navegador: Browser;

beforeAll(async () => {
  servidor = await criarServidorFixture("tests/componentes/interface/grade-folha-mensal.html");
  navegador = await chromium.launch();
});
afterAll(async () => {
  try {
    await navegador?.close();
  } finally {
    await servidor?.fechar();
  }
});

function retrato(turmaId: string, rotulo: string): RetratoGrade {
  const hash = turmaId === "turma-a" ? "a".repeat(64) : "b".repeat(64);
  return {
    versao: 1,
    retrato: {
      em: "2026-11-06T17:00:00.000Z",
      emTexto: "06/11/2026, 14:00:00",
      fuso: "America/Fortaleza",
      hash,
    },
    relatorio: {
      versao: 1,
      turmaOriginalId: turmaId,
      turmaOriginal: rotulo,
      de: DIAS[0] ?? "",
      ate: DIAS[DIAS.length - 1] ?? "",
      dias: DIAS,
      alunos: [
        {
          alunoId: `aluno-${turmaId.slice(-1)}`,
          nome: `Aluno ${turmaId.slice(-1).toUpperCase()}`,
          turmaAtual: rotulo,
          desistente: false,
          faltas: 0,
          justificadas: 0,
          parciais: 0,
          diasComRegistro: DIAS.length,
          totalHistorico: 0,
          ocorrencias: [],
          marcas: DIAS.map(() => "P" as const),
        },
      ],
      totais: { alunos: 1, faltas: 0, justificadas: 0, parciais: 0 },
    },
  };
}

async function abrirGrade(
  page: Page,
  falharB = false,
): Promise<{ grade: Locator; pedidos: string[] }> {
  const pedidos: string[] = [];
  await page.route("**/api/**", async (rota) => {
    const pedido = rota.request();
    const url = new URL(pedido.url());
    pedidos.push(url.toString());
    if (pedido.method() === "GET" && url.pathname === "/api/planilha/estado") {
      await rota.fulfill({ json: { estado: { ativa: false, podeEnviar: false } } });
      return;
    }
    if (pedido.method() === "GET" && url.pathname === "/api/relatorios/grade/retrato") {
      const turmaId = url.searchParams.get("turmaOriginalId");
      if (falharB && turmaId === "turma-b") {
        await rota.fulfill({ status: 500, json: { error: "Falha simulada na turma B." } });
        return;
      }
      const rotulo = turmaId === "turma-a" ? "1º ano A" : "1º ano B";
      await rota.fulfill({ json: retrato(turmaId ?? "", rotulo) });
      return;
    }
    if (pedido.method() === "POST" && url.pathname === "/api/exportacoes/registro") {
      await rota.fulfill({ json: { ok: true } });
      return;
    }
    await rota.abort();
  });
  await page.goto(servidor.url);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const grade = page.getByRole("region", { name: "Grade de frequência", exact: true });
  await esperar(
    grade.getByRole("rowheader", { name: "Aluno A atual 1º ano A", exact: true }),
  ).toBeVisible();
  return { grade, pedidos };
}

async function abrirFolha(page: Page, grade: Locator): Promise<Locator> {
  await grade
    .getByRole("button", { name: "Emitir folha de frequência em PDF da turma de origem" })
    .click();
  const dialogo = page.getByRole("dialog", { name: "Preparar download" });
  await esperar(dialogo).toBeVisible();
  await dialogo.getByLabel("O mês ainda está aberto. Gerar a folha parcial.").check();
  return dialogo;
}

async function abrirPagina() {
  return navegador.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
}

it("não baixa ZIP incompleto quando uma turma falha em todas as turmas", async () => {
  const page = await abrirPagina();
  let downloads = 0;
  page.on("download", () => downloads++);
  try {
    const { grade, pedidos } = await abrirGrade(page, true);
    const dialogo = await abrirFolha(page, grade);
    await dialogo.getByRole("radio", { name: "Todas as turmas" }).check();
    await dialogo.getByLabel("ZIP sem senha").check();
    await dialogo.getByRole("button", { name: "Baixar ZIP sem senha" }).click();
    await esperar(
      dialogo.getByText(/A folha de 1º ano B falhou e nenhum arquivo foi baixado\./),
    ).toBeVisible();
    await esperar(dialogo.getByText(/Falha simulada na turma B\./)).toBeVisible();
    expect(downloads).toBe(0);
    expect(pedidos.some((url) => url.includes("incluirInativos=true"))).toBe(true);
  } finally {
    await page.close();
  }
});

it("baixa todas as turmas em um ZIP sem senha", async () => {
  const page = await abrirPagina();
  try {
    const { grade } = await abrirGrade(page);
    const dialogo = await abrirFolha(page, grade);
    await dialogo.getByRole("radio", { name: "Todas as turmas" }).check();
    await dialogo.getByLabel("ZIP sem senha").check();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      dialogo.getByRole("button", { name: "Baixar ZIP sem senha" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("frequenciapp-folhas.zip");
    const bytes = await readFile((await download.path()) ?? "");
    const leitor = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
    try {
      const entradas = await leitor.getEntries();
      expect(entradas.map((entrada) => entrada.filename)).toEqual([
        "1º ano A \u2014 Novembro 2026.pdf",
        "1º ano B \u2014 Novembro 2026.pdf",
      ]);
      for (const entrada of entradas) {
        if (entrada.directory) throw new Error("Pasta inesperada no ZIP.");
        expect(entrada.encrypted).toBe(false);
        const pdf = Buffer.from(await entrada.arrayBuffer({}));
        expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      }
    } finally {
      await leitor.close();
    }
  } finally {
    await page.close();
  }
});

it("baixa uma turma só no formato original com o nome legível", async () => {
  const page = await abrirPagina();
  try {
    const { grade } = await abrirGrade(page);
    const dialogo = await abrirFolha(page, grade);
    await dialogo.getByLabel("Arquivo original sem senha").check();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      dialogo.getByRole("button", { name: "Baixar arquivo original" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("1º ano A \u2014 Novembro 2026.pdf");
    const bytes = await readFile((await download.path()) ?? "");
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  } finally {
    await page.close();
  }
});
