// Folha de frequência em A4 paisagem: orientação, marcas, desistente e
// paginação, sem depender do servidor.
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { recortarDiasComChamada } from "@/domain/folha-mensal";
import { gerarFolhaFrequenciaPdf } from "@/lib/folha-frequencia-pdf";
import type { AlunoRelatorioGrade, RelatorioGrade, RetratoGrade } from "@/domain/relatorio-grade";
import type { MarcaDaFolha } from "@/domain/relatorio-grade";

const retrato: RetratoGrade["retrato"] = {
  em: "2026-11-30T17:00:00.000Z",
  emTexto: "30/11/2026, 14:00:00",
  fuso: "America/Fortaleza",
  hash: "a".repeat(64),
};

function diasDoPeriodo(quantidade: number): string[] {
  return Array.from({ length: quantidade }, (_, indice) => {
    const dia = String(indice + 1).padStart(2, "0");
    return `2026-11-${dia}`;
  });
}

function aluno(
  indice: number,
  dias: string[],
  marcas: MarcaDaFolha[],
  extra: Partial<AlunoRelatorioGrade> = {},
): AlunoRelatorioGrade {
  return {
    alunoId: `aluno-${indice}`,
    nome: extra.nome ?? `Aluno ${indice}`,
    turmaAtual: "1º ano B",
    desistente: extra.desistente ?? false,
    faltas: marcas.filter((marca) => marca === "F").length,
    justificadas: marcas.filter((marca) => marca === "FJ").length,
    parciais: marcas.filter((marca) => marca === "S").length,
    diasComRegistro: marcas.filter((marca) => marca !== "").length,
    totalHistorico: 0,
    ocorrencias: [],
    marcas,
    ...extra,
  };
}

function relatorio(
  quantidadeAlunos: number,
  quantidadeDias: number,
  comParcial = true,
): RelatorioGrade {
  const dias = diasDoPeriodo(quantidadeDias);
  const alunos = Array.from({ length: quantidadeAlunos }, (_, indice) => {
    const marcas = dias.map((_, dia) => {
      if (indice === 0 && dia === 0) return "P" as const;
      if (indice === 0 && dia === 1) return "F" as const;
      if (indice === 0 && dia === 2) return "FJ" as const;
      if (indice === 0 && comParcial && dia === 3) return "S" as const;
      if (indice === 1) return "" as const;
      return "P" as const;
    });
    if (indice === 2) {
      return aluno(indice, dias, marcas, { nome: "Aluno Desistente", desistente: true });
    }
    if (indice === 0) return aluno(indice, dias, marcas, { nome: "Aluno Ação" });
    return aluno(indice, dias, marcas);
  });
  return {
    versao: 1,
    turmaOriginalId: "turma-b",
    turmaOriginal: "1º ano B",
    de: dias[0] ?? "",
    ate: dias[dias.length - 1] ?? "",
    dias,
    alunos,
    totais: {
      alunos: alunos.length,
      faltas: alunos.reduce((soma, item) => soma + item.faltas, 0),
      justificadas: alunos.reduce((soma, item) => soma + item.justificadas, 0),
      parciais: alunos.reduce((soma, item) => soma + item.parciais, 0),
    },
  };
}

function paginas(texto: string): { largura: number; altura: number }[] {
  return [
    ...texto.matchAll(/\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/g),
  ].map((caixa) => ({ largura: Number(caixa[3]), altura: Number(caixa[4]) }));
}

async function pdfDe(modelo: RelatorioGrade, brasao?: string | null): Promise<string> {
  const blob = await gerarFolhaFrequenciaPdf(modelo, retrato, brasao);
  expect(blob.type).toBe("application/pdf");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  return new TextDecoder("latin1").decode(bytes);
}

