"use client";

// Botões do sistema de design (ADR-113): pílulas de 44 ou 36 px e círculos só com ícone,
// com estado de carregamento e área de toque de 48 dp sem mudar o desenho.
import type { ButtonHTMLAttributes, MouseEvent, MouseEventHandler, ReactNode, Ref } from "react";
import NextLink from "next/link";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import type { SxProps, Theme } from "@mui/material/styles";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, raio, sombraCurta, tipo, transicaoCores } from "@/theme/sistema";
import { ESTILO_ALVO_TOQUE } from "./alvo-toque";

export type VarianteBotao = "principal" | "contorno" | "suave" | "texto" | "destrutivo";
export type TamanhoBotao = "pequeno" | "medio";

/** Sob o ponteiro, só o botão que responde muda de cor. */
const REALCE = "&:hover:not(:disabled, [aria-disabled='true'])";

function estiloVariante(variante: VarianteBotao) {
  switch (variante) {
    case "principal":
      return {
        bgcolor: cor.primaria,
        color: cor.naPrimaria,
        border: 0,
        boxShadow: sombraCurta,
        "@media (hover: hover)": {
          [REALCE]: {
            bgcolor: cor.primariaContainer,
            color: cor.naPrimariaContainer,
          },
        },
      };
    case "destrutivo":
      return {
        bgcolor: cor.falta,
        color: cor.naFalta,
        border: 0,
        boxShadow: sombraCurta,
        "@media (hover: hover)": {
          [REALCE]: { bgcolor: cor.erro, color: cor.naErro },
        },
      };
    case "texto":
      return {
        bgcolor: "transparent",
        color: cor.primaria,
        border: 0,
        px: 0,
        py: 0,
        "@media (hover: hover)": {
          [REALCE]: { textDecoration: "underline" },
        },
      };
    case "contorno":
      return {
        bgcolor: cor.fundoControle,
        color: cor.naSuperficie,
        border: `1px solid ${cor.contornoVariante}`,
        boxShadow: sombraCurta,
        "@media (hover: hover)": {
          [REALCE]: { bgcolor: cor.fundoControleRealce },
        },
        // Opção ligada de um grupo: o próprio aria-pressed muda o desenho.
        "&&[aria-pressed='true']": {
          bgcolor: cor.secundariaContainer,
          color: cor.naSecundariaContainer,
          borderColor: cor.primaria,
          "@media (forced-colors: active)": { borderColor: "Highlight" },
        },
      };
    case "suave":
      return {
        bgcolor: cor.fundoNeutro,
        color: cor.naSuperficie,
        border: 0,
        "@media (hover: hover)": {
          [REALCE]: { bgcolor: cor.fundoTrilha },
        },
      };
  }
}

const ESTILO_DESABILITADO = {
  "&:disabled, &[aria-disabled='true']": {
    bgcolor: cor.fundoNeutro,
    color: cor.contorno,
    borderColor: "transparent",
    cursor: "default",
    boxShadow: "none",
  },
} as const;

/** Botão de ícone desabilitado: mantém a superfície e esmaece só o glifo. */
const ESTILO_DESABILITADO_ICONE = {
  "&:disabled, &[aria-disabled='true']": {
    color: cor.contorno,
    cursor: "default",
    opacity: 0.6,
  },
} as const;

const ESTILO_FOCO = {
  "&:focus-visible": {
    outline: `${TOKENS_LAYOUT.controle.foco}px solid ${cor.primaria}`,
    outlineOffset: 2,
  },
  "@media (forced-colors: active)": {
    border: "1px solid ButtonText",
    "&:focus-visible": { outline: "3px solid Highlight" },
  },
} as const;

type Acao =
  | { href: string; target?: "_blank"; rel?: string; onClick?: never }
  | { href?: undefined; onClick?: MouseEventHandler<HTMLButtonElement> };

/** Atributos nativos de botão aceitos pelos dois componentes, além de sx e ref. */
type PropsComuns = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "type" | "onClick" | "color" | "children"
> & {
  sx?: SxProps<Theme>;
  type?: "button" | "submit" | "reset";
  ref?: Ref<HTMLButtonElement>;
  [atributo: `data-${string}`]: string | number | boolean | undefined;
};

export type BotaoProps = PropsComuns &
  Acao & {
    variante?: VarianteBotao;
    tamanho?: TamanhoBotao;
    carregando?: boolean;
    icone?: ReactNode;
    /** Ícone depois do rótulo, como a seta de avançar. */
    iconeFim?: ReactNode;
    /** Ocupa a largura do contêiner. */
    larguraTotal?: boolean;
    children?: ReactNode;
  };

/** Indicador de progresso do tamanho do ícone, na cor do rótulo. */
function Progresso() {
  return <CircularProgress size={16} thickness={5} color="inherit" aria-hidden="true" />;
}

