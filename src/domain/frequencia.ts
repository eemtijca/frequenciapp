// Domínio da frequência. Regras puras, sem dependência de framework
// ou de banco: tudo aqui é testável de forma isolada.
import type { Feriado, PeriodoLetivo } from "@/domain/calendario-letivo";
import { clonarBarraInferiorPadrao, type ConfiguracaoBarraInferior } from "@/domain/barra-inferior";
import { compararNaChamada } from "@/domain/ordenacao-alunos";
import { comMaiuscula } from "@/domain/texto";
import type { PapelDaEquipe } from "@/domain/usuarios";

/** Marca de frequência de um aluno em um dia. */
export type Marca = "P" | "S" | "F" | "FJ";

/** Justificativa de falta ou de saída, com código estável e rótulo. */
export interface Justificativa {
  codigo: string;
  rotulo: string;
}

/** Justificativa com a situação, como o catálogo é lido da Gestão. */
export interface JustificativaConfigurada extends Justificativa {
  ativo: boolean;
}

/** Pessoa do catálogo de quem libera a saída, com código estável e rótulo. */
export interface Liberador {
  codigo: string;
  rotulo: string;
}

/** Liberador com a situação, como o catálogo é lido da Gestão. */
export interface LiberadorConfigurado extends Liberador {
  ativo: boolean;
}

/**
 * Catálogo inicial de justificativas. É o mesmo que a migração e a semente
 * gravam; o catálogo em uso vem do banco e pode ser editado na Gestão.
 */
export const JUSTIFICATIVAS_PADRAO: readonly Justificativa[] = [
  { codigo: "D", rotulo: "Doente" },
  { codigo: "Dat", rotulo: "Doente com atestado" },
  { codigo: "LM", rotulo: "Licença Maternidade" },
  { codigo: "G", rotulo: "Grávida" },
  { codigo: "T", rotulo: "Transporte" },
  { codigo: "Vi", rotulo: "Viagem" },
  { codigo: "CM", rotulo: "Consulta Médica" },
  { codigo: "De", rotulo: "Dentista" },
  { codigo: "Lt", rotulo: "Luto" },
  { codigo: "O", rotulo: "Outros" },
  { codigo: "C", rotulo: "Consulta" },
  { codigo: "S", rotulo: "Suspensão" },
];

/** Código que aceita observação escrita. */
export const JUSTIFICATIVA_OUTROS = "O";

/** Ordena um catálogo pelo rótulo, em português e sem diferenciar caixa. */
export function ordenarPorRotulo<T extends { codigo: string; rotulo: string }>(
  catalogo: readonly T[],
): T[] {
  return catalogo
    .slice()
    .sort(
      (a, b) =>
        a.rotulo.localeCompare(b.rotulo, "pt-BR", { sensitivity: "base" }) ||
        a.codigo.localeCompare(b.codigo, "pt-BR"),
    );
}

/** Momento da saída antecipada, com código estável e rótulo. */
export interface MomentoSaida {
  codigo: string;
  rotulo: string;
}

/** Momentos da saída, iguais aos do aplicativo de referência. */
export const MOMENTOS_SAIDA: readonly MomentoSaida[] = [
  ...Array.from({ length: 9 }, (_, indice) => ({
    codigo: `aula_${indice + 1}`,
    rotulo: `${indice + 1}ª aula`,
  })),
  { codigo: "intervalo_1", rotulo: "1º intervalo" },
  { codigo: "intervalo_2", rotulo: "2º intervalo" },
  { codigo: "almoco", rotulo: "Almoço" },
];

/** Limite do texto livre da justificativa de saída, em poucas palavras. */
export const LIMITE_TEXTO_SAIDA = 100;

/** Rótulo de uma justificativa no catálogo, ou texto vazio quando não existe. */
export function rotuloJustificativa(
  codigo: string | null | undefined,
  catalogo: readonly Justificativa[] = JUSTIFICATIVAS_PADRAO,
): string {
  return catalogo.find((item) => item.codigo === codigo)?.rotulo ?? "";
}

/** Motivo visível da saída e o complemento, quando o tipo e o texto coexistem. */
export function partesJustificativaSaida(
  saida: { justificativa: string | null; texto: string | null; observacao: string | null },
  catalogo: readonly Justificativa[] = JUSTIFICATIVAS_PADRAO,
): { motivo: string; complemento: string | null } {
  if (saida.justificativa) {
    const rotulo = rotuloJustificativa(saida.justificativa, catalogo);
    return {
      motivo: rotulo !== "" ? rotulo : saida.justificativa,
      complemento: saida.texto ?? saida.observacao,
    };
  }
  return { motivo: saida.texto ?? "", complemento: null };
}

/** Separa o motivo gravado como "tipo · texto" nas partes que a interface mostra em caixas. */
export function partesDoMotivo(motivo: string): string[] {
  return motivo
    .split(" · ")
    .map((parte) => parte.trim())
    .filter(Boolean);
}

