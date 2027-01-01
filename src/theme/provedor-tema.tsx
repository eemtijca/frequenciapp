"use client";

// Provedor do tema Material UI: cache do Emotion com camada e nonce, tema claro
// e escuro, estilos globais, localização pt-BR e cor da barra do navegador.
import { useEffect, type ReactNode } from "react";
import { AppRouterCacheProvider } from "@mui/material-nextjs/v16-appRouter";
import CssBaseline from "@mui/material/CssBaseline";
import GlobalStyles from "@mui/material/GlobalStyles";
import { ThemeProvider, type Theme } from "@mui/material/styles";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { ptBR } from "@mui/x-date-pickers/locales";
import "dayjs/locale/pt-br";
import { tema } from "./tema";
import { CorDoTema } from "./esquema-cores";
import { ContextoAnimacoes, usePreferenciaAnimacoes } from "./animacoes-da-interface";
import { ATRIBUTO_ANIMACOES } from "./preferencia-animacoes";
import { ATRIBUTO_NAVEGACAO } from "./preferencia-navegacao";

const temaSemMovimento: Theme = { ...tema, motion: { reducedMotion: "always" } };

// Teclas que movem ou acionam o foco: só elas devolvem o anel visível no WebKit,
// que marca como :focus-visible o foco programático logo após um toque.
const TECLAS_DE_FOCO = new Set([
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Enter",
  " ",
  "Escape",
]);

// O seletor na raiz cobre conteúdo portado e vale antes da hidratação.
const estilosSemMovimento = {
  "&, *, *::before, *::after": {
    animationName: "none !important",
    transitionDuration: "0ms !important",
    transitionDelay: "0ms !important",
    scrollBehavior: "auto !important",
  },
  ".MuiLinearProgress-indeterminate .MuiLinearProgress-bar1, .MuiLinearProgress-query .MuiLinearProgress-bar1":
    {
      left: "30%",
      right: "auto",
      width: "40%",
    },
  ".MuiLinearProgress-indeterminate .MuiLinearProgress-bar2, .MuiLinearProgress-query .MuiLinearProgress-bar2":
    {
      display: "none",
    },
};

