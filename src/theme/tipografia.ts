// Tipografia do tema: Wix Madefor Display nos títulos, Instrument Sans no texto
// e Red Hat Mono nos números, carregadas pelo next/font, com numerais tabulares.
import type { CSSProperties } from "react";
import type { TypographyVariantsOptions } from "@mui/material/styles";

export const FAMILIA_TEXTO = 'var(--font-instrument), "Instrument Sans", sans-serif';
export const FAMILIA_DISPLAY = 'var(--font-wix), "Wix Madefor Display", sans-serif';
export const FAMILIA_MONO = 'var(--font-red-hat-mono), "Red Hat Mono", monospace';

/**
 * O espaço da Instrument Sans mede cerca de 0,2 em; abaixo de 14 px as palavras parecem
 * coladas. Os papéis pequenos ganham esse acréscimo entre palavras, sem mudar as letras.
 */
export const ESPACO_PALAVRAS_PEQUENO = "0.06em";

export const tipografia: TypographyVariantsOptions = {
  fontFamily: FAMILIA_TEXTO,
  htmlFontSize: 16,
  fontSize: 14,
  fontWeightLight: 300,
  fontWeightRegular: 400,
  fontWeightMedium: 500,
  fontWeightBold: 700,
  h1: {
    fontFamily: FAMILIA_DISPLAY,
    fontSize: "1.75rem",
    fontWeight: 700,
    lineHeight: 1.214,
    letterSpacing: "-0.25px",
  },
  h2: {
    fontFamily: FAMILIA_DISPLAY,
    fontSize: "1.375rem",
    fontWeight: 600,
    lineHeight: 1.273,
    letterSpacing: "-0.1px",
  },
  h3: {
    fontSize: "1.25rem",
    fontWeight: 600,
    lineHeight: 1.4,
    letterSpacing: "-0.1px",
  },
  h4: {
    fontSize: "1.125rem",
    fontWeight: 600,
    lineHeight: 1.333,
  },
  h5: {
    fontSize: "1rem",
    fontWeight: 600,
    lineHeight: 1.375,
  },
  h6: {
    fontSize: "0.9375rem",
    fontWeight: 600,
    lineHeight: 1.333,
  },
  subtitle1: {
    fontSize: "0.9375rem",
    fontWeight: 600,
    lineHeight: 1.333,
  },
  subtitle2: {
    fontSize: "0.875rem",
    fontWeight: 600,
    lineHeight: 1.286,
    letterSpacing: "0.1px",
  },
  body1: {
    fontSize: "0.9375rem",
    fontWeight: 400,
    lineHeight: 1.467,
  },
  body2: {
    fontSize: "0.875rem",
    fontWeight: 400,
    lineHeight: 1.429,
  },
  button: {
    fontSize: "0.875rem",
    fontWeight: 600,
    lineHeight: 1.286,
    letterSpacing: "0.1px",
    textTransform: "none",
  },
  caption: {
    fontSize: "0.75rem",
    fontWeight: 400,
    lineHeight: 1.333,
    letterSpacing: "0.1px",
    wordSpacing: ESPACO_PALAVRAS_PEQUENO,
  },
  overline: {
    fontSize: "0.6875rem",
    fontWeight: 600,
    lineHeight: 1.273,
    letterSpacing: "0.3px",
    wordSpacing: ESPACO_PALAVRAS_PEQUENO,
    textTransform: "uppercase",
  },
};

/** Numeração tabular para colunas de valores, datas e contadores. */
export const numeraisTabulares: CSSProperties = {
  fontVariantNumeric: "tabular-nums",
};

/** Números em fonte mono quando o valor precisa de alinhamento rígido de colunas. */
export const numeraisMono: CSSProperties = {
  fontFamily: FAMILIA_MONO,
  fontVariantNumeric: "tabular-nums",
};