/** Verdadeiro quando o código existe no catálogo de quem libera. */
export function ehLiberadorValido(codigo: string, catalogo: readonly Liberador[]): boolean {
  return catalogo.some((item) => item.codigo === codigo);
}

export interface CamposJustificativaSaida {
  justificativa: string | null;
  texto: string | null;
  observacao: string | null;
}

/**
 * Resolve a justificativa da saída: ou um código do catálogo, com texto
 * opcional na aula e observação de Outros fora dela, ou um texto livre
 * em qualquer momento.
 */
export function camposJustificativaSaida(
  momento: string,
  entrada: {
    justificativa?: string | null;
    texto?: string | null;
    observacao?: string | null;
  },
): { ok: true; campos: CamposJustificativaSaida } | { ok: false; mensagem: string } {
  const justificativa = entrada.justificativa?.trim() || null;
  const texto = entrada.texto?.trim() || null;
  const observacao = entrada.observacao?.trim() || null;
  const duranteAula = ehMomentoDeAula(momento);

  if (justificativa && justificativa.length > 10) {
    return { ok: false, mensagem: "Justificativa inválida." };
  }
  if (texto && texto.length > LIMITE_TEXTO_SAIDA) {
    return {
      ok: false,
      mensagem: `O texto da justificativa deve ter no máximo ${LIMITE_TEXTO_SAIDA} caracteres.`,
    };
  }
  if (observacao && observacao.length > 200) {
    return { ok: false, mensagem: "A observação deve ter no máximo 200 caracteres." };
  }
  if (!justificativa && !texto) {
    return {
      ok: false,
      mensagem: "Escolha um tipo ou escreva a justificativa em poucas palavras.",
    };
  }
  if (!justificativa && observacao) {
    return { ok: false, mensagem: "A observação acompanha um tipo de justificativa." };
  }
  if (justificativa && texto && !duranteAula) {
    return {
      ok: false,
      mensagem: "O texto da justificativa vale apenas para saída durante a aula.",
    };
  }
  if (justificativa && observacao && duranteAula) {
    return {
      ok: false,
      mensagem: "A observação vale para intervalos e almoço; na aula, use o texto.",
    };
  }

  return {
    ok: true,
    campos: {
      justificativa,
      texto: justificativa ? (duranteAula ? texto : null) : texto,
      observacao:
        justificativa && !duranteAula && justificativa === JUSTIFICATIVA_OUTROS ? observacao : null,
    },
  };
}

/** Valida um código no catálogo informado. */
export function ehJustificativaValida(
  codigo: string,
  catalogo: readonly Justificativa[] = JUSTIFICATIVAS_PADRAO,
): boolean {
  return catalogo.some((item) => item.codigo === codigo);
}

/** Rótulo de um momento de saída, com o código como reserva. */
export function rotuloMomento(codigo: string): string {
  return MOMENTOS_SAIDA.find((item) => item.codigo === codigo)?.rotulo ?? codigo;
}

/** Valida um código de momento de saída. */
export function ehMomentoValido(codigo: string): boolean {
  return MOMENTOS_SAIDA.some((item) => item.codigo === codigo);
}

/** Verdadeiro quando a saída aconteceu durante uma aula. */
export function ehMomentoDeAula(codigo: string): boolean {
  return codigo.startsWith("aula_");
}

/** Série escolar (por exemplo, "1º ano"). */
export interface Serie {
  id: string;
  nome: string;
  ordem: number;
}

/** Aula da turma: ordem, janela de horário e dias da semana em que acontece. */
export interface Horario {
  id: string;
  turmaId: string;
  ordem: number;
  inicio: string;
  fim: string;
  diasSemana: number[];
  disciplinas?: Record<string, string>;
  ativo: boolean;
  /** Intervalo de vigência, com início inclusivo e fim exclusivo. */
  vigenteDesde?: string;
  vigenteAte?: string;
}

/** Turma de uma série, com rótulo composto e aulas configuradas. */
export interface Turma {
  id: string;
  serieId: string;
  nome: string;
  rotulo: string;
  serieNome: string;
  horarios: Horario[];
}

/** Aluno de uma turma. Dados mínimos para a finalidade de frequência. */
export interface Aluno {
  id: string;
  nome: string;
  turmaId: string;
  turmaOriginalId: string;
  ordem: number;
  ativo: boolean;
  desistenteEm?: string | null;
}

/** A desistência vale desde o dia registrado, sem mudar chamadas anteriores. */
export function alunoDesistenteNoDia(aluno: Aluno, dia: string): boolean {
  return (
    aluno.desistenteEm !== null && aluno.desistenteEm !== undefined && aluno.desistenteEm <= dia
  );
}

