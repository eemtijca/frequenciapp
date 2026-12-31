"use client";

// Barra fixa de salvar: a situação de um lado e as ações do momento do outro.
import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import { faixaDoConteudo, type LarguraConteudo } from "@/components/layout/layout-conteudo";
import { publicarAltura } from "@/lib/publicar-altura";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, tabular, tipo } from "@/theme/sistema";

/** Os avisos flutuantes e o foco da tela ficam acima desta altura. */
function publicarAlturaDaBarra(barra: HTMLElement | null) {
  if (!barra) return;
  return publicarAltura(barra, "--altura-barra-salvar", () => {
    // A barra que acabou de surgir não cobre o controle em uso.
    const foco = document.activeElement;
    if (foco && !barra.contains(foco) && barra.parentElement?.contains(foco)) {
      foco.scrollIntoView({ block: "nearest" });
    }
  });
}

interface Props {
  rotulo?: string;
  /** A mesma largura do conteúdo, para as bordas alinharem. */
  largura: LarguraConteudo;
  situacao: ReactNode;
  children: ReactNode;
}

/** Vai no fim de uma coluna flexível que ocupa a tela, depois do `LayoutConteudo`. */
export function BarraSalvamento({
  rotulo = "Barra de salvamento",
  largura,
  situacao,
  children,
}: Props) {
  return (
    <Box
      component="footer"
      ref={publicarAlturaDaBarra}
      role="region"
      aria-label={rotulo}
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
          ...faixaDoConteudo(largura),
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "10px",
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
