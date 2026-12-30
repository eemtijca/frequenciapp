// Rascunho compartilhado do horário semanal e regras comuns à edição e à publicação.
import { ehHoraValida, normalizar, type Turma } from "@/domain/frequencia";
import { DIAS_DA_SEMANA } from "@/domain/horarios-semanais";
import { campoCsv } from "@/domain/planilha";

export interface TempoDeAula {
  id: number;
  inicio: string;
  fim: string;
}

export interface Posicao {
  dia: number;
  tempoId: number;
}

export interface Professor {
  id: number;
  nome: string;
  email?: string;
  limiteSemanal: number | null;
  indisponiveis: Posicao[];
}

export function normalizarEmailProfessor(email: string): string {
  return email.trim().toLowerCase();
}

/** O vínculo conserva pontos e aliases com +. Cada endereço identifica um único professor. */
export function emailProfessorValido(email: string): boolean {
  if (email.length > 254) return false;
  const [local, dominio, extra] = email.split("@");
  if (!local || local.length > 64 || !dominio || extra !== undefined) return false;
  return (
    local.split(".").every((parte) => /^[a-z0-9_'+-]+$/.test(parte)) &&
    /\.[a-z]{2,63}$/.test(dominio) &&
    dominio.split(".").every((parte) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(parte))
  );
}

export interface Carga {
  id: number;
  turmaId: string;
  professorId: number;
  disciplina: string;
  aulasSemanais: number;
}

export interface AulaPlanejada extends Posicao {
  cargaId: number;
  fixa: boolean;
}

export interface PlanoSemanal {
  dias: number[];
  tempos: TempoDeAula[];
  professores: Professor[];
  cargas: Carga[];
  aulas: AulaPlanejada[];
}

export interface RascunhoSemanal {
  revisao: number;
  plano: PlanoSemanal;
  ultimaPublicacao: { revisao: number; inicio: string } | null;
}

export const MAX_TEMPOS = 20;
export const MAX_AULAS = 1500;

export function planoInicial(): PlanoSemanal {
  return {
    dias: [1, 2, 3, 4, 5],
    tempos: [
      { id: 1, inicio: "07:20", fim: "08:10" },
      { id: 2, inicio: "08:10", fim: "09:00" },
      { id: 3, inicio: "09:20", fim: "10:10" },
      { id: 4, inicio: "10:10", fim: "11:00" },
      { id: 5, inicio: "11:00", fim: "11:50" },
    ],
    professores: [],
    cargas: [],
    aulas: [],
  };
}

export function mesmaPosicao(a: Posicao, b: Posicao): boolean {
  return a.tempoId === b.tempoId && a.dia === b.dia;
}

export function posicoesDoPlano(plano: PlanoSemanal): Posicao[] {
  return plano.dias.flatMap((dia) => plano.tempos.map((tempo) => ({ dia, tempoId: tempo.id })));
}

export function temposEmOrdem<T extends TempoDeAula>(tempos: T[]): T[] {
  return [...tempos].sort((a, b) => a.inicio.localeCompare(b.inicio));
}

export function problemaNosTempos(tempos: TempoDeAula[]): string | null {
  if (!tempos.length || tempos.length > MAX_TEMPOS) {
    return `Defina de 1 a ${MAX_TEMPOS} tempos de aula por dia.`;
  }
  let fimAnterior = "";
  for (const tempo of temposEmOrdem(tempos)) {
    if (!ehHoraValida(tempo.inicio) || !ehHoraValida(tempo.fim) || tempo.fim <= tempo.inicio) {
      return "Cada aula deve terminar depois de começar. Confira os horários.";
    }
    if (tempo.inicio < fimAnterior) return `A aula das ${tempo.inicio} coincide com a anterior.`;
    fimAnterior = tempo.fim;
  }
  return null;
}

export function totalDeAulas(cargas: Carga[]): number {
  return cargas.reduce((total, carga) => total + carga.aulasSemanais, 0);
}

function repetidos(valores: (string | number)[]): boolean {
  return new Set(valores).size !== valores.length;
}

function chave(posicao: Posicao): string {
  return `${posicao.dia}/${posicao.tempoId}`;
}

/** Valida referências e choques inclusive em rascunhos incompletos vindos da API. */
export function problemaNoPlano(plano: PlanoSemanal): string | null {
  const { dias, tempos, professores, cargas, aulas } = plano;
  if (
    !dias.length ||
    dias.some((dia) => !Number.isInteger(dia) || dia < 1 || dia > 6) ||
    repetidos(dias)
  ) {
    return "Escolha os dias letivos de segunda a sábado, sem repetir.";
  }
  const problema = problemaNosTempos(tempos);
  if (problema) return problema;
  if ([tempos, professores, cargas].some((lista) => repetidos(lista.map((item) => item.id)))) {
    return "Há identificadores repetidos no planejamento.";
  }
  if (repetidos(professores.map((professor) => normalizar(professor.nome)))) {
    return "Já existe um professor com esse nome. Diferencie os homônimos.";
  }
  const posicoes = new Set(posicoesDoPlano(plano).map(chave));
  const bloqueios = new Map<number, Set<string>>();
  const emails = new Set<string>();
  for (const professor of professores) {
    if (professor.email !== undefined) {
      const email = normalizarEmailProfessor(professor.email);
      if (!emailProfessorValido(email)) return `Confira o e-mail de ${professor.nome}.`;
      if (emails.has(email)) return "Já existe um professor com esse e-mail.";
      emails.add(email);
    }
    const chaves = professor.indisponiveis.map(chave);
    if (repetidos(chaves) || chaves.some((item) => !posicoes.has(item))) {
      return `Confira os horários bloqueados de ${professor.nome}.`;
    }
    bloqueios.set(professor.id, new Set(chaves));
  }
  if (cargas.some((carga) => !bloqueios.has(carga.professorId))) {
    return "Escolha um professor cadastrado para cada disciplina.";
  }
  if (repetidos(cargas.map((c) => `${c.turmaId}/${c.professorId}/${normalizar(c.disciplina)}`))) {
    return "Essa turma já tem a disciplina com esse professor. Edite a carga semanal.";
  }
  if (totalDeAulas(cargas) > MAX_AULAS) return `O planejamento comporta até ${MAX_AULAS} aulas.`;
  const porId = new Map(cargas.map((carga) => [carga.id, carga]));
  const porProfessor = new Set<string>();
  const porTurma = new Set<string>();
  const contagem = new Map<number, number>();
  for (const aula of aulas) {
    const carga = porId.get(aula.cargaId);
    if (!carga || !posicoes.has(chave(aula))) return "Há uma aula fora do planejamento.";
    if (bloqueios.get(carga.professorId)?.has(chave(aula))) {
      return "O professor está indisponível nesse horário.";
    }
    const aulaProfessor = `${carga.professorId}/${chave(aula)}`;
    const aulaTurma = `${carga.turmaId}/${chave(aula)}`;
    if (porProfessor.has(aulaProfessor)) return "O professor já tem outra aula nesse horário.";
    if (porTurma.has(aulaTurma)) return "A turma já tem outra aula nesse horário.";
    porProfessor.add(aulaProfessor);
    porTurma.add(aulaTurma);
    const quantidade = (contagem.get(carga.id) ?? 0) + 1;
    if (quantidade > carga.aulasSemanais)
      return `A carga semanal de ${carga.disciplina} já foi preenchida.`;
    contagem.set(carga.id, quantidade);
  }
  return null;
}

/** Uma turma excluída do cadastro pode ser retirada do rascunho antes de gerar de novo. */
export function problemaNasTurmas(plano: PlanoSemanal, turmas: Pick<Turma, "id">[]): string | null {
  const ids = new Set(turmas.map((turma) => turma.id));
  return plano.cargas.some((carga) => !ids.has(carga.turmaId))
    ? "Uma turma saiu do cadastro. Corrija as cargas antes de salvar."
    : null;
}

export function problemaParaPublicar(plano: PlanoSemanal): string | null {
  const problema = problemaNoPlano(plano);
  if (problema) return problema;
  if (!plano.cargas.length || totalDeAulas(plano.cargas) !== plano.aulas.length) {
    return "Distribua todas as aulas da semana antes de publicar.";
  }
  return problemaCargaSemanal(plano);
}

export function problemaCargaSemanal(plano: PlanoSemanal): string | null {
  for (const professor of plano.professores) {
    const carga = totalDeAulas(plano.cargas.filter((item) => item.professorId === professor.id));
    if (professor.limiteSemanal !== null && carga > professor.limiteSemanal) {
      return `${professor.nome} tem ${carga} aulas para um limite semanal de ${professor.limiteSemanal}.`;
    }
  }
  return null;
}

export type AjusteDaGrade = { plano: PlanoSemanal; erro?: never } | { erro: string; plano?: never };

/** Mover para uma posição ocupada troca as duas aulas da mesma turma em uma única operação. */
export function moverAula(
  plano: PlanoSemanal,
  origem: AulaPlanejada,
  destino: Posicao,
): AjusteDaGrade {
  const atual = plano.aulas.find(
    (aula) => aula.cargaId === origem.cargaId && mesmaPosicao(aula, origem),
  );
  if (!atual) return { erro: "A aula mudou. Confira a grade atual." };
  const turmaId = plano.cargas.find((c) => c.id === origem.cargaId)?.turmaId;
  const daTurma = new Set(plano.cargas.filter((c) => c.turmaId === turmaId).map((c) => c.id));
  const outra = plano.aulas.find(
    (aula) => mesmaPosicao(aula, destino) && daTurma.has(aula.cargaId),
  );
  if (atual.fixa || outra?.fixa) return { erro: "Desafixe a aula antes de movê-la." };
  const aulas = plano.aulas.map((aula) => {
    if (aula === atual) return { ...aula, dia: destino.dia, tempoId: destino.tempoId };
    if (aula === outra) return { ...aula, dia: origem.dia, tempoId: origem.tempoId };
    return aula;
  });
  const alterado = { ...plano, aulas };
  const erro = problemaNoPlano(alterado);
  return erro ? { erro } : { plano: alterado };
}

export function gradeParaCsv(plano: PlanoSemanal, turmas: Pick<Turma, "id" | "rotulo">[]): string {
  const linhas = [["Turma", "Dia", "Início", "Fim", "Disciplina", "Professor"]];
  const professores = new Map(plano.professores.map((p) => [p.id, p.nome]));
  const cargas = new Map(plano.cargas.map((carga) => [carga.id, carga]));
  const tempos = new Map(plano.tempos.map((tempo) => [tempo.id, tempo]));
  for (const turma of turmas) {
    const aulas = plano.aulas.filter((aula) => cargas.get(aula.cargaId)?.turmaId === turma.id);
    aulas.sort(
      (a, b) =>
        a.dia - b.dia ||
        (tempos.get(a.tempoId)?.inicio ?? "").localeCompare(tempos.get(b.tempoId)?.inicio ?? ""),
    );
    for (const aula of aulas) {
      const carga = cargas.get(aula.cargaId);
      const tempo = tempos.get(aula.tempoId);
      if (!carga || !tempo) continue;
      linhas.push([
        turma.rotulo,
        DIAS_DA_SEMANA[aula.dia - 1]?.rotulo ?? "",
        tempo.inicio,
        tempo.fim,
        carga.disciplina,
        professores.get(carga.professorId) ?? "",
      ]);
    }
  }
  return "\uFEFF" + linhas.map((linha) => linha.map(campoCsv).join(";")).join("\r\n");
}
