// Conversão comum das aulas, com datas civis e compatibilidade com a grade inicial.
import type { Horario } from "@/domain/frequencia";
import { disciplinasDoHorario } from "@/domain/horarios-semanais";

export interface LinhaHorario {
  id: string;
  turmaId: string;
  ordem: number;
  inicio: string;
  fim: string;
  diasSemana: number[];
  disciplinas?: unknown;
  ativo: boolean;
  vigenteDesde?: Date;
  vigenteAte?: Date | null;
}

export function paraHorario(linha: LinhaHorario): Horario {
  const desde = linha.vigenteDesde?.toISOString().slice(0, 10);
  return {
    id: linha.id,
    turmaId: linha.turmaId,
    ordem: linha.ordem,
    inicio: linha.inicio,
    fim: linha.fim,
    diasSemana: linha.diasSemana,
    disciplinas: disciplinasDoHorario(linha.disciplinas),
    ativo: linha.ativo,
    ...(desde && desde !== "0001-01-01" ? { vigenteDesde: desde } : {}),
    ...(linha.vigenteAte ? { vigenteAte: linha.vigenteAte.toISOString().slice(0, 10) } : {}),
  };
}

/** O início pertence à nova versão e exclui a anterior, inclusive no sábado. */
export function vigenciaNaData(dia: Date) {
  return { vigenteDesde: { lte: dia }, OR: [{ vigenteAte: null }, { vigenteAte: { gt: dia } }] };
}
