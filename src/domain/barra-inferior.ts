// Regras puras dos botões configuráveis da barra inferior móvel por classe de usuário.
import {
  ehPapelDaEquipe,
  PAPEIS_DA_EQUIPE,
  type Papel,
  type PapelDaEquipe,
} from "@/domain/usuarios";

export const DESTINOS_BARRA_INFERIOR = [
  "painel",
  "chamada",
  "chamada-parcial",
  "horarios",
  "gerador-horarios",
  "saidas",
  "relatorios",
  "provas",
  "alunos",
  "gestao",
] as const;

export type DestinoBarraInferior = (typeof DESTINOS_BARRA_INFERIOR)[number];

/** Quantidade máxima de botões escolhidos na barra inferior, além do botão fixo Mais. */
export const MAX_BOTOES_BARRA_INFERIOR = 4;

export type ConfiguracaoBarraInferior = Record<PapelDaEquipe, DestinoBarraInferior[]>;

export interface MetadadosDestinoBarra {
  visao: DestinoBarraInferior;
  rotulo: string;
  rotuloCurto: string;
  icone: string;
  recursoCondicional?: "saidaAntecipada" | "provasNaNavegacao";
}

export const METADADOS_DESTINO_BARRA: Record<DestinoBarraInferior, MetadadosDestinoBarra> = {
  painel: { visao: "painel", rotulo: "Painel", rotuloCurto: "Painel", icone: "dashboard" },
  chamada: { visao: "chamada", rotulo: "Chamada", rotuloCurto: "Chamada", icone: "checklist" },
  "chamada-parcial": {
    visao: "chamada-parcial",
    rotulo: "Chamada Parcial",
    rotuloCurto: "Parcial",
    icone: "pending_actions",
  },
  horarios: {
    visao: "horarios",
    rotulo: "Horários",
    rotuloCurto: "Horários",
    icone: "calendar_month",
  },
  // O gerador fica em Mais. A consulta de horários continua sendo o atalho fixável.
  "gerador-horarios": {
    visao: "gerador-horarios",
    rotulo: "Gerador de horários",
    rotuloCurto: "Gerador",
    icone: "auto_awesome",
  },
  saidas: {
    visao: "saidas",
    rotulo: "Saídas e Entradas",
    rotuloCurto: "Saídas",
    icone: "login",
    recursoCondicional: "saidaAntecipada",
  },
  relatorios: {
    visao: "relatorios",
    rotulo: "Relatórios",
    rotuloCurto: "Relatórios",
    icone: "summarize",
  },
  provas: {
    visao: "provas",
    rotulo: "Provas",
    rotuloCurto: "Provas",
    icone: "assignment",
    recursoCondicional: "provasNaNavegacao",
  },
  alunos: { visao: "alunos", rotulo: "Alunos", rotuloCurto: "Alunos", icone: "group" },
  gestao: { visao: "gestao", rotulo: "Gestão", rotuloCurto: "Gestão", icone: "settings" },
};

/** Destinos que cada classe da equipe pode fixar na barra inferior. */
export const DESTINOS_PERMITIDOS_POR_PAPEL: Record<PapelDaEquipe, readonly DestinoBarraInferior[]> =
  {
    ADMIN: [
      "painel",
      "chamada",
      "chamada-parcial",
      "horarios",
      "saidas",
      "relatorios",
      "provas",
      "gestao",
    ],
    COORDENACAO: [
      "painel",
      "chamada",
      "chamada-parcial",
      "horarios",
      "saidas",
      "relatorios",
      "provas",
      "alunos",
    ],
    SECRETARIA: ["painel", "relatorios", "provas"],
  };

/** Padrões de fábrica que preservam a barra inferior original de cada papel. */
export const BARRA_INFERIOR_PADRAO: ConfiguracaoBarraInferior = {
  ADMIN: ["painel", "chamada", "chamada-parcial"],
  COORDENACAO: ["painel", "chamada", "chamada-parcial"],
  SECRETARIA: ["painel", "relatorios"],
};

