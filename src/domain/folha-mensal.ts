// Regras puras da folha mensal: recorte aos dias com chamada, rótulos, nomes de
// arquivo, situação do mês e dias letivos sem registro.
import { bloqueioDoPeriodo, type Feriado, type PeriodoLetivo } from "@/domain/calendario-letivo";
import {
  diasDoMes,
  montarGrade,
  nomeDoMes,
  type Aluno,
  type Frequencia,
  type Horario,
  type Turma,
} from "@/domain/frequencia";
import { diasDaPlanilhaMensal } from "@/domain/planilha-mensal";
import type { RelatorioGrade } from "@/domain/relatorio-grade";

/**
 * Mantém só os dias em que alguém da folha tem marca, filtrando `dias` e
 * `marcas` na mesma ordem. Os totais não mudam: dia sem marca não conta.
 */
export function recortarDiasComChamada(relatorio: RelatorioGrade): RelatorioGrade {
  const indices = relatorio.dias
    .map((_, indice) => indice)
    .filter((indice) => relatorio.alunos.some((aluno) => (aluno.marcas[indice] ?? "") !== ""));
  const dias = indices.map((indice) => relatorio.dias[indice] ?? "");
  return {
    ...relatorio,
    de: dias[0] ?? "",
    ate: dias[dias.length - 1] ?? "",
    dias,
    alunos: relatorio.alunos.map((aluno) => ({
      ...aluno,
      marcas: indices.map((indice) => aluno.marcas[indice] ?? ""),
    })),
  };
}

/** Título da turma e período, sempre a partir do mês escolhido. */
export function rotulosDaFolhaMensal(
  turma: string,
  mes: string,
): { subtitulo: string; titulo: string; periodo: string } {
  const periodo = `${nomeDoMes(mes)}/${mes.slice(0, 4)}`;
  return {
    subtitulo: "Folha de Frequência Mensal",
    titulo: `${turma} \u2014 ${periodo}`,
    periodo,
  };
}

/** Nome legível do PDF, só com turma e mês, sem caractere proibido em arquivo. */
export function nomeArquivoFolhaMensal(turma: string, mes: string): string {
  const limpa = turma
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${limpa || "Turma"} \u2014 ${nomeDoMes(mes)} ${mes.slice(0, 4)}.pdf`;
}

export type SituacaoDoMes = "futuro" | "aberto" | "fechado";

/**
 * O mês fecha quando o último dia passa ou quando o período letivo do ano já
 * terminou.
 */
export function situacaoDoMes(
  mes: string,
  hoje: string,
  periodos: readonly PeriodoLetivo[] = [],
): SituacaoDoMes {
  if (mes > hoje.slice(0, 7)) return "futuro";
  const ultimo = diasDoMes(mes).at(-1) ?? "";
  if (ultimo < hoje) return "fechado";
  const periodo = periodos.find((item) => item.ano === Number(mes.slice(0, 4)));
  return periodo && periodo.fim < hoje ? "fechado" : "aberto";
}

/**
 * Dias letivos já passados (ou de hoje) sem nenhuma marca na turma. Sábado só
 * é esperado quando há chamada registrada nele em alguma turma.
 */
export function diasLetivosSemChamada({
  mes,
  hoje,
  diasComChamada,
  sabadosLetivos = [],
  feriados = [],
  periodos = [],
}: {
  mes: string;
  hoje: string;
  diasComChamada: readonly string[];
  sabadosLetivos?: string[];
  feriados?: string[];
  periodos?: readonly PeriodoLetivo[];
}): string[] {
  const comChamada = new Set(diasComChamada);
  return diasDaPlanilhaMensal(mes, sabadosLetivos, feriados).filter(
    (dia) => dia <= hoje && !comChamada.has(dia) && bloqueioDoPeriodo(periodos, dia) === null,
  );
}

/** O que falta na folha de uma turma, dito antes de gerar. */
export interface AvisoDaFolha {
  turma: string;
  /** Sem nenhuma chamada no mês, a turma fica sem folha. */
  semFolha: boolean;
  diasSemChamada: string[];
}

/** Turmas com dia letivo sem chamada. A que não tem chamada nem aluno ativo não interessa. */
export function avisosDaFolhaMensal({
  mes,
  hoje,
  turmas,
  alunos,
  frequencias,
  horarios,
  feriados = [],
  periodos = [],
}: {
  mes: string;
  hoje: string;
  turmas: readonly Pick<Turma, "id" | "rotulo">[];
  alunos: readonly Aluno[];
  frequencias: readonly Frequencia[];
  horarios: Horario[];
  feriados?: readonly Feriado[];
  periodos?: readonly PeriodoLetivo[];
}): AvisoDaFolha[] {
  const dias = diasDoMes(mes);
  const doMes = frequencias.filter(({ dia }) => dia.startsWith(mes));
  const registrados = [...new Set(doMes.map(({ dia }) => dia))];
  return turmas.flatMap((turma) => {
    const daTurma = alunos.filter((aluno) => aluno.turmaOriginalId === turma.id);
    const { linhas } = montarGrade(daTurma, doMes, dias, horarios);
    const diasComChamada = dias.filter((dia) => linhas.some(({ marcas }) => marcas[dia]));
    const semFolha = diasComChamada.length === 0;
    if (semFolha && !daTurma.some(({ ativo }) => ativo)) return [];
    const diasSemChamada = diasLetivosSemChamada({
      mes,
      hoje,
      diasComChamada,
      sabadosLetivos: registrados,
      feriados: feriados.map(({ dia }) => dia),
      periodos,
    });
    return semFolha || diasSemChamada.length > 0
      ? [{ turma: turma.rotulo, semFolha, diasSemChamada }]
      : [];
  });
}