/** Falta de um aluno nas aulas indicadas, com justificativa opcional. */
export interface FaltaAluno {
  alunoId: string;
  horarios: string[];
  justificativa?: string | null;
  observacao?: string | null;
}

/** Saída antecipada registrada pela coordenação, separada da chamada. */
export interface SaidaAntecipada {
  turmaHistoricaId?: string | null;
  turmaHistoricaNome?: string | null;
  aulasReferencia?: {
    versao: 1;
    aulas: { id: string; ordem: number; inicio: string; fim: string }[];
  } | null;
  origemReferencia?: "MATRICULA_VIGENTE" | "CHAMADA_HISTORICA" | "DESCONHECIDA";
  id: string;
  alunoId: string;
  dia: string;
  momento: string;
  horario: string | null;
  /** Código do catálogo. Nulo quando a justificativa foi escrita em poucas palavras. */
  justificativa: string | null;
  observacao: string | null;
  /**
   * Texto livre. Sem código do catálogo, é a própria justificativa.
   * Com código, é o complemento opcional da saída durante a aula.
   */
  texto: string | null;
  /** Conta da equipe em registros antigos. */
  liberadoPorId: string | null;
  /** Código fixo de quem liberou. Nulo em registros antigos. */
  liberadoPorCodigo: string | null;
  liberadoPorNome: string | null;
  criadoEm: string;
}

/** Recursos configuráveis pela administração na Gestão. */
export interface Configuracoes {
  frequenciaPorAula: boolean;
  saidaAntecipada: boolean;
  /** Mostra a área de provas específicas na navegação. O padrão é ocultar. */
  provasNaNavegacao: boolean;
  /** Libera à coordenação o rascunho do gerador. Só a administração publica. */
  geradorParaCoordenacao: boolean;
  origemNaChamada: boolean;
  origemNaChamadaSerieIds: string[];
  origemNaChamadaTurmaIds: string[];
  feriados: Feriado[];
  periodosLetivos: PeriodoLetivo[];
  /** Limite percentual do fim da faixa verde do card de Infrequência. */
  infrequenciaAtencaoPercentual: number;
  /** Limite percentual do fim da faixa âmbar e início da vermelha. */
  infrequenciaCriticaPercentual: number;
  /** Botões da barra inferior móvel escolhidos para cada classe da equipe. */
  barraInferior: ConfiguracaoBarraInferior;
  /** Versão da última gravação, usada no salvamento otimista. */
  atualizadoEm?: string;
}

/** Padrões de fábrica dos recursos. */
export const CONFIGURACOES_PADRAO: Configuracoes = {
  frequenciaPorAula: false,
  saidaAntecipada: true,
  provasNaNavegacao: false,
  geradorParaCoordenacao: false,
  origemNaChamada: false,
  origemNaChamadaSerieIds: [],
  origemNaChamadaTurmaIds: [],
  feriados: [],
  periodosLetivos: [],
  infrequenciaAtencaoPercentual: 10,
  infrequenciaCriticaPercentual: 20,
  barraInferior: clonarBarraInferiorPadrao(),
};

/** Acumulado de um aluno dentro do período consultado. */
export interface AcumuladoAluno {
  alunoId: string;
  faltas: number;
  faltasJustificadas: number;
  diasComRegistro: number;
}

/** Resumo acumulado da escola no período consultado. */
export interface ResumoAcumulado {
  primeiroDia: string | null;
  diasLetivos: number;
  porAluno: AcumuladoAluno[];
}

/** Pessoa da equipe que pode liberar uma saída. */
export interface Responsavel {
  id: string;
  nome: string;
  papel: PapelDaEquipe;
}

/** Confirmação manual do lançamento de um aluno na Seduc, separada da frequência. */
export interface ConfirmacaoSeducAluno {
  alunoId: string;
  registradoSeduc: boolean;
  registradoSeducEm: string | null;
  registradoSeducPorNome: string | null;
  revisaoSeduc: number;
}

/** Frequência salva de um dia e turma, compartilhada pela coordenação. */
export interface Frequencia {
  dia: string;
  turmaId: string;
  revisao: number;
  atualizadoEm: string;
  atualizadoPorNome: string | null;
  faltas: FaltaAluno[];
  /**
   * Quem estava na lista da chamada, presente ou ausente. Fixa o histórico
   * quando o aluno muda de turma depois. Ausente só em dado de teste antigo.
   */
  alunos?: string[];
  /**
   * Aulas previstas no dia, gravadas no primeiro salvamento. O retrato é
   * congelado: mudar a grade depois não reclassifica o histórico. Ausente em
   * dado antigo, quando a derivação volta a usar a grade atual.
   */
  aulas?: string[];
  confirmacoesSeduc?: ConfirmacaoSeducAluno[];
}

/** Resultado do salvamento: conflito devolve a versão vigente. */
export type ResultadoSalvamento =
  { situacao: "salvo"; frequencia: Frequencia } | { situacao: "conflito"; frequencia: Frequencia };

