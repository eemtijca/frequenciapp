// Busca semanal por restrições. As aulas fixas ocupam os dois recursos antes da busca.
import { normalizar } from "@/domain/frequencia";
import { DIAS_DA_SEMANA } from "@/domain/horarios-semanais";
import { melhorarDistribuicao } from "./melhorar";
import {
  mesmaPosicao,
  posicoesDoPlano,
  problemaNoPlano,
  problemaCargaSemanal,
  temposEmOrdem,
  totalDeAulas,
  type AulaPlanejada,
  type Carga,
  type PlanoSemanal,
} from "./plano";

export type ResultadoGeracao =
  | { situacao: "gerada"; aulas: AulaPlanejada[] }
  | { situacao: "inviavel" | "limite"; motivo: string };

interface Agenda {
  nome: string;
  tipo: "professor" | "turma";
  faltam: number;
  ocupacao: Map<number, string>;
  bloqueios: Set<number>;
  opcoes: Map<number, Demanda[]>;
}

interface Demanda {
  carga: Carga;
  disciplina: string;
  turma: Agenda;
  professor: Agenda;
  faltam: number;
  fracaoNecessaria: number;
}

interface Escolha {
  demanda: Demanda;
  indice: number;
}

function agenda(nome: string, tipo: Agenda["tipo"]): Agenda {
  return { nome, tipo, faltam: 0, ocupacao: new Map(), bloqueios: new Set(), opcoes: new Map() };
}

function alocar({ demanda, indice }: Escolha) {
  demanda.faltam--;
  for (const recurso of [demanda.turma, demanda.professor]) {
    recurso.faltam--;
    recurso.ocupacao.set(indice, demanda.disciplina);
  }
}

function retirar({ demanda, indice }: Escolha) {
  demanda.faltam++;
  for (const recurso of [demanda.turma, demanda.professor]) {
    recurso.faltam++;
    recurso.ocupacao.delete(indice);
  }
}

function registrarOpcao(recurso: Agenda, indice: number, demanda: Demanda) {
  const opcoes = recurso.opcoes.get(indice);
  if (opcoes) opcoes.push(demanda);
  else recurso.opcoes.set(indice, [demanda]);
}

function faltaDeEspaco(nome: string, aulas: number, vagas: number): string {
  const precisa = aulas === 1 ? "falta 1 aula" : `faltam ${aulas} aulas`;
  const disponiveis = vagas === 1 ? "há 1 tempo compatível" : `há ${vagas} tempos compatíveis`;
  return `Para ${nome}, ${precisa} e ${disponiveis}. Confira as disponibilidades e as aulas fixas.`;
}

/** Uma contagem global de vagas pode esconder três turmas disputando apenas
 * dois professores. Para cada agenda obrigatória, procura um par distinto
 * nesse tempo, remanejando pares já escolhidos por caminhos aumentantes.
 * Professor e turma são chaves distintas, então cada lado tem seu próprio
 * pareamento. Os pares são só uma verificação e não reservam aulas. */
function semPar(obrigatorias: Agenda[], indice: number) {
  const pares = new Map<Agenda, Agenda>();
  function combinar(agenda: Agenda, vistos: Set<Agenda>): boolean {
    for (const demanda of agenda.opcoes.get(indice) ?? []) {
      const outro = agenda.tipo === "professor" ? demanda.turma : demanda.professor;
      if (vistos.has(outro)) continue;
      vistos.add(outro);
      const anterior = pares.get(outro);
      if (!anterior || combinar(anterior, vistos)) {
        pares.set(outro, agenda);
        return true;
      }
    }
    return false;
  }
  return obrigatorias.find((agenda) => agenda.opcoes.has(indice) && !combinar(agenda, new Set()));
}

/** Uma agenda sem folga precisa ocupar cada tempo disponível. Começar pelo mais
 * restrito evita explorar permutações equivalentes de uma mesma disciplina. */
