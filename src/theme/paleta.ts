// Escalas e tokens de cor do tema: verde forest sobre superfícies tonais e
// as cores semânticas de presença, falta, falta justificada e aviso.
import type { ColorSystemOptions, Theme } from "@mui/material/styles";

export interface CorSemantica {
  light: string;
  main: string;
  dark: string;
  contrastText: string;
  /** Fundo suave para faixas, selos e estados selecionados. */
  fraco: string;
  /** Texto legível sobre o fundo suave ou sobre a superfície. */
  texto: string;
}

export interface CorSemanticaOptions {
  light?: string;
  main?: string;
  dark?: string;
  contrastText?: string;
  fraco?: string;
  texto?: string;
}

/**
 * Papéis de cor do sistema de design, um valor por esquema. Os nomes seguem os
 * papéis da especificação (primary, surface-container-low...) traduzidos; as
 * superfícies semânticas no fim reúnem os pares claro/escuro que as telas usam.
 */
export interface PapeisSistema {
  primaria: string;
  naPrimaria: string;
  primariaContainer: string;
  naPrimariaContainer: string;
  secundaria: string;
  naSecundaria: string;
  secundariaContainer: string;
  naSecundariaContainer: string;
  terciaria: string;
  naTerciaria: string;
  terciariaContainer: string;
  naTerciariaContainer: string;
  erro: string;
  naErro: string;
  erroContainer: string;
  naErroContainer: string;
  superficie: string;
  superficieEsmaecida: string;
  superficieClara: string;
  containerMinimo: string;
  containerBaixo: string;
  container: string;
  containerAlto: string;
  containerMaximo: string;
  naSuperficie: string;
  superficieVariante: string;
  naSuperficieVariante: string;
  contorno: string;
  contornoVariante: string;
  superficieInversa: string;
  naSuperficieInversa: string;
  primariaInversa: string;
  /** Pares de status, iguais nos dois esquemas. */
  presente: string;
  naPresente: string;
  falta: string;
  naFalta: string;
  justificada: string;
  naJustificada: string;
  aviso: string;
  naAviso: string;
  /** Fundo da página: surface no claro, surface-container-lowest no escuro. */
  fundoPagina: string;
  /** Cartões, trilho, barras e controles de página: lowest no claro, low no escuro. */
  fundoCartao: string;
  /** Botões de ícone e controles sobre cartão: lowest no claro, container no escuro. */
  fundoControle: string;
  /** Campos e seletores dentro de cartões: lowest nos dois esquemas. */
  fundoCampo: string;
  /** Realce de passagem do ponteiro: low no claro, container no escuro. */
  fundoRealce: string;
  /** Realce dos controles sobre cartão: low no claro, high no escuro. */
  fundoControleRealce: string;
  /** Selos neutros, trilho do segmentado e avatar neutro: container no claro, high no escuro. */
  fundoNeutro: string;
  /** Seta e selo sobre uma área em tom: lowest no claro, high no escuro. */
  fundoSobreTom: string;
  /** Trilho das barras de progresso: high no claro, highest no escuro. */
  fundoTrilha: string;
  /** Quadrado da marca e avatar da conta: primary no claro, primary-container no escuro. */
  marca: string;
  naMarca: string;
}

declare module "@mui/material/styles" {
  interface CssThemeVariables {
    enabled: true;
  }

  interface Palette {
    baseShadow: string;
    /** Sombra de botões e seletores, só no esquema claro (ADR-113). */
    sombraCurta: string;
    bordaControle: string;
    falta: CorSemantica;
    justificada: CorSemantica;
    alerta: CorSemantica;
    sd: PapeisSistema;
  }

  interface PaletteOptions {
    baseShadow?: string;
    sombraCurta?: string;
    bordaControle?: string;
    falta?: CorSemanticaOptions;
    justificada?: CorSemanticaOptions;
    alerta?: CorSemanticaOptions;
    sd?: PapeisSistema;
  }
}

