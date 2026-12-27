// Confere as trocas encadeadas e as garantias de uma grade já completa.
import { expect, it } from "vitest";
import { melhorarDistribuicao } from "@/domain/gerador-horarios/melhorar";
import {
  planoInicial,
  posicoesDoPlano,
  problemaParaPublicar,
  type PlanoSemanal,
} from "@/domain/gerador-horarios/plano";

function semana(): PlanoSemanal {
  return {
    dias: [1, 2],
    tempos: planoInicial().tempos.slice(0, 2),
    professores: [1, 2].map((id) => ({
      id,
      nome: `Docente ${id}`,
      indisponiveis: [],
      limiteSemanal: 4,
    })),
    cargas: [
      { id: 1, professorId: 1, turmaId: "a", disciplina: "Arte", aulasSemanais: 2 },
      { id: 2, professorId: 2, turmaId: "b", disciplina: "Inglês", aulasSemanais: 2 },
      { id: 3, professorId: 2, turmaId: "a", disciplina: "Inglês", aulasSemanais: 2 },
      { id: 4, professorId: 1, turmaId: "b", disciplina: "Arte", aulasSemanais: 2 },
    ],
    aulas: [1, 2, 3, 4].flatMap((cargaId) =>
      [1, 2].map((tempoId) => ({ cargaId, tempoId, dia: cargaId <= 2 ? 1 : 2, fixa: false })),
    ),
  };
}

it("troca os horários de duas turmas juntas para separar disciplinas repetidas sem vagas", () => {
  const plano = semana();
  const melhor = melhorarDistribuicao(plano, posicoesDoPlano(plano), plano.aulas);
  expect(problemaParaPublicar({ ...plano, aulas: melhor })).toBeNull();
  for (const carga of plano.cargas) {
    expect(
      melhor
        .filter((a) => a.cargaId === carga.id)
        .map((a) => a.dia)
        .sort(),
    ).toEqual([1, 2]);
  }
  expect(plano).toEqual(semana());
});

it("preserva uma sequência inteira se uma ponta da troca estiver fixa", () => {
  const plano = semana();
  plano.aulas = plano.aulas.map((a) => ({ ...a, fixa: a.cargaId === 1 }));
  const melhor = melhorarDistribuicao(plano, posicoesDoPlano(plano), plano.aulas);
  expect(melhor).toHaveLength(plano.aulas.length);
  expect(melhor).toEqual(expect.arrayContaining(plano.aulas));
});

it("fecha a janela entre aulas do mesmo professor sem ignorar indisponibilidade", () => {
  const plano = semana();
  plano.dias = [1];
  plano.tempos = planoInicial().tempos.slice(0, 3);
  plano.cargas = plano.cargas
    .filter((c) => c.professorId === 1)
    .map((c) => ({ ...c, aulasSemanais: 1 }));
  plano.aulas = [
    { dia: 1, tempoId: 1, cargaId: 1, fixa: true },
    { dia: 1, tempoId: 3, cargaId: 4, fixa: false },
  ];
  const posicoes = posicoesDoPlano(plano);
  const melhor = melhorarDistribuicao(plano, posicoes, plano.aulas);
  expect(problemaParaPublicar({ ...plano, aulas: melhor })).toBeNull();
  expect(melhor.map((a) => a.tempoId).sort()).toEqual([1, 2]);
  plano.professores = plano.professores.map((p) => ({
    ...p,
    indisponiveis: [{ dia: 1, tempoId: 2 }],
  }));
  expect(melhorarDistribuicao(plano, posicoes, plano.aulas)).toEqual(plano.aulas);
});
