// Projeção da grade por faixa, inclusive em horários com disciplinas diferentes a cada dia.
import { expect, it } from "vitest";
import { horariosDaChamada, type Horario } from "@/domain/frequencia";
import { planoInicial, type PlanoSemanal } from "@/domain/gerador-horarios/plano";
import { projetarGrade } from "@/domain/gerador-horarios/publicacao";
import { podePlanejarHorarios } from "@/domain/usuarios";

const horario: Horario = {
  id: "a",
  turmaId: "t",
  ordem: 1,
  inicio: "07:20",
  fim: "08:10",
  diasSemana: [1, 2],
  disciplinas: { "1": "Artes", "2": "História" },
  ativo: true,
};
const plano: PlanoSemanal = {
  ...planoInicial(),
  dias: [1, 3],
  professores: [{ id: 1, nome: "QA Docente", limiteSemanal: null, indisponiveis: [] }],
  cargas: [{ id: 1, turmaId: "t", professorId: 1, disciplina: "Física", aulasSemanais: 2 }],
  aulas: [
    { dia: 3, cargaId: 1, tempoId: 1, fixa: false },
    { dia: 1, cargaId: 1, tempoId: 3, fixa: true },
  ],
};

it("mantém os dias fora do plano, o outro turno e as aulas inativas", () => {
  const tarde = { ...horario, id: "b", ordem: 6, inicio: "13:00", fim: "13:50" };
  const inativa = { ...horario, id: "c", ordem: 7, ativo: false };
  const grade = projetarGrade(plano, "t", [horario, tarde, inativa]);
  expect(grade).toMatchObject({ mantidas: 3, retiradas: 1, planejadas: 2 });
  expect(grade.horarios).toMatchObject([
    { ordem: 1, diasSemana: [2, 3], disciplinas: { "2": "História", "3": "Física" } },
    { ordem: 3, diasSemana: [1], disciplinas: { "1": "Física" } },
    { ordem: 6, inicio: "13:00", diasSemana: [1, 2] },
    { ordem: 7, ativo: false, diasSemana: [1, 2] },
  ]);
  expect(grade.horarios[0]?.disciplinas).not.toHaveProperty("1");
  expect(horario.diasSemana).toEqual([1, 2]);
});

it("remove a aula provisória de dia inteiro sem misturar turnos ou disciplinas", () => {
  const grade = projetarGrade(plano, "t", [
    { ...horario, inicio: "00:00", fim: "23:59", disciplinas: {}, diasSemana: [1, 2, 3, 4, 5, 6] },
  ]);
  expect(grade).toMatchObject({ mantidas: 0, retiradas: 6, planejadas: 2 });
  expect(grade.horarios).toHaveLength(2);
});

it("consulta no sábado letivo somente a versão que vale naquele dia", () => {
  const anterior = { ...horario, vigenteAte: "2027-02-06" };
  const vigente = { ...horario, id: "b", vigenteDesde: "2027-02-06" };
  const aulas = [anterior, vigente];
  expect(horariosDaChamada(aulas, "2027-01-30", true)).toEqual([anterior]);
  expect(horariosDaChamada(aulas, "2027-02-06", true)).toEqual([vigente]);
  expect(horariosDaChamada(aulas, "2027-02-06")).toEqual([]);
});

it("reserva a liberação à coordenação e mantém o acesso administrativo", () => {
  expect(podePlanejarHorarios("ADMIN", false)).toBe(true);
  expect(podePlanejarHorarios("COORDENACAO", false)).toBe(false);
  expect(podePlanejarHorarios("COORDENACAO", true)).toBe(true);
  expect(podePlanejarHorarios("SECRETARIA", true)).toBe(false);
  expect(podePlanejarHorarios("DIRETOR_TURMA", true)).toBe(false);
});