/** Copia os padrões para evitar mutação compartilhada no estado da interface. */
export function clonarBarraInferiorPadrao(): ConfiguracaoBarraInferior {
  return {
    ADMIN: [...BARRA_INFERIOR_PADRAO.ADMIN],
    COORDENACAO: [...BARRA_INFERIOR_PADRAO.COORDENACAO],
    SECRETARIA: [...BARRA_INFERIOR_PADRAO.SECRETARIA],
  };
}

/** Verdadeiro quando o destino pode ser exibido na barra inferior da classe informada. */
export function destinoPermitidoNaBarra(
  papel: PapelDaEquipe,
  destino: string,
): destino is DestinoBarraInferior {
  return (DESTINOS_PERMITIDOS_POR_PAPEL[papel] as readonly string[]).includes(destino);
}

/** Valida a lista de destinos escolhida para uma classe da equipe. */
export function problemaNaBarraInferior(
  papel: PapelDaEquipe,
  destinos: readonly string[],
): string | null {
  if (destinos.length > MAX_BOTOES_BARRA_INFERIOR) {
    return "Escolha no máximo 4 botões por classe de usuário.";
  }
  if (new Set(destinos).size !== destinos.length) {
    return "Cada botão pode aparecer apenas uma vez na barra inferior.";
  }
  if (destinos.some((destino) => !destinoPermitidoNaBarra(papel, destino))) {
    return "Um dos botões selecionados não está disponível para esta classe de usuário.";
  }
  return null;
}

function ehObjetoPlano(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

/** Normaliza valores vindos do banco ou de rascunhos, aplicando padrões quando ausentes. */
export function normalizarBarraInferior(bruto: unknown): ConfiguracaoBarraInferior {
  if (!ehObjetoPlano(bruto)) return clonarBarraInferiorPadrao();
  const resultado = clonarBarraInferiorPadrao();
  for (const papel of PAPEIS_DA_EQUIPE) {
    const entrada = bruto[papel];
    if (!Array.isArray(entrada)) continue;
    const vistos = new Set<DestinoBarraInferior>();
    const validos: DestinoBarraInferior[] = [];
    for (const item of entrada) {
      if (typeof item !== "string" || !destinoPermitidoNaBarra(papel, item)) continue;
      if (vistos.has(item)) continue;
      vistos.add(item);
      validos.push(item);
      if (validos.length >= MAX_BOTOES_BARRA_INFERIOR) break;
    }
    resultado[papel] = validos;
  }
  return resultado;
}

/** Resolve os botões efetivamente exibidos, filtrando pelas visões ativas do usuário. */
export function botoesAtivosDaBarra(
  papel: Papel,
  configuracao: ConfiguracaoBarraInferior | undefined,
  disponiveis: readonly DestinoBarraInferior[],
): DestinoBarraInferior[] {
  if (!ehPapelDaEquipe(papel)) return [];
  const permitidos = new Set<DestinoBarraInferior>(disponiveis);
  const escolhidos = configuracao?.[papel] ?? BARRA_INFERIOR_PADRAO[papel];
  const ativos: DestinoBarraInferior[] = [];
  const vistos = new Set<DestinoBarraInferior>();
  for (const destino of escolhidos) {
    if (!destinoPermitidoNaBarra(papel, destino)) continue;
    if (!permitidos.has(destino) || vistos.has(destino)) continue;
    vistos.add(destino);
    ativos.push(destino);
    if (ativos.length >= MAX_BOTOES_BARRA_INFERIOR) break;
  }
  return ativos;
}

/** Verdadeiro quando a lista de uma classe coincide com o padrão de fábrica. */
export function barraDoPapelEhPadrao(
  papel: PapelDaEquipe,
  destinos: readonly DestinoBarraInferior[],
): boolean {
  const padrao = BARRA_INFERIOR_PADRAO[papel];
  return (
    destinos.length === padrao.length && destinos.every((item, indice) => item === padrao[indice])
  );
}

/** Verdadeiro quando todas as classes da equipe estão no padrão de fábrica. */
export function barraInferiorEhPadrao(configuracao: ConfiguracaoBarraInferior): boolean {
  return PAPEIS_DA_EQUIPE.every((papel) => barraDoPapelEhPadrao(papel, configuracao[papel]));
}
