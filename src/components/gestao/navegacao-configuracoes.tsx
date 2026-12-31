// Faixa rolável com as seções de Configurações, no celular.
import { useLayoutEffect, useRef } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import {
  CATEGORIAS_CONFIGURACOES,
  type DestinoConfiguracoes,
} from "@/components/gestao/destinos-gestao";
import { ESPACAMENTO_LATERAL_CONTEUDO } from "@/components/layout/layout-conteudo";
import { ESTILO_ALVO_TOQUE } from "@/components/ui/mui/alvo-toque";
import { cor, espaco, raio, tipo, transicaoCores } from "@/theme/sistema";

/** Revela a opção e sua margem de foco rolando só a faixa, nunca o documento. */
function revelarGuiaDeConfiguracoes(faixa: HTMLElement, guia: HTMLElement) {
  if (!faixa.clientWidth || faixa.scrollWidth <= faixa.clientWidth) return;

  const area = faixa.getBoundingClientRect();
  const destino = guia.getBoundingClientRect();
  const margemFoco = 4;
  if (destino.left < area.left + margemFoco) {
    faixa.scrollLeft += Math.floor(destino.left - area.left - margemFoco);
  } else if (destino.right > area.right - margemFoco) {
    faixa.scrollLeft += Math.ceil(destino.right - area.right + margemFoco);
  }
}

/** Atalhos roláveis para as mesmas seções que o menu lateral oferece no desktop. */
export function NavegacaoConfiguracoesMovel({
  atual,
  onEscolher,
}: {
  atual: DestinoConfiguracoes;
  onEscolher: (destino: DestinoConfiguracoes) => void;
}) {
  const navegacaoRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const navegacao = navegacaoRef.current;
    const ativo = navegacao?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!navegacao || !ativo) return;

    const revelarAtivo = () => revelarGuiaDeConfiguracoes(navegacao, ativo);

    revelarAtivo();
    const observador = new ResizeObserver(revelarAtivo);
    observador.observe(navegacao);
    observador.observe(ativo);
    return () => observador.disconnect();
  }, [atual]);

  const secoes = CATEGORIAS_CONFIGURACOES.flatMap<{ valor: DestinoConfiguracoes; rotulo: string }>(
    (categoria) => ("secoes" in categoria ? [...categoria.secoes] : [categoria]),
  );
  return (
    <Box
      ref={navegacaoRef}
      component="nav"
      aria-label="Seções de configurações"
      data-imprimir-ocultar=""
      sx={{
        display: { xs: "flex", lg: "none" },
        flexShrink: 0,
        overflowX: "auto",
        overscrollBehaviorX: "contain",
        scrollbarWidth: "thin",
        alignItems: "center",
        gap: espaco.xs,
        px: ESPACAMENTO_LATERAL_CONTEUDO,
        // A rolagem corta o que passa da faixa: estes 48 px guardam a área de toque inteira.
        py: "10px",
      }}
    >
      {secoes.map(({ valor, rotulo }) => (
        <ButtonBase
          key={valor}
          type="button"
          aria-current={valor === atual ? "page" : undefined}
          onFocus={(evento) => {
            const faixa = navegacaoRef.current;
            if (faixa && evento.currentTarget.matches(":focus-visible")) {
              revelarGuiaDeConfiguracoes(faixa, evento.currentTarget);
            }
          }}
          onClick={() => onEscolher(valor)}
          sx={{
            ...tipo.rotuloMedio,
            ...ESTILO_ALVO_TOQUE,
            flexShrink: 0,
            px: espaco.md,
            py: "6px",
            borderRadius: raio.pilula,
            bgcolor: valor === atual ? cor.primaria : cor.container,
            color: valor === atual ? cor.naPrimaria : cor.naSuperficieVariante,
            ...transicaoCores,
            "&:focus-visible": { outlineOffset: "2px" },
            "@media (forced-colors: active)": {
              border: "1px solid ButtonText",
              ...(valor === atual ? { borderColor: "Highlight", borderWidth: 2 } : {}),
            },
          }}
        >
          {valor === "geral" ? "Escola" : rotulo}
        </ButtonBase>
      ))}
    </Box>
  );
}
