// Leitura do dia no Painel: motivos sem chamada, situação das turmas e resumo por série.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import { QuadroDaSemana } from "@/components/painel/quadro-da-semana";
import {
  CONFIGURACOES_PADRAO,
  type Aluno,
  type Configuracoes,
  type FaltaAluno,
  type Frequencia,
  type Horario,
  type Turma,
} from "@/domain/frequencia";
import { lerDiaDoPainel, type EscolaDoPainel } from "@/domain/painel";
import { limiaresDoPainel } from "@/domain/relatorios";
import { tema } from "@/theme/tema";

const QUARTA = "2026-09-09";
const SABADO = "2026-09-12";
const DOMINGO = "2026-09-13";

const primeira = { id: "serie-1", nome: "1ª série", ordem: 1 };
const segunda = { id: "serie-2", nome: "2ª série", ordem: 2 };

function turma(id: string, nome: string, serie = primeira, horarios: Horario[] = []): Turma {
  return {
    id,
    serieId: serie.id,
    nome,
    rotulo: `${serie.nome} ${nome}`,
    serieNome: serie.nome,
    horarios,
  };
}

function alunos(turmaId: string, quantidade: number, original = turmaId): Aluno[] {
  return Array.from({ length: quantidade }, (_, indice) => ({
    id: `${turmaId}-${original}-${indice + 1}`,
    nome: `Aluno ${indice + 1}`,
    turmaId,
    turmaOriginalId: original,
    ordem: indice + 1,
    ativo: true,
    desistenteEm: null,
  }));
}

function chamada(turmaId: string, dia: string, faltas: FaltaAluno[] = []): Frequencia {
  return {
    dia,
    turmaId,
    revisao: 1,
    atualizadoEm: `${dia}T12:00:00Z`,
    atualizadoPorNome: null,
    faltas,
  };
}

function falta(alunoId: string, justificativa: string | null = null): FaltaAluno {
  return { alunoId, horarios: ["aula-1"], justificativa };
}

const a = turma("a", "A");
const b = turma("b", "B");
const c = turma("c", "A", segunda);

function escola(
  parcial: Partial<Omit<EscolaDoPainel, "configuracoes">> = {},
  configuracoes: Partial<Configuracoes> = {},
): EscolaDoPainel {
  return {
    series: [primeira, segunda],
    turmas: [a, b, c],
    alunos: [...alunos("a", 4), ...alunos("b", 5), ...alunos("c", 3)],
    ...parcial,
    configuracoes: { ...CONFIGURACOES_PADRAO, ...configuracoes },
  };
}

describe("situação das turmas em um dia de aula", () => {
  it("separa por série o que já foi salvo e o que falta", () => {
    const salva = chamada("a", QUARTA, [falta("a-a-1"), falta("a-a-2", "D")]);
    const leitura = lerDiaDoPainel(escola(), QUARTA, [salva, chamada("b", "2026-09-08")]);

    expect(leitura.semChamada).toBeNull();
    expect(leitura.cobertura.turmasPendentes.map(({ id }) => id)).toEqual(["b", "c"]);
    expect(leitura.contagem).toMatchObject({
      esperados: 12,
      registrados: 4,
      presentes: 2,
      faltas: 1,
      justificadas: 1,
    });
    expect(
      leitura.series.map(({ serie, turmas }) => [
        serie.nome,
        turmas.map((item) => [item.turma.nome, item.salva?.revisao ?? null]),
      ]),
    ).toEqual([
      [
        "1ª série",
        [
          ["A", 1],
          ["B", null],
        ],
      ],
      ["2ª série", [["A", null]]],
    ]);
    expect(leitura.series[0]?.contagem).toMatchObject({ registrados: 4, faltas: 1 });
    expect(leitura.series[1]?.contagem).toMatchObject({ registrados: 0, faltas: 0 });
  });

  it("não cobra chamada de turma sem alunos nem de quem já desistiu", () => {
    const desistentes = alunos("b", 1).map((aluno) => ({ ...aluno, desistenteEm: "2026-09-01" }));
    const lista = [...alunos("a", 2), ...desistentes];
    const leitura = lerDiaDoPainel(escola({ alunos: lista }), QUARTA, []);
    expect(leitura.cobertura.turmas.map(({ turma: { id } }) => id)).toEqual(["a"]);
    expect(leitura.series.map(({ serie }) => serie.id)).toEqual(["serie-1"]);
  });

  it("mostra a turma original só nas séries escolhidas em Origem na Chamada", () => {
    const lista = [...alunos("a", 2), ...alunos("a", 1, "b"), ...alunos("c", 2)];
    const salvas = [chamada("a", QUARTA, [falta("a-b-1")]), chamada("c", QUARTA)];
    const sem = lerDiaDoPainel(escola({ alunos: lista }), QUARTA, salvas);
    expect(sem.series.flatMap(({ origens }) => origens)).toEqual([]);

    const com = lerDiaDoPainel(
      escola({ alunos: lista }, { origemNaChamada: true, origemNaChamadaSerieIds: ["serie-1"] }),
      QUARTA,
      salvas,
    );
    expect(com.series.map(({ origens }) => origens.map(({ rotulo }) => rotulo))).toEqual([
      ["1ª série A", "1ª série B"],
      [],
    ]);

    // Basta uma turma da série escolhida, mesmo que ela já não tenha alunos.
    const porTurma = lerDiaDoPainel(
      escola({ alunos: lista }, { origemNaChamada: true, origemNaChamadaTurmaIds: ["b"] }),
      QUARTA,
      salvas,
    );
    expect(porTurma.series.map(({ origens }) => origens.length)).toEqual([2, 0]);
  });

  it("conta a falta de quem mudou para uma turma que ainda não salvou", () => {
    const lista = [...alunos("a", 2), ...alunos("b", 2), ...alunos("b", 1, "a")];
    const salva: Frequencia = {
      ...chamada("a", QUARTA, [falta("b-a-1")]),
      alunos: ["a-a-1", "a-a-2", "b-a-1"],
    };
    for (const periodosLetivos of [[], [{ ano: 2026, inicio: "2026-02-02", fim: "2026-06-30" }]]) {
      const leitura = lerDiaDoPainel(escola({ alunos: lista }, { periodosLetivos }), QUARTA, [
        salva,
      ]);
      expect(leitura.contagem).toMatchObject({ registrados: 3, faltas: 1 });
      expect(leitura.series[0]?.contagem).toMatchObject({ registrados: 3, faltas: 1 });
    }
    const aberto = lerDiaDoPainel(escola({ alunos: lista }), QUARTA, [salva]);
    expect(
      aberto.series[0]?.turmas.map(({ salva, contagem }) => [salva !== null, contagem.faltas]),
    ).toEqual([
      [true, 0],
      [false, 1],
    ]);
  });
});

