"use client";

// Ícone em fonte Material Symbols outlined: glifo por nome, tamanho fixo sem CLS e eixos variáveis.
import "material-symbols/outlined.css";
import Box from "@mui/material/Box";
import type { SxProps, Theme } from "@mui/material/styles";
import type { CSSProperties, MouseEventHandler, ReactNode, Ref } from "react";

export interface SimboloProps {
  /** Nome do glifo em snake_case (ex.: "calendar_month"). */
  nome: string;
  /** Tamanho da caixa do ícone em px (ou unidade CSS); padrão é a classe da fonte, 24px. */
  tamanho?: number | string;
  /** Eixo FILL 1, para o estado preenchido do item ativo. */
  preenchido?: boolean;
  /** Eixo wght da fonte variável: 600 acompanha títulos e rótulos; 400, o corpo. */
  peso?: number;
  /** Rótulo acessível; sem ele o ícone é decorativo e sai da árvore de acessibilidade. */
  rotulo?: string;
  className?: string;
  sx?: SxProps<Theme>;
  style?: CSSProperties;
  onClick?: MouseEventHandler<HTMLElement>;
  ref?: Ref<HTMLElement>;
  children?: ReactNode;
}

const TAMANHOS_SLOT = { small: 18, medium: undefined, large: 32, inherit: "1em" } as const;

export interface IconeSimboloProps {
  fontSize?: "small" | "medium" | "large" | "inherit" | number | string;
  color?:
    | "inherit"
    | "action"
    | "disabled"
    | "primary"
    | "secondary"
    | "error"
    | "info"
    | "success"
    | "warning"
    | string;
  className?: string;
  sx?: SxProps<Theme>;
  style?: CSSProperties;
  onClick?: MouseEventHandler<HTMLElement>;
  titleAccess?: string;
  "aria-hidden"?: boolean | "true" | "false";
  ref?: Ref<HTMLElement>;
}

/** Componente de ícone no contrato dos slots, para mapas de ícones tipados. */
export type ComponenteSimbolo = (props: IconeSimboloProps) => ReactNode;

function corDoSlot(cor: string | undefined): string | undefined {
  if (!cor || cor === "inherit") return undefined;
  const mapa: Record<string, string> = {
    primary: "primary.main",
    secondary: "secondary.main",
    error: "error.main",
    info: "info.main",
    success: "success.main",
    warning: "warning.main",
    action: "action.active",
    disabled: "text.disabled",
  };
  return mapa[cor] ?? cor;
}

/**
 * Glifo da fonte de símbolos. Decorativo por padrão; com `rotulo`, vira imagem nomeada.
 * A caixa tem 1em fixo, então a fonte ainda carregando não desloca o layout (CLS zero).
 */
export function Simbolo({
  nome,
  tamanho,
  preenchido = false,
  peso = 400,
  rotulo,
  className,
  sx,
  style,
  onClick,
  ref,
}: SimboloProps) {
  // Tamanho óptico fixo em 24: o desenho do glifo é o mesmo em qualquer tamanho de caixa.
  const opsz = 24;
  const rotuloLimpo = rotulo?.trim();
  return (
    <Box
      ref={ref}
      component="span"
      className={`material-symbols-outlined${className ? ` ${className}` : ""}`}
      data-simbolo={nome}
      aria-hidden={rotuloLimpo ? undefined : true}
      role={rotuloLimpo ? "img" : undefined}
      aria-label={rotuloLimpo}
      onClick={onClick}
      sx={[
        {
          // O glifo entra pelo pseudo-elemento para não vazar o nome da ligadura como
          // texto do DOM em alertas, botões e cópias.
          "&::before": { content: JSON.stringify(nome) },
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
      style={{
        fontSize: tamanho,
        width: "1em",
        height: "1em",
        overflow: "hidden",
        lineHeight: 1,
        userSelect: "none",
        transition: "font-variation-settings 120ms ease-out",
        fontVariationSettings: `'FILL' ${preenchido ? 1 : 0}, 'wght' ${peso}, 'GRAD' 0, 'opsz' ${opsz}`,
        ...style,
      }}
    />
  );
}

/**
 * Fábrica de componentes no contrato de ícone do MUI, para mapas de ícones e slots
 * (`IconComponent`, `clearIcon`, ícones de DatePicker) sem importar o pacote de ícones do MUI.
 */
export function iconeSimbolo(
  nome: string,
  opcoes?: { preenchido?: boolean; peso?: number },
): (props: IconeSimboloProps) => ReactNode {
  function IconeSimbolo({
    fontSize,
    color,
    titleAccess,
    sx,
    style,
    className,
    onClick,
    ref,
    ...resto
  }: IconeSimboloProps) {
    void resto;
    const tamanho =
      typeof fontSize === "number" || (typeof fontSize === "string" && !(fontSize in TAMANHOS_SLOT))
        ? fontSize
        : fontSize
          ? TAMANHOS_SLOT[fontSize as keyof typeof TAMANHOS_SLOT]
          : undefined;
    const cor = corDoSlot(color);
    return (
      <Simbolo
        ref={ref}
        nome={nome}
        tamanho={tamanho}
        preenchido={opcoes?.preenchido}
        peso={opcoes?.peso}
        rotulo={titleAccess}
        className={className}
        onClick={onClick}
        sx={cor ? ([{ color: cor }, ...(sx ? [sx] : [])] as SxProps<Theme>) : sx}
        style={style}
      />
    );
  }
  IconeSimbolo.displayName = `Simbolo(${nome})`;
  return IconeSimbolo;
}

/** Elemento de ícone para slots do MUI que esperam nó (`clearIcon`, `popupIcon`), não componente. */
export function elementoSimbolo(
  nome: string,
  opcoes?: { tamanho?: number | string; preenchido?: boolean; peso?: number },
): ReactNode {
  return (
    <Simbolo
      nome={nome}
      tamanho={opcoes?.tamanho}
      preenchido={opcoes?.preenchido}
      peso={opcoes?.peso}
    />
  );
}