/** Pares de status de presença, falta, falta justificada e aviso (iguais nos dois esquemas). */
const STATUS = {
  presente: "#DCFCE7",
  naPresente: "#14532D",
  falta: "#FEE2E2",
  naFalta: "#7F1D1D",
  justificada: "#DBEAFE",
  naJustificada: "#1E3A8A",
  aviso: "#FEF3C7",
  naAviso: "#78350F",
} as const;

/** Papéis do esquema claro, conforme a especificação de cores do sistema. */
export const PAPEIS_CLARO: PapeisSistema = {
  primaria: "#005232",
  naPrimaria: "#FFFFFF",
  primariaContainer: "#1B6B46",
  naPrimariaContainer: "#FFFFFF",
  secundaria: "#496553",
  naSecundaria: "#FFFFFF",
  secundariaContainer: "#D9F9E1",
  naSecundariaContainer: "#1B3626",
  terciaria: "#763036",
  naTerciaria: "#FFFFFF",
  terciariaContainer: "#FFDADA",
  naTerciariaContainer: "#591A21",
  erro: "#BA1A1A",
  naErro: "#FFFFFF",
  erroContainer: "#FFDAD6",
  naErroContainer: "#93000A",
  superficie: "#F7FAF5",
  superficieEsmaecida: "#D7DBD6",
  superficieClara: "#FFFFFF",
  containerMinimo: "#FFFFFF",
  containerBaixo: "#F1F5EF",
  container: "#EBEFE9",
  containerAlto: "#E6E9E4",
  containerMaximo: "#E0E3DE",
  naSuperficie: "#181D19",
  superficieVariante: "#DBE5DB",
  naSuperficieVariante: "#3F4942",
  contorno: "#6F7A71",
  contornoVariante: "#C4C7C2",
  superficieInversa: "#2D312E",
  naSuperficieInversa: "#EEF2EC",
  primariaInversa: "#8AD7A9",
  ...STATUS,
  fundoPagina: "#F7FAF5",
  fundoCartao: "#FFFFFF",
  fundoControle: "#FFFFFF",
  fundoCampo: "#FFFFFF",
  fundoRealce: "#F1F5EF",
  fundoControleRealce: "#F1F5EF",
  fundoNeutro: "#EBEFE9",
  fundoSobreTom: "#FFFFFF",
  fundoTrilha: "#E6E9E4",
  marca: "#005232",
  naMarca: "#FFFFFF",
};

/** Papéis do esquema escuro, conforme a especificação de cores do sistema. */
export const PAPEIS_ESCURO: PapeisSistema = {
  primaria: "#8AD7A9",
  naPrimaria: "#003921",
  primariaContainer: "#1B6B46",
  naPrimariaContainer: "#FFFFFF",
  secundaria: "#AFCEB8",
  naSecundaria: "#1B3626",
  secundariaContainer: "#314D3C",
  naSecundariaContainer: "#D9F9E1",
  terciaria: "#FFB3B5",
  naTerciaria: "#591A21",
  terciariaContainer: "#93474C",
  naTerciariaContainer: "#FFDADA",
  erro: "#FFB4AB",
  naErro: "#690005",
  erroContainer: "#93000A",
  naErroContainer: "#FFDAD6",
  superficie: "#101411",
  superficieEsmaecida: "#101411",
  superficieClara: "#363A37",
  containerMinimo: "#0B0F0C",
  containerBaixo: "#181D19",
  container: "#1C211D",
  containerAlto: "#272B28",
  containerMaximo: "#323632",
  naSuperficie: "#E0E3DE",
  superficieVariante: "#3F4942",
  naSuperficieVariante: "#BFC9C0",
  contorno: "#89938B",
  contornoVariante: "#3F4942",
  superficieInversa: "#E0E3DE",
  naSuperficieInversa: "#2D312E",
  primariaInversa: "#1B6B46",
  ...STATUS,
  fundoPagina: "#0B0F0C",
  fundoCartao: "#181D19",
  fundoControle: "#1C211D",
  fundoCampo: "#0B0F0C",
  fundoRealce: "#1C211D",
  fundoControleRealce: "#272B28",
  fundoNeutro: "#272B28",
  fundoSobreTom: "#272B28",
  fundoTrilha: "#323632",
  marca: "#1B6B46",
  naMarca: "#FFFFFF",
};