/** Rótulo de exibição de uma turma: série + nome, por exemplo "1º ano A". */
export function rotuloDeTurma(serieNome: string, turmaNome: string): string {
  return `${serieNome.trim()} ${turmaNome.trim()}`.trim();
}

/** Nome curto da turma, como "1º A". Sem número na série, vale o rótulo inteiro. */
export function nomeCurtoDaTurma(turma: Pick<Turma, "serieNome" | "nome" | "rotulo">): string {
  const ordinal = /^\d+[ºª°]/.exec(turma.serieNome)?.[0];
  return ordinal ? `${ordinal} ${turma.nome}` : turma.rotulo;
}

/** A seleção de série inclui todas as suas turmas; turmas avulsas se somam. */
export function exibirOrigemNaChamada(
  configuracoes: Configuracoes,
  turma: { id: string; serieId: string } | undefined,
): boolean {
  return Boolean(
    turma &&
    configuracoes.origemNaChamada &&
    (configuracoes.origemNaChamadaSerieIds.includes(turma.serieId) ||
      configuracoes.origemNaChamadaTurmaIds.includes(turma.id)),
  );
}

/** Nome sem o asterisco com que cadastros antigos marcam quem veio de outra turma. */
export function nomeNaChamada(nome: string): string {
  return nome.replace(/\s*\*+\s*$/, "").trimEnd();
}

/** Rótulo curto de uma aula: ordem + janela, por exemplo "Aula 1 · 07:00 às 07:50". */
export function rotuloAula(horario: Horario): string {
  return `${horario.ordem}ª aula · ${horario.inicio} às ${horario.fim}`;
}