function escolher(
  demandas: Demanda[],
  agendas: Agenda[],
  momentos: string[],
  ultimoIndice?: number,
): Escolha[] | string {
  for (const recurso of agendas) recurso.opcoes.clear();
  let menorFolga = Infinity;
  let escolhas: Escolha[] = [];
  for (const demanda of demandas) {
    if (!demanda.faltam) continue;
    const { professor, turma } = demanda;
    const livres: number[] = [];
    for (let indice = 0; indice < momentos.length; indice++) {
      if (
        professor.bloqueios.has(indice) ||
        professor.ocupacao.has(indice) ||
        turma.ocupacao.has(indice)
      )
        continue;
      livres.push(indice);
      registrarOpcao(professor, indice, demanda);
      registrarOpcao(turma, indice, demanda);
    }
    const folga = livres.length - demanda.faltam;
    if (folga < 0) {
      return faltaDeEspaco(
        `${demanda.carga.disciplina} com ${professor.nome} em ${turma.nome}`,
        demanda.faltam,
        livres.length,
      );
    }
    demanda.fracaoNecessaria = demanda.faltam / livres.length;
    if (folga < menorFolga) {
      menorFolga = folga;
      escolhas = (folga === 0 ? livres.slice(0, 1) : livres).map((indice) => ({ demanda, indice }));
    }
  }
  // Se todas as turmas sem folga precisarem do mesmo tempo, deve haver
  // professores distintos para atendê-las. O saldo também orienta o desempate.
  const saldo = new Map<number, number>();
  const obrigatorias: Agenda[] = [];
  for (const recurso of agendas) {
    if (recurso.faltam === 0) continue;
    if (recurso.opcoes.size < recurso.faltam) {
      return faltaDeEspaco(recurso.nome, recurso.faltam, recurso.opcoes.size);
    }
    const semFolga = recurso.opcoes.size === recurso.faltam;
    if (semFolga) obrigatorias.push(recurso);
    if (recurso.tipo === "turma" && !semFolga) continue;
    const sinal = recurso.tipo === "professor" ? 1 : -1;
    for (const indice of recurso.opcoes.keys()) saldo.set(indice, (saldo.get(indice) ?? 0) + sinal);
  }
  // No início, confere a semana inteira. Depois basta testar o tempo que
  // acabou de receber uma aula para podar cedo um ramo incompatível.
  const indices = ultimoIndice === undefined ? momentos.keys() : [ultimoIndice];
  for (const indice of indices) {
    const semOpcao = semPar(obrigatorias, indice);
    if (semOpcao) {
      return `Não há combinações suficientes de professores e turmas para ${momentos[indice]}. Confira os bloqueios e as aulas fixas de ${semOpcao.nome}.`;
    }
  }
  let prioridade = escolhas.length === 1 ? 0 : Infinity;
  for (const recurso of obrigatorias) {
    for (const [indice, opcoes] of recurso.opcoes) {
      const margem = saldo.get(indice) ?? 0;
      if (margem < 0) {
        return `Há mais turmas que professores disponíveis para ${momentos[indice]}. Revise os bloqueios desse horário.`;
      }
      const valor = opcoes.length === 1 ? 1 : opcoes.length + margem / 10;
      if (valor < prioridade) {
        prioridade = valor;
        escolhas = opcoes.map((demanda) => ({ demanda, indice }));
      }
    }
  }
  return escolhas;
}

/** Preferências só ordenam alternativas válidas. As turmas ganham disciplinas
 * distribuídas ao longo da semana e os professores, tempos consecutivos. */
function custo({ demanda, indice }: Escolha, temposPorDia: number): number {
  const { turma, professor, disciplina } = demanda;
  const inicio = indice - (indice % temposPorDia);
  let custo = 0;
  for (let i = inicio; i < inicio + temposPorDia; i++) {
    if (turma.ocupacao.has(i)) custo += turma.ocupacao.get(i) === disciplina ? 40 : 2;
    if (Math.abs(i - indice) === 1) {
      if (professor.ocupacao.has(i)) custo -= 6;
      if (turma.ocupacao.has(i)) custo -= 2;
    }
  }
  // Nas posições de uma mesma carga, preserva os horários mais disputados.
  return (
    custo + (professor.opcoes.get(indice)?.length ?? 0) + (turma.opcoes.get(indice)?.length ?? 0)
  );
}