/** Verde forest institucional: primary #005232 e container #1B6B46. */
export const brand = {
  50: "#FFFFFF",
  100: "#D9F9E1",
  200: "#B9EACB",
  300: "#8AD7A9",
  400: "#35A06B",
  500: "#1B6B46",
  600: "#14603E",
  700: "#005232",
  800: "#00422A",
  900: "#003921",
} as const;

/** Neutros com leve tom salvia, das superfícies e dos contornos do sistema. */
export const cinza = {
  50: "#F7FAF5",
  100: "#F1F5EF",
  200: "#EBEFE9",
  300: "#DBE5DB",
  400: "#A3AFA3",
  500: "#6F7A71",
  600: "#3F4942",
  700: "#2D312E",
  800: "#181D19",
  900: "#101411",
} as const;

/** Azul da informação e da falta justificada, separado do verde da marca. */
export const azul = {
  50: "#EFF6FF",
  100: "#DBEAFE",
  200: "#BFDBFE",
  300: "#93C5FD",
  400: "#60A5FA",
  500: "#3B82F6",
  600: "#1D4ED8",
  700: "#1E40AF",
  800: "#1E3A8A",
  900: "#172554",
} as const;

/** Âmbar do aviso e do pendente de sincronização. */
export const laranja = {
  50: "#FFFBEB",
  100: "#FEF3C7",
  200: "#FDE68A",
  300: "#FCD34D",
  400: "#FBBF24",
  500: "#F59E0B",
  600: "#D97706",
  700: "#B45309",
  800: "#78350F",
  900: "#451A03",
} as const;

/** Vermelho da falta e do erro. */
export const vermelho = {
  50: "#FEF2F2",
  100: "#FEE2E2",
  200: "#FECACA",
  300: "#FCA5A5",
  400: "#F87171",
  500: "#DC2626",
  600: "#B91C1C",
  700: "#991B1B",
  800: "#7F1D1D",
  900: "#450A0A",
} as const;

/** Verde de presença e de sucesso, nos pares de status do sistema. */
export const verde = {
  50: "#F0FDF4",
  100: "#DCFCE7",
  200: "#BBF7D0",
  300: "#86EFAC",
  400: "#4ADE80",
  500: "#22C55E",
  600: "#16A34A",
  700: "#15803D",
  800: "#14532D",
  900: "#052E16",
} as const;

/** Cores de série dos gráficos, derivadas da paleta do tema ativo. */
export function coresGrafico(tema: Theme): string[] {
  const { palette } = tema.vars;
  return [
    palette.primary.main,
    palette.falta.main,
    palette.justificada.main,
    palette.alerta.main,
    palette.success.main,
    palette.info.main,
  ];
}

// Verdes institucionais e neutros para categorias, sem significado de presença ou falta.
export const CORES_CATEGORIAS = [
  { claro: brand[700], escuro: brand[300] },
  { claro: "#496553", escuro: "#AFCEB8" },
  { claro: verde[700], escuro: verde[300] },
  { claro: azul[600], escuro: azul[300] },
  { claro: laranja[700], escuro: laranja[300] },
  { claro: cinza[600], escuro: "#BFC9C0" },
  { claro: cinza[500], escuro: cinza[400] },
  { claro: cinza[800], escuro: cinza[200] },
] as const;

/** Cores de navegador iguais à barra do topo, que tem o fundo da página de cada esquema. */
export const CORES_NAVEGADOR = {
  claro: PAPEIS_CLARO.fundoPagina,
  escuro: PAPEIS_ESCURO.fundoPagina,
} as const;

