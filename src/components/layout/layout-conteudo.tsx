"use client";

// Área de conteúdo centralizada com as larguras de leitura, gestão e exceção.
import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import { TOKENS_LAYOUT } from "@/theme/layout";

export type LarguraConteudo = "leitura" | "gestao" | "larga";

export const LARGURAS_CONTEUDO = {
  leitura: TOKENS_LAYOUT.largura.leitura,
  gestao: TOKENS_LAYOUT.largura.gestao,
  larga: TOKENS_LAYOUT.largura.excepcional,
} as const satisfies Record<LarguraConteudo, number>;

export const ESPACAMENTO_LATERAL_CONTEUDO = { xs: 2, sm: 3, lg: 4 } as const;

/** Coluna que ocupa a tela inteira: com pouco conteúdo, a barra de salvar continua no fim dela. */
export const COLUNA_DA_TELA = {
  display: "flex",
  flexDirection: "column",
  flex: "1 0 auto",
  minWidth: 0,
} as const;

/** Largura e margens do conteúdo; as barras fixas a repetem para as bordas alinharem. */
export function faixaDoConteudo(largura: LarguraConteudo, zoom = 100) {
  return {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: (LARGURAS_CONTEUDO[largura] * zoom) / 100,
    mx: "auto",
    px: ESPACAMENTO_LATERAL_CONTEUDO,
  } as const;
}

interface LayoutConteudoProps {
  children: ReactNode;
  largura?: LarguraConteudo;
  /** Abaixo da barra do topo, que já tem o nome da tela, o conteúdo começa logo em seguida. */
  sobBarra?: boolean;
}

export function LayoutConteudo({
  children,
  largura = "gestao",
  sobBarra = false,
}: LayoutConteudoProps) {
  return (
    <Box
      sx={{
        ...faixaDoConteudo(largura),
        pt: sobBarra ? { xs: "4px", lg: "8px" } : ESPACAMENTO_LATERAL_CONTEUDO,
        pb: ESPACAMENTO_LATERAL_CONTEUDO,
      }}
    >
      {children}
    </Box>
  );
}
