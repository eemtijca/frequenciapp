// Regras puras da folha mensal: recorte, rótulos, nomes, situação do mês e dias
// letivos sem chamada, com dados sintéticos.
import { describe, expect, it } from "vitest";
import {
  avisosDaFolhaMensal,
  diasLetivosSemChamada,
  nomeArquivoFolhaMensal,
  recortarDiasComChamada,
  rotulosDaFolhaMensal,
  situacaoDoMes,
} from "@/domain/folha-mensal";
import type { Aluno, Frequencia } from "@/domain/frequencia";
import type { MarcaDaFolha, RelatorioGrade } from "@/domain/relatorio-grade";

function relatorio(marcas: MarcaDaFolha[][]): RelatorioGrade {
  const dias = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"];
  return {
    versao: 1,
    turmaOriginalId: "turma",
    turmaOriginal: "3º ano C",
    de: "2026-11-01",
    ate: "2026-11-04",
    dias,
    alunos: marcas.map((lista, indice) => ({
      alunoId: `aluno-${indice}`,
      nome: `Aluno ${indice}`,
      turmaAtual: "3º ano C",
      desistente: false,
      faltas: lista.filter((marca) => marca === "F").length,
      justificadas: 0,
      parciais: 0,
      diasComRegistro: lista.filter(Boolean).length,
      totalHistorico: 0,
      ocorrencias: [],
      marcas: lista,
    })),
    totais: { alunos: marcas.length, faltas: 0, justificadas: 0, parciais: 0 },
  };
}

describe("recortarDiasComChamada", () => {
  it("mantém só os dias com marca, com dias e marcas na mesma ordem", () => {
    const recorte = recortarDiasComChamada(
      relatorio([
        ["", "P", "", "F"],
        ["", "", "", "P"],
      ]),
    );
    expect(recorte.dias).toEqual(["2026-11-02", "2026-11-04"]);
    expect(recorte.alunos.map((aluno) => aluno.marcas)).toEqual([
      ["P", "F"],
      ["", "P"],
    ]);
    expect([recorte.de, recorte.ate]).toEqual(["2026-11-02", "2026-11-04"]);
    expect(recorte.alunos[0]?.faltas).toBe(1);
  });

  it("devolve lista vazia quando o mês não tem chamada", () => {
    expect(recortarDiasComChamada(relatorio([["", "", "", ""]])).dias).toEqual([]);
  });
});

describe("rótulos e nomes", () => {
  it("monta o título pelo mês escolhido, com o travessão do modelo", () => {
    expect(rotulosDaFolhaMensal("3º ano C", "2026-12")).toEqual({
      subtitulo: "Folha de Frequência Mensal",
      titulo: "3º ano C \u2014 Dezembro/2026",
      periodo: "Dezembro/2026",
    });
  });

  it("nomeia o arquivo só com turma e mês", () => {
    expect(nomeArquivoFolhaMensal("3º ano C", "2026-12")).toBe("3º ano C \u2014 Dezembro 2026.pdf");
    expect(nomeArquivoFolhaMensal('A/B: "C"', "2026-03")).toBe("A B C \u2014 Março 2026.pdf");
  });
});

describe("situacaoDoMes", () => {
  it.each([
    ["2026-11", "2026-12-01", "fechado"],
    ["2026-11", "2026-11-30", "aberto"],
    ["2027-01", "2026-12-26", "futuro"],
  ] as const)("mês %s visto em %s é %s", (mes, hoje, esperado) => {
    expect(situacaoDoMes(mes, hoje)).toBe(esperado);
  });

  it("fecha o mês quando o período letivo do ano terminou", () => {
    const periodos = [{ ano: 2026, inicio: "2026-02-02", fim: "2026-12-22" }];
    expect(situacaoDoMes("2026-12", "2026-12-22", periodos)).toBe("aberto");
    expect(situacaoDoMes("2026-12", "2026-12-23", periodos)).toBe("fechado");
  });
});

describe("diasLetivosSemChamada", () => {
  it("ignora fim de semana, feriado, futuro e datas fora do período letivo", () => {
    // Novembro de 2026: dia 2 é segunda e dia 7 é sábado.
    expect(
      diasLetivosSemChamada({
        mes: "2026-11",
        hoje: "2026-11-10",
        diasComChamada: ["2026-11-04", "2026-11-05"],
        feriados: ["2026-11-02"],
        periodos: [{ ano: 2026, inicio: "2026-11-03", fim: "2026-11-30" }],
      }),
    ).toEqual(["2026-11-03", "2026-11-06", "2026-11-09", "2026-11-10"]);
  });

  it("espera o sábado que tem chamada em outra turma", () => {
    expect(
      diasLetivosSemChamada({
        mes: "2026-11",
        hoje: "2026-11-07",
        diasComChamada: ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"],
        sabadosLetivos: ["2026-11-07"],
      }),
    ).toEqual(["2026-11-07"]);
  });
});

describe("avisosDaFolhaMensal", () => {
  const turmas = ["a", "b", "c", "d"].map((id) => ({ id, rotulo: `1º ano ${id.toUpperCase()}` }));
  const alunos: Aluno[] = turmas.map(({ id }) => ({
    id: `aluno-${id}`,
    nome: `Aluno ${id}`,
    turmaId: id,
    turmaOriginalId: id,
    ordem: 1,
    ativo: id !== "d",
  }));
  const chamada = (turmaId: string, dia: string): Frequencia => ({
    dia,
    turmaId,
    revisao: 1,
    atualizadoEm: `${dia}T12:00:00Z`,
    atualizadoPorNome: null,
    faltas: [],
    alunos: [`aluno-${turmaId}`],
  });
  const avisar = (frequencias: Frequencia[], quais = turmas) =>
    avisosDaFolhaMensal({
      mes: "2026-11",
      hoje: "2026-11-05",
      turmas: quais,
      alunos,
      frequencias,
      horarios: [],
      feriados: [{ dia: "2026-11-02", nome: "Finados" }],
    });

  it("lista só a turma com dia letivo sem chamada, sem contar feriado nem dia futuro", () => {
    const completa = ["2026-11-03", "2026-11-04", "2026-11-05"].map((dia) => chamada("a", dia));
    expect(avisar([...completa, chamada("b", "2026-11-04")], turmas.slice(0, 2))).toEqual([
      { turma: "1º ano B", semFolha: false, diasSemChamada: ["2026-11-03", "2026-11-05"] },
    ]);
  });

  it("avisa que a turma sem chamada fica sem folha e ignora a que não tem aluno ativo", () => {
    expect(avisar([chamada("a", "2026-10-30")], turmas.slice(2))).toEqual([
      {
        turma: "1º ano C",
        semFolha: true,
        diasSemChamada: ["2026-11-03", "2026-11-04", "2026-11-05"],
      },
    ]);
  });
});
