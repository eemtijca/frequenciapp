// Trilho de pílulas das abas e das preferências: fundo neutro com a opção ligada em relevo.
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, noEscuro, sombraCurta, tipo, transicaoCores } from "@/theme/sistema";
import { ESTILO_ALVO_TOQUE } from "./alvo-toque";

const RECUO = 4;

/** Opções de larguras iguais. A de nome longo cresce, e a que não couber desce de linha. */
export const ESTILO_TRILHO = {
  display: "flex",
  flexWrap: "wrap",
  p: `${RECUO}px`,
  borderRadius: `${TOKENS_LAYOUT.controle.raio}px`,
  backgroundColor: cor.fundoNeutro,
} as const;

/** A opção ligada sobe do trilho; o fio garante o contraste de 3:1 nos dois esquemas. */
export function estiloOpcaoDoTrilho(ligada: boolean) {
  return {
    ...ESTILO_ALVO_TOQUE,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: espaco.sm,
    flex: "1 1 0",
    minWidth: "max-content",
    minHeight: TOKENS_LAYOUT.controle.pequeno,
    px: espaco.xs,
    border: "1px solid transparent",
    // O raio de dentro acompanha a curva do trilho a uma distância igual ao recuo.
    borderRadius: `${TOKENS_LAYOUT.controle.raio - RECUO}px`,
    color: cor.naSuperficieVariante,
    ...tipo.rotuloGrande,
    ...transicaoCores,
    "@media (hover: hover)": { "&:hover": { color: cor.naSuperficie } },
    ...(ligada && {
      color: cor.naSuperficie,
      backgroundColor: cor.fundoControle,
      borderColor: cor.contorno,
      boxShadow: sombraCurta,
      [noEscuro]: { backgroundColor: cor.contornoVariante },
      "@media (forced-colors: active)": { borderColor: "Highlight", forcedColorAdjust: "none" },
    }),
  };
}