/** Botão do sistema: principal, contornado, suave, de texto ou destrutivo tonal. */
export function Botao({
  variante = "contorno",
  tamanho = "medio",
  carregando = false,
  icone,
  iconeFim,
  larguraTotal = false,
  href,
  onClick,
  disabled,
  "aria-disabled": indisponivel,
  type = "button",
  sx,
  children,
  ref,
  ...props
}: BotaoProps) {
  // Ocupado ou indisponível, o botão ignora o toque sem perder o foco de quem o usou.
  const inerte = carregando || indisponivel === true;
  const usaLink = href !== undefined && !disabled && !inerte;
  const pequeno = tamanho === "pequeno";

  return (
    <Box
      component={usaLink ? NextLink : "button"}
      ref={ref}
      href={usaLink ? href : undefined}
      type={usaLink ? undefined : type}
      onClick={
        usaLink ? undefined : inerte ? (evento: MouseEvent) => evento.preventDefault() : onClick
      }
      disabled={usaLink ? undefined : disabled}
      aria-disabled={inerte || undefined}
      aria-busy={carregando || undefined}
      sx={[
        {
          display: larguraTotal ? "flex" : "inline-flex",
          boxSizing: "border-box",
          width: larguraTotal ? "100%" : undefined,
          minHeight: TOKENS_LAYOUT.controle[tamanho],
          alignItems: "center",
          justifyContent: "center",
          gap: pequeno ? "6px" : espaco.sm,
          px: pequeno ? "14px" : "19px",
          py: espaco.xs,
          borderRadius: raio.pilula,
          ...tipo.rotuloGrande,
          textAlign: "center",
          textDecoration: "none",
          cursor: "pointer",
          flexShrink: 0,
          // O rótulo só quebra quando não cabe na linha inteira.
          maxWidth: "100%",
          "& > .material-symbols-outlined": { flexShrink: 0, fontSize: pequeno ? 18 : 20 },
          ...transicaoCores,
          ...ESTILO_ALVO_TOQUE,
          ...estiloVariante(variante),
          ...ESTILO_DESABILITADO,
          ...ESTILO_FOCO,
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
      {...props}
    >
      {carregando ? <Progresso /> : icone}
      {children}
      {iconeFim}
    </Box>
  );
}

export type BotaoIconeProps = PropsComuns &
  Acao & {
    rotulo: string;
    icone: ReactNode;
    variante?: VarianteBotao;
    tamanho?: TamanhoBotao;
    carregando?: boolean;
    /** Encosta o botão na borda do campo ou da barra, compensando o recuo. */
    edge?: "start" | "end" | false;
    children?: ReactNode;
  };

/** No botão de ícone, a variante de texto usa a cor do glifo e um fundo sob o ponteiro. */
const ESTILO_ICONE_TEXTO = {
  bgcolor: "transparent",
  color: cor.naSuperficieVariante,
  border: 0,
  "@media (hover: hover)": {
    [REALCE]: { bgcolor: cor.fundoRealce, color: cor.naSuperficie },
  },
} as const;

/** Botão redondo só com ícone: 44 ou 36 px, rótulo acessível e área de toque de 48 dp. */
export function BotaoIcone({
  rotulo,
  icone,
  variante = "contorno",
  tamanho = "medio",
  carregando = false,
  edge = false,
  href,
  onClick,
  disabled,
  type = "button",
  sx,
  children,
  ref,
  ...props
}: BotaoIconeProps) {
  const desabilitado = disabled === true || carregando;
  const usaLink = href !== undefined && !desabilitado;
  const lado = TOKENS_LAYOUT.controle[tamanho];

  return (
    <Box
      component={usaLink ? NextLink : "button"}
      ref={ref}
      href={usaLink ? href : undefined}
      type={usaLink ? undefined : type}
      aria-label={rotulo}
      aria-busy={carregando || undefined}
      onClick={usaLink ? undefined : onClick}
      disabled={usaLink ? undefined : desabilitado}
      sx={[
        {
          display: "inline-flex",
          boxSizing: "border-box",
          alignItems: "center",
          justifyContent: "center",
          width: lado,
          height: lado,
          p: 0,
          borderRadius: raio.pilula,
          flexShrink: 0,
          cursor: "pointer",
          "& > .material-symbols-outlined": { fontSize: tamanho === "pequeno" ? 18 : 20 },
          ...transicaoCores,
          ...ESTILO_ALVO_TOQUE,
          ...(variante === "texto" ? ESTILO_ICONE_TEXTO : estiloVariante(variante)),
          ...(edge === "start" ? { ml: `-${espaco.xs}` } : {}),
          ...(edge === "end" ? { mr: `-${espaco.xs}` } : {}),
          ...ESTILO_DESABILITADO_ICONE,
          ...ESTILO_FOCO,
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
      {...props}
    >
      {carregando ? <Progresso /> : icone}
      {children}
    </Box>
  );
}
