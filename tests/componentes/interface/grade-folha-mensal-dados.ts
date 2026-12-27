// Massa determinística com duas turmas para os caminhos de download da folha mensal.
import type { Aluno, Frequencia, Horario, Turma } from "@/domain/frequencia";

export const HOJE = "2026-11-06";
export const MES = "2026-11";

function gradeDaTurma(turmaId: string): Horario[] {
  return [
    {
      id: `aula-${turmaId}`,
      turmaId,
      ordem: 1,
      inicio: "07:00",
      fim: "07:50",
      diasSemana: [1, 2, 3, 4, 5],
      ativo: true,
    },
  ];
}

export const turmas: Turma[] = [
  {
    id: "turma-a",
    serieId: "serie-1",
    nome: "A",
    rotulo: "1º ano A",
    serieNome: "1º ano",
    horarios: gradeDaTurma("turma-a"),
  },
  {
    id: "turma-b",
    serieId: "serie-1",
    nome: "B",
    rotulo: "1º ano B",
    serieNome: "1º ano",
    horarios: gradeDaTurma("turma-b"),
  },
];

export const alunos: Aluno[] = [
  {
    id: "aluno-a",
    nome: "Aluno A",
    turmaId: "turma-a",
    turmaOriginalId: "turma-a",
    ordem: 1,
    ativo: true,
  },
  {
    id: "aluno-b",
    nome: "Aluno B",
    turmaId: "turma-b",
    turmaOriginalId: "turma-b",
    ordem: 1,
    ativo: true,
  },
];

const DIAS = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"];

export const frequencias: Frequencia[] = turmas.flatMap((turma) =>
  DIAS.map((dia) => ({
    dia,
    turmaId: turma.id,
    revisao: 1,
    atualizadoEm: `${dia}T12:00:00Z`,
    atualizadoPorNome: "Equipe sintética",
    alunos: [`aluno-${turma.id.slice(-1)}`],
    aulas: [`aula-${turma.id}`],
    faltas: [],
  })),
);

export const resumo = {
  primeiroDia: "2026-01-01",
  diasLetivos: 100,
  porAluno: [],
};

export const justificativas: { codigo: string; rotulo: string }[] = [];
