"use client";

// Botões do sistema de design: principal, contornado, de texto e destrutivo, em três
// tamanhos, com estado de carregamento e área de toque de 48 dp sem mudar o desenho.
import type {
  ButtonHTMLAttributes,
  CSSProperties,
  MouseEvent,
  MouseEventHandler,
  ReactNode,
  Ref,
} from "react";
import NextLink from "next/link";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import type { SxProps, Theme } from "@mui/material/styles";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, raio, tipo, transicaoCores } from "@/theme/sistema";
import { ESTILO_ALVO_TOQUE } from "./alvo-toque";

export type VarianteBotao =
  | "principal"
  | "neutro"
  | "primario"
  | "secundario"
  | "contorno"
  | "texto"
  | "destrutivo"
  | "perigo";
export type TamanhoBotao = "pequeno" | "medio" | "grande";

/** Variantes visuais: as legadas convergem para o contornado do sistema. */
type Visual = "principal" | "contornado" | "texto" | "destrutivo" | "perigo";

const VISUAL: Record<VarianteBotao, Visual> = {
  principal: "principal",
  secundario: "principal",
  neutro: "contornado",
  primario: "contornado",
  contorno: "contornado",
  texto: "texto",
  destrutivo: "destrutivo",
  perigo: "perigo",
};

const TAMANHO: Record<TamanhoBotao, { px: string; py: string; gap: string; tipo: CSSProperties }> =
  {
    grande: { px: "20px", py: espaco.sm, gap: espaco.sm, tipo: tipo.rotuloGrande },
    medio: { px: espaco.lg, py: espaco.sm, gap: espaco.sm, tipo: tipo.rotuloMedio },
    pequeno: { px: espaco.md, py: espaco.xs, gap: espaco.xs, tipo: tipo.rotuloPequeno },
  };

/** Sob o ponteiro, só o botão que responde muda de cor. */
const REALCE = "&:hover:not(:disabled, [aria-disabled='true'])";