const estilosGlobais = (temaAtual: Theme) => ({
  ":root": {
    "--area-segura-superior": "env(safe-area-inset-top, 0px)",
    "--area-segura-inferior": "env(safe-area-inset-bottom, 0px)",
    "--area-segura-esquerda": "env(safe-area-inset-left, 0px)",
    "--area-segura-direita": "env(safe-area-inset-right, 0px)",
  },
  // Com o menu lateral, a tela do celular vai até a borda: a área segura sai da moldura e ocupa
  // o lugar da barra inferior no fim de cada tela.
  [temaAtual.breakpoints.down("lg")]: {
    [`html[${ATRIBUTO_NAVEGACAO}="lateral"]`]: {
      "--area-segura-inferior": "0px",
      "--barra-inferior": "env(safe-area-inset-bottom, 0px)",
    },
  },
  html: {
    WebkitTextSizeAdjust: "100%",
    textSizeAdjust: "100%",
    lineHeight: 1.5,
  },
  body: {
    minHeight: "100dvh",
    paddingBottom: "var(--area-segura-inferior)",
    backgroundColor: temaAtual.vars.palette.sd.fundoPagina,
    color: temaAtual.vars.palette.sd.naSuperficie,
    fontFamily: temaAtual.typography.fontFamily,
    fontSize: "16px",
    lineHeight: "inherit",
    WebkitFontSmoothing: "antialiased",
    MozOsxFontSmoothing: "grayscale",
  },
  // O conteúdo modal contém a propagação de rolagem sem alterar a página.
  "dialog:modal, dialog:modal::backdrop": { overscrollBehavior: "contain" },
  // Base comum dos elementos: sem margens herdadas do navegador e com a fonte
  // e a cor do contexto nos controles nativos, como a base das referências.
  "h1, h2, h3, h4, h5, h6, p, figure, blockquote, dl, dd, hr": {
    margin: 0,
  },
  "h1, h2, h3, h4, h5, h6": {
    fontSize: "inherit",
    fontWeight: "inherit",
  },
  "ol, ul, menu": {
    margin: 0,
    padding: 0,
  },
  "button, input, optgroup, select, textarea": {
    fontFamily: "inherit",
    fontFeatureSettings: "inherit",
    fontVariationSettings: "inherit",
    fontSize: "100%",
    fontWeight: "inherit",
    lineHeight: "inherit",
    letterSpacing: "inherit",
    color: "inherit",
    margin: 0,
  },
  "button, [role='button']": {
    cursor: "pointer",
  },
  "button:disabled, [role='button'][aria-disabled='true']": {
    cursor: "default",
  },
  table: {
    textIndent: 0,
    borderColor: "inherit",
    borderCollapse: "collapse",
  },
  "::selection": {
    backgroundColor: temaAtual.vars.palette.primary.main,
    color: temaAtual.vars.palette.primary.contrastText,
  },
  // :where mantém a especificidade original para componentes ajustarem o deslocamento.
  ':where(html[data-foco-teclado="true"]) :focus-visible': {
    outline: `2px solid ${temaAtual.vars.palette.sd.primaria}`,
    outlineOffset: 2,
  },
  // O WebKit considera visível o foco programático aberto por toque. Sem esta
  // limpeza, o anel apareceria antes de qualquer navegação por teclado.
  'html:not([data-foco-teclado="true"]) :focus-visible': {
    outline: "none !important",
  },
  'html:not([data-foco-teclado="true"]) .Mui-focusVisible': {
    outline: "none !important",
    boxShadow: "none !important",
  },
  [`html[${ATRIBUTO_ANIMACOES}="desativadas"]`]: estilosSemMovimento,
  "@media (prefers-reduced-motion: reduce)": {
    [`html:not([${ATRIBUTO_ANIMACOES}="ativadas"])`]: estilosSemMovimento,
  },
  "@media (forced-colors: active)": {
    "*": {
      forcedColorAdjust: "auto",
    },
    ':where(html[data-foco-teclado="true"]) :focus-visible': {
      outline: "3px solid Highlight",
      outlineOffset: 2,
    },
    ".MuiOutlinedInput-notchedOutline": {
      borderColor: "CanvasText",
    },
  },
  "@media print": {
    body: {
      backgroundColor: "#fff",
      color: "#000",
    },
    ".MuiAppBar-root, .aviso-camada, dialog:modal, [data-imprimir-ocultar]": {
      display: "none !important",
    },
    "a[href]": {
      color: "inherit",
      textDecoration: "underline",
    },
  },
});

export function ProvedorTema({ children, nonce }: { children: ReactNode; nonce?: string }) {
  const animacoes = usePreferenciaAnimacoes();

  // Cores forçadas: o anel global perde para o outline zerado dos campos do MUI.
  // A modalidade de teclado restaura o foco visível sem contornar o autofoco por toque.
  useEffect(() => {
    const raiz = document.documentElement;
    const aoTeclar = (evento: KeyboardEvent) => {
      if (TECLAS_DE_FOCO.has(evento.key)) raiz.dataset.focoTeclado = "true";
    };
    const aoApontar = () => {
      delete raiz.dataset.focoTeclado;
    };
    window.addEventListener("keydown", aoTeclar, true);
    window.addEventListener("pointerdown", aoApontar, true);
    // Fallback para navegadores antigos que ainda não emitem pointerdown.
    window.addEventListener("touchstart", aoApontar, true);
    return () => {
      window.removeEventListener("keydown", aoTeclar, true);
      window.removeEventListener("pointerdown", aoApontar, true);
      window.removeEventListener("touchstart", aoApontar, true);
    };
  }, []);

  return (
    <AppRouterCacheProvider options={{ nonce }}>
      <ThemeProvider
        theme={animacoes.hidratado && !animacoes.animacoesAtivas ? temaSemMovimento : tema}
        defaultMode="system"
        modeStorageKey="theme"
        disableTransitionOnChange
      >
        <CssBaseline enableColorScheme />
        <GlobalStyles styles={estilosGlobais} />
        <LocalizationProvider
          dateAdapter={AdapterDayjs}
          adapterLocale="pt-br"
          localeText={ptBR.components.MuiLocalizationProvider.defaultProps.localeText}
        >
          <ContextoAnimacoes.Provider value={animacoes}>
            {children}
            <CorDoTema />
          </ContextoAnimacoes.Provider>
        </LocalizationProvider>
      </ThemeProvider>
    </AppRouterCacheProvider>
  );
}