describe("dias sem chamada", () => {
  it("diz o motivo e não lista turma nem pendência", () => {
    const casos: [string, Partial<Configuracoes>, string][] = [
      [QUARTA, { feriados: [{ dia: QUARTA, nome: "Padroeira" }] }, "Feriado: Padroeira"],
      [DOMINGO, {}, "Domingo sem aula"],
      [SABADO, {}, "Sábado sem aula"],
      [
        QUARTA,
        { periodosLetivos: [{ ano: 2026, inicio: "2026-02-02", fim: "2026-06-30" }] },
        "Fora do período letivo",
      ],
    ];
    for (const [dia, configuracoes, motivo] of casos) {
      const leitura = lerDiaDoPainel(escola({}, configuracoes), dia, []);
      expect(leitura.semChamada, motivo).toBe(motivo);
      expect(leitura.series, motivo).toEqual([]);
      expect(leitura.cobertura.turmasPendentes, motivo).toEqual([]);
    }
  });

  it("no sábado com horário de aula ou com chamada salva, volta a contar as turmas", () => {
    const aula: Horario = {
      id: "h1",
      turmaId: "a",
      ordem: 1,
      inicio: "07:00",
      fim: "07:50",
      diasSemana: [6],
      ativo: true,
    };
    const comAula = lerDiaDoPainel(
      escola({ turmas: [turma("a", "A", primeira, [aula]), b, c] }),
      SABADO,
      [],
    );
    expect(comAula.semChamada).toBeNull();

    const comChamada = lerDiaDoPainel(escola(), SABADO, [chamada("a", SABADO)]);
    expect(comChamada.semChamada).toBeNull();
    expect(comChamada.contagem.registrados).toBe(4);
  });

  it("fora do período letivo, conta só a turma que já tem chamada", () => {
    const leitura = lerDiaDoPainel(
      escola({}, { periodosLetivos: [{ ano: 2026, inicio: "2026-02-02", fim: "2026-06-30" }] }),
      QUARTA,
      [chamada("b", QUARTA, [falta("b-b-1")])],
    );
    expect(leitura.semChamada).toBeNull();
    expect(leitura.cobertura.turmasPendentes).toEqual([]);
    expect(leitura.series.flatMap(({ turmas }) => turmas.map(({ turma: { id } }) => id))).toEqual([
      "b",
    ]);
  });
});

it("na semana, a turma fora do período aparece sem chamada prevista, e não sem alunos", () => {
  const dados = escola(
    { alunos: [...alunos("a", 1), ...alunos("b", 1)] },
    { periodosLetivos: [{ ano: 2026, inicio: "2026-02-02", fim: "2026-06-30" }] },
  );
  const html = renderToStaticMarkup(
    createElement(
      ThemeProvider,
      { theme: tema },
      createElement(QuadroDaSemana, {
        dias: [
          lerDiaDoPainel(dados, "2026-06-30", []),
          lerDiaDoPainel(dados, "2026-07-01", [chamada("a", "2026-07-01")]),
        ],
        turmas: dados.turmas,
        diaCorrente: QUARTA,
        limiares: limiaresDoPainel(dados.configuracoes),
      }),
    ),
  );
  expect(html.match(/sem chamada prevista/g)).toHaveLength(1);
  expect(html).not.toContain("sem alunos");
});