describe("gerarFolhaFrequenciaPdf", () => {
  it("cabe em uma página A4 paisagem no mês típico", async () => {
    const texto = await pdfDe(relatorio(43, 22));
    const caixas = paginas(texto);
    expect(caixas.length).toBeGreaterThan(0);
    for (const caixa of caixas) expect(caixa.largura).toBeGreaterThan(caixa.altura);
    expect(texto.match(/\/Type \/Page(?!s)/g)?.length).toBe(1);
    expect(texto).toContain("EEMTI");
    expect(texto).toContain("Folha de Frequ");
    expect(texto).toContain("1º ano B");
    expect(texto).toContain("Novembro/2026");
    expect(texto).toContain("Aluno Ação");
    expect(texto).toContain("Aluno Desistente \\(DESISTENTE\\)");
    expect(texto).toContain("Faltas");
    expect(texto).toContain("FJ");
    expect(texto).toContain("Presença parcial");
    expect(texto).toContain(retrato.hash);
    expect(texto).toContain(retrato.hash.slice(0, 12));
    expect(texto).toContain(retrato.emTexto);
  });

  it("omite a legenda de presença parcial quando o período não tem S", async () => {
    const texto = await pdfDe(relatorio(4, 6, false));
    expect(texto).toContain("Falta Justificada");
    expect(texto).not.toContain("Presença parcial");
    expect(texto.match(/\/Type \/Page(?!s)/g)?.length).toBe(1);
  });

  it("repete o cabeçalho quando o período não cabe em uma folha", async () => {
    const longa = await pdfDe(relatorio(8, 80));
    expect(longa.match(/\/Type \/Page(?!s)/g)?.length).toBeGreaterThan(1);
    expect(longa).toContain("Parte 1 de");
    expect(longa).toContain("Aluno Ação");
    for (const caixa of paginas(longa)) expect(caixa.largura).toBeGreaterThan(caixa.altura);

    const cheia = await pdfDe(relatorio(70, 5));
    expect(cheia.match(/\/Type \/Page(?!s)/g)?.length).toBeGreaterThan(1);
    expect(cheia).toContain("Aluno Desistente \\(DESISTENTE\\)");
  });

  it("embute o brasão quando o arquivo é informado", async () => {
    const semBrasao = await pdfDe(relatorio(2, 4));
    const png = await readFile("public/brasao-escola.png");
    const brasao = `data:image/png;base64,${png.toString("base64")}`;
    const comBrasao = await pdfDe(relatorio(2, 4), brasao);
    expect(comBrasao.length).toBeGreaterThan(semBrasao.length);
    expect(comBrasao).toContain("/Image");
  });

  it.each([29, 35, 43])("sai em uma página no modelo mensal com %i alunos", async (total) => {
    const modelo = recortarDiasComChamada(relatorio(total, 20));
    const blob = await gerarFolhaFrequenciaPdf(modelo, retrato, null, { mes: "2026-11" });
    const texto = new TextDecoder("latin1").decode(await blob.arrayBuffer());
    expect(texto.match(/\/Type \/Page(?!s)/g)?.length).toBe(1);
    // "latin1" do TextDecoder é windows-1252: o byte 0x97 volta como U+2014.
    expect(texto).toContain("1º ano B \u2014 Novembro/2026");
    expect(texto).toContain("Folha de Frequência Mensal");
    expect(texto).toContain("Gerado em 30/11/2026");
    expect(texto).toContain("20 dias letivos");
    expect(texto).not.toContain("Parcial até");
    expect(texto).not.toContain(retrato.emTexto);
    // O hash sai do rodapé e continua nos metadados.
    expect(texto.match(new RegExp(retrato.hash, "g"))?.length).toBe(1);
  });

  it("marca o mês aberto no rodapé", async () => {
    const blob = await gerarFolhaFrequenciaPdf(relatorio(4, 6), retrato, null, {
      mes: "2026-11",
      parcialAte: "2026-11-06",
    });
    const texto = new TextDecoder("latin1").decode(await blob.arrayBuffer());
    expect(texto).toContain("Parcial até 06/11");
  });

  it("gera a folha vazia sem alunos", async () => {
    const vazio = relatorio(0, 4);
    const texto = await pdfDe(vazio);
    expect(texto).toContain("Nenhum aluno no");
    expect(texto.match(/\/Type \/Page(?!s)/g)?.length).toBe(1);
  });
});