function estiloVisual(visual: Visual) {
  switch (visual) {
    case "principal":
      return {
        bgcolor: cor.primaria,
        color: cor.naPrimaria,
        border: 0,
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
        "@media (hover: hover)": {
          [REALCE]: { bgcolor: cor.erro, color: cor.naErro },
        },
      };
    case "perigo":
      return {
        bgcolor: "transparent",
        color: cor.erro,
        border: 0,
        "@media (hover: hover)": {
          [REALCE]: { bgcolor: cor.erroContainer },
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
    case "contornado":
    default:
      return {
        bgcolor: cor.fundoControle,
        color: cor.naSuperficie,
        border: `1px solid ${cor.contornoVariante}`,
        "@media (hover: hover)": {
          [REALCE]: { bgcolor: cor.fundoControleRealce },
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
    outline: `${TOKENS_LAYOUT.campo.foco}px solid ${cor.primaria}`,
    outlineOffset: 2,
  },
  "@media (forced-colors: active)": {
    border: "1px solid ButtonText",
    "&:focus-visible": { outline: "3px solid Highlight" },
  },
} as const;

type Acao =
  | { href: string; onClick?: never }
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
    /** Sinônimo de `larguraTotal`, mantido para as chamadas existentes. */
    fullWidth?: boolean;
    children?: ReactNode;
  };

/** Indicador de progresso do tamanho do ícone, na cor do rótulo. */
function Progresso({ tamanho }: { tamanho: number }) {
  return <CircularProgress size={tamanho} thickness={5} color="inherit" aria-hidden="true" />;
}

/** Botão do sistema: principal, contornado, de texto, destrutivo tonal ou de perigo. */
export function Botao({
  variante = "neutro",
  tamanho = "medio",
  carregando = false,
  icone,
  iconeFim,
  larguraTotal: larguraPedida = false,
  fullWidth = false,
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
  const larguraTotal = larguraPedida || fullWidth;
  // Ocupado ou indisponível, o botão ignora o toque sem perder o foco de quem o usou.
  const inerte = carregando || indisponivel === true;
  const usaLink = href !== undefined && !disabled && !inerte;
  const visual = VISUAL[variante];
  const medida = TAMANHO[tamanho];
  const tamanhoIcone = tamanho === "pequeno" ? 14 : 15;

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
          minHeight: TOKENS_LAYOUT.botao[tamanho],
          alignItems: "center",
          justifyContent: "center",
          gap: medida.gap,
          px: medida.px,
          py: medida.py,
          borderRadius: raio.padrao,
          ...medida.tipo,
          textAlign: "center",
          textDecoration: "none",
          whiteSpace: "nowrap",
          cursor: "pointer",
          flexShrink: 0,
          ...transicaoCores,
          ...ESTILO_ALVO_TOQUE,
          ...estiloVisual(visual),
          ...ESTILO_DESABILITADO,
          ...ESTILO_FOCO,
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
      {...props}
    >
      {carregando ? <Progresso tamanho={tamanhoIcone} /> : icone}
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
    /** Sobre cartão, o fundo do contornado acompanha o controle do cartão no escuro. */
    sobreCartao?: boolean;
    /** Ponto de aviso no canto superior direito, como o das notificações. */
    ponto?: boolean;
    /** Encosta o botão na borda do campo ou da barra, compensando o recuo. */
    edge?: "start" | "end" | false;
    children?: ReactNode;
  };

function estiloIcone(variante: VarianteBotao, sobreCartao: boolean) {
  switch (variante) {
    case "principal":
    case "secundario":
      return estiloVisual("principal");
    case "destrutivo":
      return estiloVisual("destrutivo");
    case "perigo":
      return estiloVisual("perigo");
    case "texto":
      return {
        bgcolor: "transparent",
        color: cor.naSuperficieVariante,
        border: 0,
        "@media (hover: hover)": {
          [REALCE]: { bgcolor: cor.fundoRealce, color: cor.naSuperficie },
        },
      };
    case "neutro":
    case "primario":
      return {
        bgcolor: cor.fundoControle,
        color: cor.naSuperficie,
        border: 0,
        "@media (hover: hover)": {
          [REALCE]: { bgcolor: cor.fundoControleRealce },
        },
      };
    case "contorno":
    default:
      return {
        bgcolor: sobreCartao ? cor.fundoControle : cor.fundoCartao,
        color: cor.naSuperficie,
        border: `1px solid ${cor.contornoVariante}`,
        "@media (hover: hover)": {
          [REALCE]: { bgcolor: cor.fundoControleRealce },
        },
      };
  }
}

/** Botão só com ícone: 36 ou 40 px, raio de 8, rótulo acessível e área de toque de 48 dp. */
export function BotaoIcone({
  rotulo,
  icone,
  variante = "contorno",
  tamanho = "medio",
  carregando = false,
  sobreCartao = false,
  ponto = false,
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
  const lado = tamanho === "pequeno" ? TOKENS_LAYOUT.botao.pequeno : TOKENS_LAYOUT.botao.medio;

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
          borderRadius: raio.padrao,
          flexShrink: 0,
          cursor: "pointer",
          ...transicaoCores,
          ...ESTILO_ALVO_TOQUE,
          ...estiloIcone(variante, sobreCartao),
          ...(edge === "start" ? { ml: `-${espaco.xs}` } : {}),
          ...(edge === "end" ? { mr: `-${espaco.xs}` } : {}),
          ...ESTILO_DESABILITADO_ICONE,
          ...ESTILO_FOCO,
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
      {...props}
    >
      {carregando ? <Progresso tamanho={16} /> : icone}
      {ponto ? (
        <Box
          component="span"
          aria-hidden="true"
          sx={{
            position: "absolute",
            top: "6px",
            right: "6px",
            width: 8,
            height: 8,
            borderRadius: raio.pilula,
            bgcolor: cor.primaria,
          }}
        />
      ) : null}
      {children}
    </Box>
  );
}