export function gerarHorario(
  plano: PlanoSemanal,
  rotulos: Record<string, string>,
  semente = 1,
): ResultadoGeracao {
  const fixas = plano.aulas.filter((aula) => aula.fixa);
  const problema = problemaNoPlano({ ...plano, aulas: fixas }) ?? problemaCargaSemanal(plano);
  if (problema) return { situacao: "inviavel", motivo: problema };
  if (!plano.cargas.length)
    return { situacao: "inviavel", motivo: "Adicione as cargas semanais das turmas." };

  const posicoes = posicoesDoPlano({ ...plano, tempos: temposEmOrdem(plano.tempos) });
  const inicios = new Map(plano.tempos.map((t) => [t.id, t.inicio]));
  const momentos = posicoes.map(
    ({ dia, tempoId }) => `${DIAS_DA_SEMANA[dia - 1]?.rotulo} às ${inicios.get(tempoId)}`,
  );
  const professores = new Map<number, Agenda>();
  for (const professor of plano.professores) {
    const recurso = agenda(professor.nome, "professor");
    for (const posicao of professor.indisponiveis) {
      recurso.bloqueios.add(posicoes.findIndex((item) => mesmaPosicao(item, posicao)));
    }
    professores.set(professor.id, recurso);
  }
  const turmas = new Map<string, Agenda>();
  const demandas: Demanda[] = [];
  for (const carga of plano.cargas) {
    const turma = turmas.get(carga.turmaId) ?? agenda(rotulos[carga.turmaId] ?? "a turma", "turma");
    turmas.set(carga.turmaId, turma);
    const professor = professores.get(carga.professorId);
    if (!professor) return { situacao: "inviavel", motivo: "A carga precisa de um professor." };
    turma.faltam += carga.aulasSemanais;
    professor.faltam += carga.aulasSemanais;
    demandas.push({
      carga,
      turma,
      professor,
      disciplina: normalizar(carga.disciplina),
      faltam: carga.aulasSemanais,
      fracaoNecessaria: 0,
    });
  }
  const agendas = [...professores.values(), ...turmas.values()];
  for (const fixa of fixas) {
    const demanda = demandas.find((item) => item.carga.id === fixa.cargaId);
    if (demanda)
      alocar({ demanda, indice: posicoes.findIndex((item) => mesmaPosicao(item, fixa)) });
  }

  // Limite de trabalho, inclusive para instâncias inviáveis. A semente permite
  // desempates diferentes ao recalcular e ensaios inteiramente reproduzíveis.
  const total = totalDeAulas(plano.cargas);
  const passosPorBusca = Math.max(
    total + Math.min(total, 100),
    Math.min(20_000, Math.floor(8_000_000 / (demandas.length * posicoes.length))),
  );
  let passos = 0;
  let variacao = 1;
  let sorteio = semente >>> 0;
  const aulas = [...fixas];
  let motivo =
    "As restrições não permitem completar a grade. Revise as aulas fixas e a disponibilidade dos professores.";
  function buscar(ultimoIndice?: number): boolean {
    if (aulas.length === total) return true;
    if (--passos < 0) return false;
    const escolhas = escolher(demandas, agendas, momentos, ultimoIndice);
    if (typeof escolhas === "string") {
      if (aulas.length === fixas.length) motivo = escolhas;
      return false;
    }
    // Se houver várias disciplinas para um tempo obrigatório, a que precisa
    // de uma fração maior das vagas restantes tem menos liberdade de escolha.
    const ordenadas = escolhas
      .map((escolha) => {
        sorteio = (Math.imul(sorteio, 1664525) + 1013904223) >>> 0;
        return {
          escolha,
          custo:
            custo(escolha, plano.tempos.length) -
            1_000 * escolha.demanda.fracaoNecessaria +
            variacao * (sorteio / 2 ** 32),
        };
      })
      .sort((a, b) => a.custo - b.custo);
    for (const { escolha } of ordenadas) {
      const posicao = posicoes[escolha.indice];
      if (!posicao) continue;
      alocar(escolha);
      aulas.push({ ...posicao, cargaId: escolha.demanda.carga.id, fixa: false });
      if (buscar(escolha.indice)) return true;
      retirar(escolha);
      aulas.pop();
      if (passos < 0) break;
    }
    return false;
  }
  // Ao esgotar uma tentativa, a pilha já desfez todas as alocações não fixas.
  // Ampliar só o desempate muda a ordem da busca sem afrouxar os bloqueios.
  for (let tentativa = 0; tentativa < 8; tentativa++) {
    passos = passosPorBusca;
    variacao = 1 + tentativa * 2;
    if (buscar())
      return { situacao: "gerada", aulas: melhorarDistribuicao(plano, posicoes, aulas) };
    if (passos >= 0) return { situacao: "inviavel", motivo };
  }
  return {
    situacao: "limite",
    motivo:
      "A busca atingiu o limite sem concluir. Tente outra distribuição ou revise os bloqueios.",
  };
}
