"use client";

// Barra fixa da Chamada: a situação de um lado e as ações do momento do outro.
import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import { ESPACAMENTO_LATERAL_CONTEUDO } from "@/components/layout/layout-conteudo";
import { publicarAltura } from "@/lib/publicar-altura";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, tabular, tipo } from "@/theme/sistema";

/** Os avisos flutuantes e o foco da lista ficam acima desta altura. */
const publicarAlturaDaBarra = (barra: HTMLElement | null) =>
  barra ? publicarAltura(barra, "--altura-barra-chamada") : undefined;

export function BarraSalvamento({
  situacao,
  children,
}: {
  situacao: ReactNode;
  children: ReactNode;
}) {
  return (
    <Box
      component="footer"
      role="region"
      ref={publicarAlturaDaBarra}
      aria-label="Barra de salvamento"
      sx={{
        position: "sticky",
        // No celular, encosta na navegação inferior, que flutua sobre a tela.
        bottom: { xs: `calc(${TOKENS_LAYOUT.barra.inferior}px / var(--zoom-tela, 1))`, lg: 0 },
        zIndex: 4,
        mt: "auto",
        borderTop: `1px solid ${cor.contornoVariante}`,
        bgcolor: cor.fundoCartao,
      }}
    >
      <Box
        sx={{
          boxSizing: "border-box",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "10px",
          maxWidth: TOKENS_LAYOUT.largura.gestao,
          mx: "auto",
          px: ESPACAMENTO_LATERAL_CONTEUDO,
          py: "10px",
        }}
      >
        <Box
          component="p"
          aria-live="polite"
          sx={{
            // Sem espaço para uma palavra ao lado dos botões, a situação sobe para a sua linha.
            flex: "1 1 72px",
            minWidth: 0,
            m: 0,
            overflowWrap: "anywhere",
            ...tipo.corpoMedio,
            ...tabular,
            fontWeight: 500,
            color: cor.naSuperficieVariante,
          }}
        >
          {situacao}
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: "10px", ml: "auto" }}>
          {children}
        </Box>
      </Box>
    </Box>
  );
}
