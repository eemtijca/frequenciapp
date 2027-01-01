"use client";

// Barra do topo da casca: o nome da tela de um lado e as ações redondas do outro.
import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import { faixaDoConteudo, type LarguraConteudo } from "@/components/layout/layout-conteudo";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, tipo, truncar } from "@/theme/sistema";

/** Informa o fim do cabeçalho aos avisos, incluindo a área segura e linhas extras. */
export function medirCabecalhoParaAvisos(cabecalho: HTMLElement | null) {
  if (!cabecalho) return;
  const raiz = cabecalho.ownerDocument.documentElement;
  const propriedade = "--fim-cabecalho-aplicacao";
  const atualizar = () => {
    raiz.style.setProperty(propriedade, `${Math.ceil(cabecalho.getBoundingClientRect().bottom)}px`);
  };
  atualizar();
  const observador = new ResizeObserver(atualizar);
  observador.observe(cabecalho, { box: "border-box" });
  return () => {
    observador.disconnect();
    raiz.style.removeProperty(propriedade);
  };
}

interface Props {
  titulo: string;
  /** Largura e zoom do conteúdo: o nome da tela alinha com a borda dele. */
  largura: LarguraConteudo;
  zoom: number;
  /** Botão antes do nome da tela: volta para a folha Mais ou, no lugar dela, abre o menu lateral. */
  voltar?: ReactNode;
  /** Ações da direita, que não saem na impressão. */
  children: ReactNode;
}

export function BarraTopo({ titulo, largura, zoom, voltar, children }: Props) {
  return (
    <Box
      ref={medirCabecalhoParaAvisos}
      component="header"
      sx={{
        position: "relative",
        zIndex: 20,
        flexShrink: 0,
        overflow: "hidden",
        bgcolor: cor.fundoPagina,
        // A mesma calha de rolagem do conteúdo, que tem barra de rolagem visível no computador.
        "@media (min-width:1024px)": { scrollbarGutter: "stable" },
      }}
    >
      <Box
        sx={{
          ...faixaDoConteudo(largura, zoom),
          display: "flex",
          alignItems: "center",
          gap: espaco.sm,
          height: { xs: TOKENS_LAYOUT.barra.celular, lg: TOKENS_LAYOUT.barra.desktop },
          pt: { lg: espaco.sm },
        }}
      >
        {voltar}
        <Box
          component="p"
          sx={{
            flex: "1 1 0",
            minWidth: 0,
            m: 0,
            ...tipo.mancheteMedia,
            fontSize: { xs: "clamp(18px, 5.6vw, 22px)", lg: tipo.mancheteGrande.fontSize },
            lineHeight: { lg: tipo.mancheteGrande.lineHeight },
            fontWeight: 700,
            color: cor.naSuperficie,
            ...truncar,
          }}
        >
          {titulo}
        </Box>
        <Box
          data-imprimir-ocultar=""
          sx={{ display: "flex", alignItems: "center", gap: espaco.sm, flexShrink: 0 }}
        >
          {children}
        </Box>
      </Box>
    </Box>
  );
}
