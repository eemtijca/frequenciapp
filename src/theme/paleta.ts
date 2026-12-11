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

declare module "@mui/material/styles" {
  interface CssThemeVariables {
    enabled: true;
  }

  interface Palette {
    baseShadow: string;
    bordaControle: string;
    falta: CorSemantica;
    justificada: CorSemantica;
    alerta: CorSemantica;
  }

  interface PaletteOptions {
    baseShadow?: string;
    bordaControle?: string;
    falta?: CorSemanticaOptions;
    justificada?: CorSemanticaOptions;
    alerta?: CorSemanticaOptions;
  }
}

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

/** Cores de navegador equivalentes ao fundo padrão de cada esquema. */
export const CORES_NAVEGADOR = {
  claro: "#F7FAF5",
  escuro: "#101411",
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
      divider: "#C4C7C2",
      bordaControle: "#6F7A71",
      background: {
        default: CORES_NAVEGADOR.claro,
        paper: "#FFFFFF",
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
      divider: "#3F4942",
      bordaControle: "#89938B",
      background: {
        default: CORES_NAVEGADOR.escuro,
        paper: "#0B0F0C",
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
