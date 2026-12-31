// Massa determinística da folha mensal: as turmas A e B têm chamada no mês, a C não tem nenhuma
// e a D só tem quem já saiu da escola.
import type { Aluno, Frequencia, Horario, Turma } from "@/domain/frequencia";

export const HOJE = "2026-11-06";
export const MES = "2026-11";

export const turmas: Turma[] = ["A", "B", "C", "D"].map((nome) => {
  const id = `turma-${nome.toLowerCase()}`;
  const aula: Horario = {
    id: `aula-${id}`,
    turmaId: id,
    ordem: 1,
    inicio: "07:00",
    fim: "07:50",
    diasSemana: [1, 2, 3, 4, 5],
    ativo: true,
  };
  return {
    id,
    serieId: "serie-1",
    nome,
    rotulo: `1º ano ${nome}`,
    serieNome: "1º ano",
    horarios: [aula],
  };
});

export const alunos: Aluno[] = turmas.map(({ id, nome }) => ({
  id: `aluno-${nome.toLowerCase()}`,
  nome: `Aluno ${nome}`,
  turmaId: id,
  turmaOriginalId: id,
  ordem: 1,
  ativo: nome !== "D",
}));

const DIAS = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"];

export const frequencias: Frequencia[] = turmas.slice(0, 2).flatMap((turma) =>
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
