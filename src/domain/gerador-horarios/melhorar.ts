// Melhora propostas completas por trocas encadeadas entre dois horários da semana.
import { normalizar } from "@/domain/frequencia";
import { mesmaPosicao, type AulaPlanejada, type PlanoSemanal, type Posicao } from "./plano";

interface Agenda {
  aulas: (Reserva | undefined)[];
  // Somente professores têm bloqueios.
  bloqueios?: Set<number>;
}

interface Reserva {
  aula: AulaPlanejada;
  disciplina: string;
  turma: Agenda;
  professor: Agenda;
}

function medir(grupo: Set<Agenda>, dias: number[], tempos: number) {
  let repeticoes = 0;
  let janelasProfessor = 0;
  let janelasTurma = 0;
  let concentracao = 0;
  for (const agenda of grupo) {
    for (const inicio of dias) {
      const disciplinas = new Set<string>();
      let quantidade = 0;
      let anterior = -1;
      for (let i = inicio; i < inicio + tempos; i++) {
        const reserva = agenda.aulas[i];
        if (!reserva) continue;
        const vagas = anterior < 0 ? 0 : i - anterior - 1;
        anterior = i;
        if (agenda.bloqueios) janelasProfessor += vagas;
        else {
          janelasTurma += vagas;
          quantidade++;
          disciplinas.add(reserva.disciplina);
        }
      }
      repeticoes += quantidade - disciplinas.size;
      concentracao += quantidade ** 2;
    }
  }
  return { repeticoes, janelasProfessor, janelasTurma, concentracao };
}

function trocar(grupo: Set<Agenda>, a: number, b: number) {
  for (const { aulas } of grupo) [aulas[a], aulas[b]] = [aulas[b], aulas[a]];
}

/** Se A trocar com B, o professor que já atendia outra turma em B precisa
 * mudar também. Percorrer todo o grupo preserva o atendimento de cada turma,
 * inclusive numa semana sem vagas e com todos os professores ocupados. */
function tentarTroca(turma: Agenda, a: number, b: number, tempos: number, vistas: Set<Agenda>) {
  const grupo = new Set([turma]);
  // O iterador de Set também percorre os elementos adicionados durante a visita.
  for (const agenda of grupo) {
    vistas.add(agenda);
    const primeira = agenda.aulas[a];
    const segunda = agenda.aulas[b];
    if (primeira?.aula.fixa || segunda?.aula.fixa) return false;
    if (primeira) {
      if (agenda.bloqueios?.has(b)) return false;
      grupo.add(primeira.professor);
      grupo.add(primeira.turma);
    }
    if (segunda) {
      if (agenda.bloqueios?.has(a)) return false;
      grupo.add(segunda.professor);
      grupo.add(segunda.turma);
    }
  }
  const inicioA = a - (a % tempos);
  const inicioB = b - (b % tempos);
  const dias = inicioA === inicioB ? [inicioA] : [inicioA, inicioB];
  const antes = medir(grupo, dias, tempos);
  trocar(grupo, a, b);
  const depois = medir(grupo, dias, tempos);
  const indicadores = ["repeticoes", "janelasProfessor", "janelasTurma", "concentracao"] as const;
  if (
    indicadores.every((k) => depois[k] <= antes[k]) &&
    indicadores.some((k) => depois[k] < antes[k])
  )
    return true;
  trocar(grupo, a, b);
  return false;
}

export function melhorarDistribuicao(
  plano: PlanoSemanal,
  posicoes: Posicao[],
  aulas: AulaPlanejada[],
): AulaPlanejada[] {
  const indice = (posicao: Posicao) => posicoes.findIndex((p) => mesmaPosicao(p, posicao));
  const professores = new Map<number, Agenda>(
    plano.professores.map((p) => [
      p.id,
      { aulas: [], bloqueios: new Set(p.indisponiveis.map(indice)) },
    ]),
  );
  const turmas = new Map<string, Agenda>();
  const cargas = new Map(plano.cargas.map((c) => [c.id, c]));
  for (const aula of aulas) {
    const carga = cargas.get(aula.cargaId);
    const professor = carga && professores.get(carga.professorId);
    if (!carga || !professor) return aulas;
    const turma: Agenda = turmas.get(carga.turmaId) ?? { aulas: [] };
    turmas.set(carga.turmaId, turma);
    const reserva = { aula, disciplina: normalizar(carga.disciplina), turma, professor };
    const i = indice(aula);
    turma.aulas[i] = reserva;
    professor.aulas[i] = reserva;
  }
  // Trabalho limitado mesmo quando ainda há trocas pequenas disponíveis.
  for (let rodada = 0; rodada < 3; rodada++) {
    let mudou = false;
    for (let a = 0; a < posicoes.length; a++) {
      for (let b = a + 1; b < posicoes.length; b++) {
        const vistas = new Set<Agenda>();
        for (const turma of turmas.values()) {
          if (vistas.has(turma) || (!turma.aulas[a] && !turma.aulas[b])) continue;
          if (tentarTroca(turma, a, b, plano.tempos.length, vistas)) mudou = true;
        }
      }
    }
    if (!mudou) break;
  }
  const resultado: AulaPlanejada[] = [];
  for (const turma of turmas.values()) {
    turma.aulas.forEach((reserva, i) => {
      if (reserva) resultado.push({ ...reserva.aula, ...posicoes[i] });
    });
  }
  return resultado;
}