export const colorSchemes: Record<"light" | "dark", ColorSystemOptions> = {
  light: {
    palette: {
      primary: {
        light: brand[500],
        main: brand[700],
        dark: brand[900],
        contrastText: "#FFFFFF",
      },
      secondary: {
        light: "#6B9080",
        main: "#496553",
        dark: "#1B3626",
        contrastText: "#FFFFFF",
      },
      info: {
        light: azul[400],
        main: azul[600],
        dark: azul[800],
        contrastText: "#FFFFFF",
      },
      warning: {
        light: laranja[500],
        main: laranja[700],
        dark: laranja[800],
        contrastText: "#FFFFFF",
      },
      error: {
        light: vermelho[500],
        main: "#BA1A1A",
        dark: vermelho[800],
        contrastText: "#FFFFFF",
      },
      success: {
        light: verde[500],
        main: verde[700],
        dark: verde[800],
        contrastText: "#FFFFFF",
      },
      grey: {
        ...cinza,
      },
      divider: PAPEIS_CLARO.contornoVariante,
      bordaControle: PAPEIS_CLARO.contorno,
      background: {
        default: PAPEIS_CLARO.fundoPagina,
        paper: PAPEIS_CLARO.fundoCartao,
      },
      text: {
        primary: "#181D19",
        secondary: "#3F4942",
        disabled: "#6F7A71",
      },
      action: {
        hover: "rgba(24, 29, 25, 0.04)",
        selected: "rgba(24, 29, 25, 0.08)",
        disabled: "#6F7A71",
      },
      baseShadow: "0 1px 3px rgba(24, 29, 25, 0.05), 0 8px 24px rgba(24, 29, 25, 0.04)",
      sombraCurta: "0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)",
      sd: PAPEIS_CLARO,
      falta: {
        light: vermelho[500],
        main: vermelho[600],
        dark: vermelho[800],
        contrastText: "#FFFFFF",
        fraco: "#FEE2E2",
        texto: "#7F1D1D",
      },
      justificada: {
        light: azul[500],
        main: azul[600],
        dark: azul[800],
        contrastText: "#FFFFFF",
        fraco: "#DBEAFE",
        texto: "#1E3A8A",
      },
      alerta: {
        light: laranja[500],
        main: laranja[700],
        dark: laranja[800],
        contrastText: "#FFFFFF",
        fraco: "#FEF3C7",
        texto: "#78350F",
      },
    },
  },
  dark: {
    palette: {
      primary: {
        light: brand[200],
        main: brand[300],
        dark: brand[500],
        contrastText: brand[900],
      },
      secondary: {
        light: "#D9F9E1",
        main: "#AFCEB8",
        dark: "#496553",
        contrastText: "#1B3626",
      },
      info: {
        light: azul[200],
        main: azul[300],
        dark: azul[600],
        contrastText: azul[900],
      },
      warning: {
        light: laranja[200],
        main: laranja[300],
        dark: laranja[600],
        contrastText: laranja[900],
      },
      error: {
        light: vermelho[300],
        main: "#FFB4AB",
        dark: vermelho[600],
        contrastText: "#690005",
      },
      success: {
        light: verde[400],
        main: verde[500],
        dark: verde[700],
        contrastText: verde[900],
      },
      grey: {
        ...cinza,
      },
      divider: PAPEIS_ESCURO.contornoVariante,
      bordaControle: PAPEIS_ESCURO.contorno,
      background: {
        default: PAPEIS_ESCURO.fundoPagina,
        paper: PAPEIS_ESCURO.fundoCartao,
      },
      text: {
        primary: "#E0E3DE",
        secondary: "#BFC9C0",
        disabled: "#89938B",
      },
      action: {
        hover: "rgba(224, 227, 222, 0.06)",
        selected: "rgba(224, 227, 222, 0.10)",
        disabled: "#89938B",
      },
      baseShadow: "0 1px 3px rgba(0, 0, 0, 0.35), 0 8px 24px rgba(0, 0, 0, 0.35)",
      sombraCurta: "none",
      sd: PAPEIS_ESCURO,
      falta: {
        light: vermelho[300],
        main: vermelho[400],
        dark: vermelho[600],
        contrastText: "#2A0A0A",
        fraco: "#38120E",
        texto: "#FECACA",
      },
      justificada: {
        light: azul[200],
        main: azul[300],
        dark: azul[600],
        contrastText: azul[900],
        fraco: "#14284A",
        texto: "#BFDBFE",
      },
      alerta: {
        light: laranja[200],
        main: laranja[300],
        dark: laranja[600],
        contrastText: laranja[900],
        fraco: "#382A08",
        texto: "#FDE68A",
      },
    },
  },
};
