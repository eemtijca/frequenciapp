// Projeta a faixa planejada na grade de cada turma e conserva os outros turnos.
import type { Horario } from "@/domain/frequencia";
import { temposEmOrdem, type PlanoSemanal } from "./plano";

type HorarioPublicado = Omit<Horario, "id" | "vigenteDesde" | "vigenteAte" | "disciplinas"> & {
  disciplinas: Record<string, string>;
};

export interface ResumoPublicacao {
  turma: string;
  planejadas: number;
  retiradas: number;
  mantidas: number;
}

export interface PreviaPublicacao {
  confirmacao: string;
  turmas: ResumoPublicacao[];
}

export function projetarGrade(
  plano: PlanoSemanal,
  turmaId: string,
  atuais: Horario[],
): { horarios: HorarioPublicado[]; retiradas: number; mantidas: number; planejadas: number } {
  const tempos = temposEmOrdem(plano.tempos);
  const inicio = tempos[0]?.inicio ?? "";
  const fim = tempos.at(-1)?.fim ?? "";
  const cargas = new Map(plano.cargas.filter((c) => c.turmaId === turmaId).map((c) => [c.id, c]));
  const horarios: HorarioPublicado[] = [];
  let mantidas = 0;
  let retiradas = 0;
  let planejadas = 0;
  for (const aula of atuais) {
    const padrao =
      aula.inicio === "00:00" &&
      aula.fim === "23:59" &&
      !Object.keys(aula.disciplinas ?? {}).length;
    const cruzaFaixa = aula.inicio < fim && aula.fim > inicio;
    const diasSemana = aula.diasSemana.filter(
      (dia) => !aula.ativo || (!padrao && (!cruzaFaixa || !plano.dias.includes(dia))),
    );
    if (aula.ativo) {
      mantidas += diasSemana.length;
      retiradas += aula.diasSemana.length - diasSemana.length;
    }
    if (diasSemana.length) {
      const disciplinas = Object.fromEntries(
        Object.entries(aula.disciplinas ?? {}).filter(([dia]) => diasSemana.includes(Number(dia))),
      );
      horarios.push({
        turmaId,
        ordem: aula.ordem,
        inicio: aula.inicio,
        fim: aula.fim,
        ativo: aula.ativo,
        diasSemana,
        disciplinas,
      });
    }
  }

  for (const tempo of tempos) {
    const aulas = plano.aulas.filter((a) => a.tempoId === tempo.id && cargas.has(a.cargaId));
    if (!aulas.length) continue;
    let horario = horarios.find((h) => h.ativo && h.inicio === tempo.inicio && h.fim === tempo.fim);
    if (!horario) {
      horario = {
        turmaId,
        ordem: 0,
        inicio: tempo.inicio,
        fim: tempo.fim,
        ativo: true,
        diasSemana: [],
        disciplinas: {},
      };
      horarios.push(horario);
    }
    for (const aula of aulas) {
      const carga = cargas.get(aula.cargaId);
      if (!carga) continue;
      horario.diasSemana.push(aula.dia);
      horario.disciplinas[String(aula.dia)] = carga.disciplina;
      planejadas++;
    }
    horario.diasSemana.sort((a, b) => a - b);
  }

  // Os tempos vagos também contam para a numeração da aula na Chamada.
  const inicios = [
    ...new Set([
      ...tempos.map((t) => t.inicio),
      ...horarios.filter((h) => h.ativo).map((h) => h.inicio),
    ]),
  ].sort();
  const ocupadas = new Set<number>();
  let adicional = inicios.length;
  for (const horario of horarios) {
    const ordem = inicios.indexOf(horario.inicio) + 1;
    horario.ordem = horario.ativo && !ocupadas.has(ordem) ? ordem : ++adicional;
    ocupadas.add(horario.ordem);
  }
  horarios.sort((a, b) => a.ordem - b.ordem);
  return { horarios, retiradas, mantidas, planejadas };
}
