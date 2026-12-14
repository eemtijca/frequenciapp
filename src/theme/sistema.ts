// Tokens do sistema de design para os componentes: cores por papel (variáveis CSS
// que trocam com o esquema), tipografia por papel, espaços, raios, sombras e movimento.
import type { CSSProperties } from "react";
import { PAPEIS_CLARO, type PapeisSistema } from "./paleta";
import {
  ESPACO_PALAVRAS_PEQUENO,
  FAMILIA_DISPLAY,
  FAMILIA_MONO,
  FAMILIA_TEXTO,
} from "./tipografia";

type PapelCor = keyof PapeisSistema;

/** Prefixo das variáveis CSS do tema (`cssVarPrefix` em `tema.ts`). */
export const PREFIXO_VARIAVEIS = "template";

/**
 * Cor de cada papel como variável CSS do esquema ativo. Equivale a
 * `theme.vars.palette.sd`, sem exigir o tema dentro de cada estilo.
 */
export const cor = Object.fromEntries(
  (Object.keys(PAPEIS_CLARO) as PapelCor[]).map((papel) => [
    papel,
    `var(--${PREFIXO_VARIAVEIS}-palette-sd-${papel})`,
  ]),
) as Record<PapelCor, string>;

/** Famílias tipográficas: display nos títulos e números grandes, texto e mono. */
export const familia = {
  display: FAMILIA_DISPLAY,
  texto: FAMILIA_TEXTO,
  mono: FAMILIA_MONO,
} as const;

type EstiloTipo = Pick<
  CSSProperties,
  "fontFamily" | "fontSize" | "lineHeight" | "letterSpacing" | "fontWeight" | "wordSpacing"
>;

function estiloTipo(
  fontFamily: string,
  tamanho: number,
  linha: number,
  espacamento: number,
  peso: number,
): EstiloTipo {
  return {
    fontFamily,
    fontSize: `${tamanho}px`,
    lineHeight: `${linha}px`,
    letterSpacing: `${espacamento}px`,
    fontWeight: peso,
    // Abaixo de 14 px, o espaço estreito da Instrument Sans precisa de reforço.
    ...(fontFamily === FAMILIA_TEXTO && tamanho < 14 && { wordSpacing: ESPACO_PALAVRAS_PEQUENO }),
  };
}

/**
 * Escala tipográfica por papel (display, headline, title, body, label e mono da
 * especificação). Cada entrada traz a família padrão do papel; um título em
 * Wix Madefor Display combina o papel com `familia.display`.
 */
export const tipo = {
  destaque: estiloTipo(FAMILIA_DISPLAY, 40, 46, -0.5, 700),
  destaqueMovel: estiloTipo(FAMILIA_DISPLAY, 28, 34, -0.25, 700),
  mancheteGrande: estiloTipo(FAMILIA_DISPLAY, 28, 34, -0.25, 700),
  mancheteMedia: estiloTipo(FAMILIA_DISPLAY, 22, 28, -0.1, 600),
  tituloGrande: estiloTipo(FAMILIA_TEXTO, 18, 24, 0, 600),
  tituloMedio: estiloTipo(FAMILIA_TEXTO, 15, 20, 0, 600),
  corpoGrande: estiloTipo(FAMILIA_TEXTO, 15, 22, 0, 400),
  corpoMedio: estiloTipo(FAMILIA_TEXTO, 14, 20, 0, 400),
  corpoPequeno: estiloTipo(FAMILIA_TEXTO, 12, 16, 0.1, 400),
  rotuloGrande: estiloTipo(FAMILIA_TEXTO, 14, 18, 0.1, 600),
  rotuloMedio: estiloTipo(FAMILIA_TEXTO, 12, 16, 0.2, 600),
  rotuloPequeno: estiloTipo(FAMILIA_TEXTO, 11, 14, 0.3, 600),
  monoMedio: estiloTipo(FAMILIA_MONO, 13, 18, 0, 500),
} as const;

export type PapelTipo = keyof typeof tipo;

/** Grade de 4 px: gutters xs a xl, seção e margem de página. */
export const espaco = {
  xs: "4px",
  sm: "8px",
  md: "12px",
  lg: "16px",
  xl: "24px",
  secao: "32px",
  margem: "24px",
} as const;

/** Raios: 6, 8 (padrão de botões e campos), 12, 16 (cartões), 24 e pílula. */
export const raio = {
  sm: "6px",
  padrao: "8px",
  md: "12px",
  lg: "16px",
  xl: "24px",
  pilula: "9999px",
} as const;

/** Sombras: discreta dos cartões, curta dos controles e ambiente das barras flutuantes. */
export const sombra = {
  discreta: "0 1px 2px 0 rgb(0 0 0 / 0.05)",
  curta: "0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)",
  ambiente: "0 1px 3px rgba(24, 29, 25, 0.05), 0 8px 24px rgba(24, 29, 25, 0.04)",
} as const;

/** Seletor aninhado do esquema escuro, para ajustes que não são só de cor. */
export const noEscuro = `[data-mui-color-scheme="dark"] &`;

/** Sombra discreta só no esquema claro; no escuro, os cartões ficam sem sombra. */
export const sombraSoNoClaro = {
  boxShadow: "0 1px 2px 0 rgb(0 0 0 / 0.05)",
  [noEscuro]: { boxShadow: "none" },
} as const;

/** Curvas e durações da especificação de movimento. */
export const movimento = {
  estado: { duracao: "120ms", curva: "ease-out" },
  entrada: { duracao: "220ms", curva: "cubic-bezier(0.2, 0, 0, 1)" },
  saida: { duracao: "150ms", curva: "cubic-bezier(0.3, 0, 1, 1)" },
  /** Curva padrão das transições de cor dos controles. */
  curvaCores: "cubic-bezier(0.4, 0, 0.2, 1)",
} as const;

/** Transição de cores dos controles: 120 ms na curva padrão. */
export const transicaoCores = {
  transitionProperty: "color, background-color, border-color, text-decoration-color, fill, stroke",
  transitionTimingFunction: movimento.curvaCores,
  transitionDuration: movimento.estado.duracao,
} as const;

/** Numerais tabulares para datas, contagens e percentuais. */
export const tabular = { fontVariantNumeric: "tabular-nums" } as const;

/** Uma linha com reticências no fim, para nomes e rótulos longos. */
export const truncar = {
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;

/** Faixas de largura da interface (min-width), iguais aos breakpoints do tema. */
export const faixa = {
  sm: "@media (min-width:640px)",
  md: "@media (min-width:768px)",
  lg: "@media (min-width:1024px)",
  xl: "@media (min-width:1280px)",
} as const;

/** Larguras máximas do conteúdo: leitura ampla (6xl) e configuração (5xl). */
export const larguraConteudo = {
  ampla: "1152px",
  configuracao: "1024px",
} as const;