/** Dia local no fuso do professor, formato YYYY-MM-DD. */
export function diaLocal(agora: Date, fuso: string): string {
  const formato = new Intl.DateTimeFormat("en-CA", {
    timeZone: fuso,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formato.format(agora);
}

/** Valida formato de dia (YYYY-MM-DD real do calendário). */
export function ehDiaValido(dia: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return false;
  const prova = new Date(`${dia}T12:00:00Z`);
  return !Number.isNaN(prova.getTime()) && prova.toISOString().slice(0, 10) === dia;
}

/** Valida formato de mês (YYYY-MM real do calendário). */
export function ehMesValido(mes: string): boolean {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) return false;
  const [anoTexto = "0", numeroTexto = "0"] = mes.split("-");
  const ano = Number(anoTexto);
  const numero = Number(numeroTexto);
  return ano >= 2000 && numero >= 1 && numero <= 12;
}

/** Valida horário no formato HH:MM (00:00 a 23:59). */
export function ehHoraValida(hora: string): boolean {
  return /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(hora);
}

/** Dia da semana ISO de um dia civil: 1 é segunda e 7 é domingo. */
export function diaDaSemanaIso(dia: string): number {
  const data = new Date(`${dia}T12:00:00Z`);
  const domingoZero = data.getUTCDay();
  return domingoZero === 0 ? 7 : domingoZero;
}

/** Grades anteriores à primeira publicação não têm limite inicial. */
export function horarioVigente(horario: Horario, dia: string): boolean {
  return (
    (!horario.vigenteDesde || horario.vigenteDesde <= dia) &&
    (!horario.vigenteAte || dia < horario.vigenteAte)
  );
}

/** Aulas ativas de uma turma que acontecem no dia da semana informado. */
export function horariosDoDia(horarios: Horario[], dia: string): Horario[] {
  const diaSemana = diaDaSemanaIso(dia);
  return horarios
    .filter(
      (horario) =>
        horario.ativo && horarioVigente(horario, dia) && horario.diasSemana.includes(diaSemana),
    )
    .slice()
    .sort((a, b) => a.ordem - b.ordem);
}

/** Sábado ocasional liberado usa as aulas ativas sem alterar a grade semanal. */
export function horariosDaChamada(
  horarios: Horario[],
  dia: string,
  sabadoLetivo = false,
): Horario[] {
  const previstos = horariosDoDia(horarios, dia);
  if (previstos.length > 0 || !sabadoLetivo || diaDaSemanaIso(dia) !== 6) return previstos;
  return horarios
    .filter((horario) => horario.ativo && horarioVigente(horario, dia))
    .slice()
    .sort((a, b) => a.ordem - b.ordem);
}

/** Dias de um mês, para as colunas da grade. */
export function diasDoMes(mes: string): string[] {
  const [anoTexto = "0", numeroTexto = "0"] = mes.split("-");
  const ano = Number(anoTexto);
  const numero = Number(numeroTexto);
  const total = new Date(Date.UTC(ano, numero, 0)).getUTCDate();
  const dias: string[] = [];
  for (let dia = 1; dia <= total; dia += 1) {
    dias.push(`${mes}-${String(dia).padStart(2, "0")}`);
  }
  return dias;
}

/** Limite de dias de um período de consulta. */
export const LIMITE_DIAS_PERIODO = 366;

/** Dias civis de um intervalo inclusivo, com limite de segurança. */
export function diasEntre(de: string, ate: string): string[] {
  const dias: string[] = [];
  let atual = de;
  while (atual <= ate && dias.length < LIMITE_DIAS_PERIODO) {
    dias.push(atual);
    atual = diaSeguinte(atual, 1);
  }
  return dias;
}

/** Segunda a sábado da semana de um dia; no domingo, a que acabou de terminar. */
export function semanaDeChamada(dia: string): string[] {
  const segunda = diaSeguinte(dia, 1 - diaDaSemanaIso(dia));
  return [0, 1, 2, 3, 4, 5].map((deslocamento) => diaSeguinte(segunda, deslocamento));
}

/** Segunda a sexta da semana de um dia. */
export function semanaDeAula(dia: string): string[] {
  return semanaDeChamada(dia).slice(0, 5);
}

/** Modos de período da grade e dos relatórios. */
export type ModoPeriodo = "dia" | "semana" | "periodo" | "mes";

/** Dias de um período conforme o modo escolhido na interface. */
export function diasDoPeriodo(modo: ModoPeriodo, de: string, ate?: string): string[] {
  if (modo === "dia") return [de];
  if (modo === "semana") return semanaDeAula(de);
  if (modo === "mes") return diasDoMes(de.slice(0, 7));
  const fim = ate && ate >= de ? ate : de;
  return diasEntre(de, fim);
}

const NOMES_DOS_DIAS = [
  "domingo",
  "segunda-feira",
  "terça-feira",
  "quarta-feira",
  "quinta-feira",
  "sexta-feira",
  "sábado",
];

const NOMES_DOS_MESES = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

/** Nome do mês por extenso e capitalizado, a partir do mês civil. */
export function nomeDoMes(mes: string): string {
  const numero = Number(mes.split("-")[1] ?? "0");
  const nome = NOMES_DOS_MESES[numero - 1] ?? "";
  return comMaiuscula(nome);
}

/** Mês por extenso com ano, para rótulos amigáveis. */
export function rotuloMes(mes: string): string {
  const nome = nomeDoMes(mes);
  const ano = mes.split("-")[0] ?? "";
  return nome === "" ? "" : `${nome} de ${ano}`;
}

/**
 * Células da grade do mês em semanas que começam no domingo, com vazios
 * antes do dia 1 e depois do último dia, sem linhas vazias no fim.
 */
export function celulasDoMes(mes: string): (string | null)[] {
  const dias = diasDoMes(mes);
  const celulas: (string | null)[] = [];
  const primeiro = dias[0];
  if (primeiro) {
    const deslocamento = diaDaSemanaIso(primeiro) % 7;
    for (let i = 0; i < deslocamento; i += 1) celulas.push(null);
  }
  celulas.push(...dias);
  const total = Math.ceil(celulas.length / 7) * 7;
  while (celulas.length < total) celulas.push(null);
  return celulas;
}

/**
 * Células da grade do mês em semanas completas de segunda a domingo, com os
 * dias do mês anterior e do mês seguinte nas pontas. Sem células vazias.
 */
export function celulasDoMesSegundaDomingo(mes: string): string[] {
  if (!ehMesValido(mes)) return [];
  const dias = diasDoMes(mes);
  const primeiro = dias[0];
  const ultimo = dias[dias.length - 1];
  if (!primeiro || !ultimo) return [];
  const inicio = diaSeguinte(primeiro, -(diaDaSemanaIso(primeiro) - 1));
  const fim = diaSeguinte(ultimo, 7 - diaDaSemanaIso(ultimo));
  const celulas: string[] = [];
  let atual = inicio;
  while (atual <= fim) {
    celulas.push(atual);
    atual = diaSeguinte(atual, 1);
  }
  return celulas;
}

/**
 * Células da grade do mês sem o domingo, em semanas de segunda a sábado, com
 * vazios antes do primeiro dia e depois do último, sem linhas vazias no fim.
 */
export function celulasDoMesSemDomingo(mes: string): (string | null)[] {
  const dias = diasDoMes(mes).filter((dia) => !ehDomingo(dia));
  const celulas: (string | null)[] = [];
  const primeiro = dias[0];
  if (primeiro) {
    for (let i = 0; i < diaDaSemanaIso(primeiro) - 1; i += 1) celulas.push(null);
  }
  celulas.push(...dias);
  const total = Math.ceil(celulas.length / 6) * 6;
  while (celulas.length < total) celulas.push(null);
  return celulas;
}

/** Dia da semana por extenso, a partir do dia civil. */
export function rotuloDiaSemana(dia: string): string {
  const data = new Date(`${dia}T12:00:00Z`);
  return NOMES_DOS_DIAS[data.getUTCDay()] ?? "";
}

/** Dia da semana em três letras, como "Seg" e "Sáb". */
export function siglaDoDia(dia: string): string {
  return comMaiuscula(rotuloDiaSemana(dia).slice(0, 3));
}

/** Data de um campo, como "Hoje, 11 nov". O ano só aparece quando não é o corrente. */
export function rotuloDiaCurto(dia: string, diaCorrente: string): string {
  const quando = dia === diaCorrente ? "Hoje" : siglaDoDia(dia);
  const [ano = "", mes = "", numero = ""] = dia.split("-");
  const data = `${Number(numero)} ${(NOMES_DOS_MESES[Number(mes) - 1] ?? "").slice(0, 3)}`;
  return `${quando}, ${data}${ano === diaCorrente.slice(0, 4) ? "" : ` ${ano}`}`;
}

/** Dia por extenso dentro de uma frase, como "quarta, 11 de novembro". */
export function rotuloDiaPorExtenso(dia: string): string {
  const [, mes = "", numero = ""] = dia.split("-");
  const semana = rotuloDiaSemana(dia).replace("-feira", "");
  return `${semana}, ${Number(numero)} de ${NOMES_DOS_MESES[Number(mes) - 1] ?? ""}`;
}

/** Data por extenso, como "11 de novembro de 2026". */
export function rotuloDataPorExtenso(dia: string): string {
  const [ano = "", mes = "", numero = ""] = dia.split("-");
  return `${Number(numero)} de ${NOMES_DOS_MESES[Number(mes) - 1] ?? ""} de ${ano}`;
}

/** Data curta DD/MM, para rótulos densos. */
export function rotuloDataCurta(dia: string): string {
  const [, mes = "", numero = ""] = dia.split("-");
  return `${numero}/${mes}`;
}

/**
 * Data completa DD/MM/AAAA de um dia civil. Não passa por Date: "2026-09-01"
 * lido como instante é meia-noite UTC e sairia 31/08 em fuso negativo.
 */
export function rotuloData(dia: string): string {
  const [ano = "", mes = "", numero = ""] = dia.split("-");
  return `${numero}/${mes}/${ano}`;
}

/** Dia civil deslocado em dias, sem depender do fuso do processo. */
export function diaSeguinte(dia: string, deslocamento: number): string {
  const [anoTexto = "0", mesTexto = "0", numeroTexto = "0"] = dia.split("-");
  const data = new Date(
    Date.UTC(Number(anoTexto), Number(mesTexto) - 1, Number(numeroTexto) + deslocamento),
  );
  return data.toISOString().slice(0, 10);
}

/** Domingo não tem aula nem chamada. */
export function ehDomingo(dia: string): boolean {
  return diaDaSemanaIso(dia) === 7;
}

/** Último dia que admite chamada até a data informada: o sábado anterior, se cair num domingo. */
export function ultimoDiaDeChamada(dia: string): string {
  return ehDomingo(dia) ? diaSeguinte(dia, -1) : dia;
}

/** Dia anterior (-1) ou seguinte (1) que admite chamada, pulando o domingo. */
export function diaDeChamadaVizinho(dia: string, passo: 1 | -1): string {
  const vizinho = diaSeguinte(dia, passo);
  return ehDomingo(vizinho) ? diaSeguinte(vizinho, passo) : vizinho;
}

/** Mês civil deslocado em meses, formato YYYY-MM. */
export function mesSeguinte(mes: string, deslocamento: number): string {
  const [anoTexto = "0", numeroTexto = "0"] = mes.split("-");
  const data = new Date(Date.UTC(Number(anoTexto), Number(numeroTexto) - 1 + deslocamento, 1));
  return data.toISOString().slice(0, 7);
}

/** Data de um instante ISO no fuso da escola, formato DD/MM/AAAA. */
export function dataNoFuso(instanteIso: string, fuso: string): string {
  const data = new Date(instanteIso);
  if (Number.isNaN(data.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      timeZone: fuso,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(data);
  } catch {
    return "";
  }
}

/** Hora local de um instante ISO no fuso da escola, formato HH:MM. */
export function horaNoFuso(instanteIso: string, fuso: string): string {
  const data = new Date(instanteIso);
  if (Number.isNaN(data.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      timeZone: fuso,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(data);
  } catch {
    return "";
  }
}

/**
 * Dia da semana ISO e minutos do dia no fuso da escola, independentes do
 * fuso do navegador. Espelha a decisão do servidor para a aula corrente.
 */
export function partesNoFuso(agora: Date, fuso: string): { diaSemana: number; minutos: number } {
  const nomes: Record<string, number> = {
    Sun: 7,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  try {
    const formatador = new Intl.DateTimeFormat("en-US", {
      timeZone: fuso,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    const partes = formatador.formatToParts(agora);
    const valor = (tipo: Intl.DateTimeFormatPartTypes): string =>
      partes.find((parte) => parte.type === tipo)?.value ?? "";
    const diaSemana = nomes[valor("weekday")] ?? diaDaSemanaIso(diaLocal(agora, fuso));
    const horas = Number(valor("hour")) % 24;
    return { diaSemana, minutos: horas * 60 + Number(valor("minute")) };
  } catch {
    return {
      diaSemana: diaDaSemanaIso(diaLocal(agora, fuso)),
      minutos: agora.getUTCHours() * 60 + agora.getUTCMinutes(),
    };
  }
}

/**
 * Classifica a cobertura das faltas pelos IDs de aulas do retrato, sem
 * consultar a grade atual. Falta fora do retrato não vira presença parcial:
 * a falta prevalece e só a cobertura parcial das aulas registradas vira S.
 */
export function classificarFaltasPorAulas(
  faltas: ReadonlyMap<string, boolean>,
  aulas: ReadonlySet<string>,
): Marca {
  if (faltas.size === 0) return "P";
  const integral = [...faltas.values()].every(Boolean) ? "FJ" : "F";
  const cobertas = [...faltas.keys()].filter((id) => aulas.has(id)).length;
  return cobertas > 0 && cobertas < aulas.size ? "S" : integral;
}

/** Origem da referência de aulas usada para classificar o dia. */
export type ReferenciaDasAulas = "retrato" | "grade_atual" | "indisponivel";

/** Classificação detalhada de um aluno em um dia, usada pela Grade e pelo PDF. */
export interface DetalheDiaAluno {
  marca: Marca | null;
  aulasPrevistas: number | null;
  aulasFaltadas: number;
  aulasFaltadasIds: string[];
  justificativas: string[];
  referenciaAulas: ReferenciaDasAulas;
}

/**
 * Marca de um aluno em um dia, a partir das frequências do mês e da grade de
 * aulas. Regra: falta em todas as aulas do dia vira F, ou FJ quando todas as
 * faltas do dia têm justificativa; falta em parte vira S (saiu antes ou chegou
 * depois); sem falta e na lista de uma chamada do dia vira P; vazio quando
 * o aluno não estava em nenhuma chamada do dia. As aulas do dia saem do
 * retrato gravado com a chamada, congelado no primeiro salvamento, então
 * mudar a grade depois não reclassifica o histórico; sem retrato, vale a
 * grade atual. A falta prevalece mesmo em aula que saiu da grade depois do
 * registro.
 */
export function classificarDiaDoAluno(
  aluno: Aluno,
  dia: string,
  frequenciasDoDia: Frequencia[],
  horarios: Horario[],
): DetalheDiaAluno {
  const semRegistro = (referencia: ReferenciaDasAulas = "indisponivel"): DetalheDiaAluno => ({
    marca: null,
    aulasPrevistas: null,
    aulasFaltadas: 0,
    aulasFaltadasIds: [],
    justificativas: [],
    referenciaAulas: referencia,
  });

  if (alunoDesistenteNoDia(aluno, dia)) return semRegistro();

  // Aula para situação de justificativa: todas as faltas da mesma aula
  // precisam estar justificadas para a marca ser FJ.
  const faltasDoAluno = new Map<string, boolean>();
  const justificativas = new Set<string>();
  for (const frequencia of frequenciasDoDia) {
    for (const falta of frequencia.faltas) {
      if (falta.alunoId !== aluno.id) continue;
      const justificada = Boolean(falta.justificativa);
      if (falta.justificativa) justificativas.add(falta.justificativa);
      for (const horarioId of falta.horarios) {
        faltasDoAluno.set(horarioId, (faltasDoAluno.get(horarioId) ?? true) && justificada);
      }
    }
  }

  // A chamada do aluno no dia é a que o tinha na lista, não a da turma
  // atual: mover de turma depois não reescreve os dias já salvos.
  const turmasDaChamada = new Set(
    frequenciasDoDia
      .filter((frequencia) =>
        frequencia.alunos
          ? frequencia.alunos.includes(aluno.id)
          : frequencia.turmaId === aluno.turmaId,
      )
      .map((frequencia) => frequencia.turmaId),
  );
  const temFrequencia = turmasDaChamada.size > 0;
  const codigos = [...justificativas].sort((a, b) => a.localeCompare(b, "pt-BR"));

  if (faltasDoAluno.size === 0) {
    return temFrequencia
      ? {
          marca: "P",
          aulasPrevistas: null,
          aulasFaltadas: 0,
          aulasFaltadasIds: [],
          justificativas: codigos,
          referenciaAulas: "indisponivel",
        }
      : semRegistro();
  }

  const tudoJustificado = [...faltasDoAluno.values()].every(Boolean);
  const marcaIntegral = tudoJustificado ? "FJ" : "F";
  const idsFaltados = [...faltasDoAluno.keys()];
  // Sem frequência da turma no dia, a falta de outra turma prevalece.
  if (!temFrequencia) {
    return {
      marca: marcaIntegral,
      aulasPrevistas: null,
      aulasFaltadas: idsFaltados.length,
      aulasFaltadasIds: idsFaltados,
      justificativas: codigos,
      referenciaAulas: "indisponivel",
    };
  }

  // O retrato da chamada manda sobre a grade atual. Sem retrato, a derivação
  // volta ao comportamento antigo, pela grade vigente.
  const retrato = new Set(
    frequenciasDoDia
      .filter((frequencia) => turmasDaChamada.has(frequencia.turmaId))
      .flatMap((frequencia) => frequencia.aulas ?? []),
  );
  if (retrato.size > 0) {
    const marca = classificarFaltasPorAulas(faltasDoAluno, retrato);
    const cobertas = idsFaltados.filter((id) => retrato.has(id));
    const faltadas = marca === "S" ? cobertas : idsFaltados;
    return {
      marca,
      aulasPrevistas: retrato.size,
      aulasFaltadas: faltadas.length,
      aulasFaltadasIds: faltadas,
      justificativas: codigos,
      referenciaAulas: "retrato",
    };
  }

  const aulasDaTurma = [...turmasDaChamada].flatMap((turmaId) =>
    horariosDaChamada(
      horarios.filter((horario) => horario.turmaId === turmaId),
      dia,
      true,
    ),
  );
  const faltandoNaGrade = aulasDaTurma.filter((aula) => faltasDoAluno.has(aula.id));
  if (aulasDaTurma.length === 0 || faltandoNaGrade.length >= aulasDaTurma.length) {
    return {
      marca: marcaIntegral,
      aulasPrevistas: aulasDaTurma.length > 0 ? aulasDaTurma.length : null,
      aulasFaltadas: idsFaltados.length,
      aulasFaltadasIds: idsFaltados,
      justificativas: codigos,
      referenciaAulas: aulasDaTurma.length > 0 ? "grade_atual" : "indisponivel",
    };
  }
  if (faltandoNaGrade.length > 0) {
    const ids = faltandoNaGrade.map((aula) => aula.id);
    return {
      marca: "S",
      aulasPrevistas: aulasDaTurma.length,
      aulasFaltadas: ids.length,
      aulasFaltadasIds: ids,
      justificativas: codigos,
      referenciaAulas: "grade_atual",
    };
  }
  return {
    marca: marcaIntegral,
    aulasPrevistas: aulasDaTurma.length,
    aulasFaltadas: idsFaltados.length,
    aulasFaltadasIds: idsFaltados,
    justificativas: codigos,
    referenciaAulas: "grade_atual",
  };
}

/** Marca de um aluno em um dia, preservando a API histórica. */
export function marcaDoAluno(
  aluno: Aluno,
  dia: string,
  frequenciasDoDia: Frequencia[],
  horarios: Horario[],
): Marca | null {
  return classificarDiaDoAluno(aluno, dia, frequenciasDoDia, horarios).marca;
}

/**
 * Grade de consulta por turma original: linhas são alunos da turma
 * original, colunas são os dias do mês e as células são P, S, F ou vazio.
 */
export interface LinhaGrade {
  aluno: Aluno;
  marcas: Record<string, Marca | undefined>;
  faltas: number;
  justificadas: number;
  parciais: number;
  frequencias: number;
}

export function montarGrade(
  alunosDaTurma: Aluno[],
  frequenciasDoPeriodo: Frequencia[],
  dias: string[],
  horarios: Horario[] = [],
): { dias: string[]; linhas: LinhaGrade[] } {
  const porDia = new Map<string, Frequencia[]>();
  for (const dia of dias) {
    porDia.set(
      dia,
      frequenciasDoPeriodo.filter((frequencia) => frequencia.dia === dia),
    );
  }
  const linhas = alunosDaTurma
    .slice()
    .sort(compararNaChamada)
    .map((aluno) => {
      const marcas: Record<string, Marca | undefined> = {};
      let faltas = 0;
      let justificadas = 0;
      let parciais = 0;
      let frequencias = 0;
      for (const dia of dias) {
        const marca = marcaDoAluno(aluno, dia, porDia.get(dia) ?? [], horarios);
        if (marca === "F") faltas += 1;
        if (marca === "FJ") justificadas += 1;
        if (marca === "S") parciais += 1;
        if (marca !== null) frequencias += 1;
        marcas[dia] = marca ?? undefined;
      }
      return { aluno, marcas, faltas, justificadas, parciais, frequencias };
    });
  return { dias, linhas };
}

/** Normaliza texto para busca: remove acentos, ordinais e caixa. */
export function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[º°]/g, "o")
    .replace(/[ª]/g, "a")
    .toLowerCase()
    .trim();
}
