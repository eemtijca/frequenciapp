// Calendário escolar anual: período letivo e feriados, comuns a todas as turmas.

/** Dia sem chamada, cadastrado pela administração para um ano específico. */
export interface Feriado {
  dia: string;
  nome: string;
}

/** Faixa suportada para configurar o calendário anual da escola. */
export function ehAnoLetivoValido(ano: number): boolean {
  return Number.isInteger(ano) && ano >= 1900 && ano <= 2199;
}

/** Consulta um feriado sem extrapolar a data para outro ano. */
export function feriadoNaData(feriados: readonly Feriado[], dia: string): Feriado | null {
  return feriados.find((feriado) => feriado.dia === dia) ?? null;
}

/** Primeiro e último dia letivo de um ano, ambos incluídos. */
export interface PeriodoLetivo {
  ano: number;
  inicio: string;
  fim: string;
}

const dataCurta = (dia: string) => dia.split("-").reverse().join("/");

/**
 * Motivo para recusar um registro novo na data, ou null quando ela é aceita.
 * Ano com período: só dentro dele. Ano sem período: recusado se algum ano
 * anterior já tiver período, para o encerramento não reabrir em janeiro. Sem
 * período anterior, nada muda.
 */
export function bloqueioDoPeriodo(periodos: readonly PeriodoLetivo[], dia: string): string | null {
  const ano = Number(dia.slice(0, 4));
  const doAno = periodos.find((periodo) => periodo.ano === ano);
  if (doAno) {
    if (dia < doAno.inicio) {
      return `O período letivo de ${ano} começa em ${dataCurta(doAno.inicio)}.`;
    }
    if (dia > doAno.fim) return `O período letivo de ${ano} terminou em ${dataCurta(doAno.fim)}.`;
    return null;
  }
  return periodos.some((periodo) => periodo.ano < ano)
    ? `O período letivo de ${ano} ainda não foi cadastrado.`
    : null;
}
