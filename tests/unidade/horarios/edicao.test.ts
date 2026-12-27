// Alterações do planejamento que reaproveitam a grade e os bloqueios sempre que possível.
import { expect, it } from "vitest";
import { ajustarPlano } from "@/domain/gerador-horarios/edicao";
import { planoInicial, type PlanoSemanal } from "@/domain/gerador-horarios/plano";

const docente = {
  id: 1,
  nome: "QA Docente",
  indisponiveis: [{ dia: 5, tempoId: 1 }],
  limiteSemanal: null,
};
const carga = { id: 1, turmaId: "t", professorId: 1, disciplina: "Ciências", aulasSemanais: 2 };
const plano: PlanoSemanal = {
  ...planoInicial(),
  professores: [docente],
  cargas: [carga],
  aulas: [
    { dia: 1, tempoId: 1, cargaId: 1, fixa: false },
    { dia: 2, tempoId: 1, cargaId: 1, fixa: true },
  ],
};

it("preserva vínculos ao mudar a hora e elimina as posições que saem da semana", () => {
  const ajustado = ajustarPlano(plano, { tempos: [{ id: 1, inicio: "07:00", fim: "08:00" }] });
  expect(ajustado.plano?.professores).toEqual(plano.professores);
  expect(ajustado.plano?.aulas).toHaveLength(2);
  const reduzido = ajustarPlano(plano, { dias: [2, 4] });
  expect(reduzido.plano?.professores[0]?.indisponiveis).toEqual([]);
  expect(reduzido.plano?.aulas).toEqual([plano.aulas[1]]);
  expect(plano.professores[0]?.indisponiveis).toHaveLength(1);
});

it("prioriza as aulas fixas na redução da carga e retira só as posições bloqueadas", () => {
  expect(ajustarPlano(plano, { cargas: [{ ...carga, aulasSemanais: 1 }] }).plano?.aulas).toEqual([
    plano.aulas[1],
  ]);
  expect(
    ajustarPlano(plano, { professores: [{ ...docente, indisponiveis: [{ dia: 2, tempoId: 1 }] }] })
      .plano?.aulas,
  ).toEqual([plano.aulas[0]]);
  expect(ajustarPlano(plano, { cargas: [{ ...carga, turmaId: "outra" }] }).plano?.aulas).toEqual(
    [],
  );
  expect(ajustarPlano(plano, { professores: [] }).plano).toMatchObject({ cargas: [], aulas: [] });
});

it("devolve o motivo quando a alteração é inválida", () => {
  expect(ajustarPlano(plano, { professores: [docente, { ...docente, id: 2 }] }).erro).toContain(
    "esse nome",
  );
  expect(ajustarPlano(plano, { dias: [] }).erro).toContain("dias letivos");
});
