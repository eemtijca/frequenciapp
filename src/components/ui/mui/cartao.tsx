// Cartão do Material UI, superfície única de cada bloco de conteúdo, e a faixa de cabeçalho dele.
import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import Card, { type CardProps } from "@mui/material/Card";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, tabular, tipo } from "@/theme/sistema";

export type CartaoProps = Omit<CardProps, "elevation" | "raised" | "className">;

/** Superfície única de conteúdo, sem sombra e com a medida do tema. */
export function Cartao({ sx, ...props }: CartaoProps) {
  return (
    <Card
      elevation={0}
      {...props}
      sx={[
        (theme) => ({
          // A faixa muda só a variável: um `padding` do consumidor continua valendo em qualquer largura.
          "--cartao-padding": `${TOKENS_LAYOUT.cartao.paddingCelular}px`,
          [theme.breakpoints.up("sm")]: { "--cartao-padding": `${TOKENS_LAYOUT.cartao.padding}px` },
          padding: "var(--cartao-padding)",
          borderRadius: `${TOKENS_LAYOUT.cartao.raio}px`,
          boxShadow: "none",
          backgroundImage: "none",
          border: `1px solid ${theme.vars.palette.divider}`,
        }),
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    />
  );
}

interface CartaoCabecalhoProps {
  titulo: ReactNode;
  nivel?: "h2" | "h3";
  /** Segunda linha, menor. */
  detalhe?: ReactNode;
  /** Contagem ou botão à direita do título. */
  children?: ReactNode;
}

/** Faixa do topo, em um cartão com `p: 0`: título à esquerda, ação à direita e um fio embaixo. */
export function CartaoCabecalho({
  titulo,
  nivel: Nivel = "h2",
  detalhe,
  children,
}: CartaoCabecalhoProps) {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: espaco.md,
        px: "var(--cartao-padding)",
        py: "14px",
        borderBottom: `1px solid ${cor.contornoVariante}`,
        ...tipo.corpoMedio,
        ...tabular,
        color: cor.naSuperficieVariante,
      }}
    >
      <Box sx={{ flex: "1 1 0", minWidth: 0, display: "grid", gap: "2px" }}>
        <Box component={Nivel} sx={{ ...tipo.tituloGrande, color: cor.naSuperficie }}>
          {titulo}
        </Box>
        {detalhe && <span>{detalhe}</span>}
      </Box>
      {children}
    </Box>
  );
}
