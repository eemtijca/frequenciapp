"use client";

// Menu lateral no celular, para quem o escolhe no lugar da barra inferior: o botão da barra do
// topo e a janela que ele abre.
import Box from "@mui/material/Box";
import { ESPACAMENTO_LATERAL_CONTEUDO } from "@/components/layout/layout-conteudo";
import { ConteudoDoMenu, type PropsDoMenu } from "@/components/layout/menu-lateral";
import { BotaoIcone } from "@/components/ui/mui/botao";
import type { OpcoesDialogoNativo } from "@/components/ui/mui/dialogo-nativo";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { SuperficieModal } from "@/components/ui/mui/superficie-modal";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { COM_MENU_LATERAL } from "@/theme/preferencia-navegacao";
import { cor, espaco, familia, movimento, raio, tipo, truncar } from "@/theme/sistema";

interface PropsDoBotao {
  aberto: boolean;
  /** Há alterações não salvas em alguma tela. */
  pendente: boolean;
  onAbrir: (botao: HTMLButtonElement) => void;
}

export function BotaoDoMenu({ aberto, pendente, onAbrir }: PropsDoBotao) {
  return (
    <BotaoIcone
      rotulo={pendente ? "Abrir menu, alterações não salvas" : "Abrir menu"}
      icone={<Simbolo nome="menu" />}
      aria-haspopup="dialog"
      aria-expanded={aberto}
      data-imprimir-ocultar=""
      onClick={(evento) => onAbrir(evento.currentTarget)}
      sx={{
        display: "none",
        [COM_MENU_LATERAL]: { display: { xs: "inline-flex", lg: "none" } },
      }}
    >
      {pendente && (
        <Box
          component="span"
          aria-hidden="true"
          sx={{
            position: "absolute",
            top: 0,
            right: 0,
            width: 8,
            height: 8,
            borderRadius: raio.pilula,
            bgcolor: cor.erro,
            boxShadow: `0 0 0 2px ${cor.fundoPagina}`,
            "@media (forced-colors: active)": { bgcolor: "CanvasText" },
          }}
        />
      )}
    </BotaoIcone>
  );
}

type PropsDaJanela = PropsDoMenu & Pick<OpcoesDialogoNativo, "aberto" | "onFechar" | "onFechado">;

/** Começa sempre pelos destinos principais, em qualquer tela. */
export function MenuDoCelular({ aberto, onFechar, onFechado, ...menu }: PropsDaJanela) {
  return (
    <SuperficieModal
      rotulo="Menu"
      aberto={aberto}
      onFechar={onFechar}
      onFechado={onFechado}
      devolverFoco={false}
      sx={{
        boxSizing: "border-box",
        width: `calc(min(${TOKENS_LAYOUT.gavetaCelular}px, 84vw) + env(safe-area-inset-left, 0px))`,
        height: "100%",
        maxHeight: "none",
        pt: "env(safe-area-inset-top, 0px)",
        pb: "env(safe-area-inset-bottom, 0px)",
        pl: "env(safe-area-inset-left, 0px)",
        borderWidth: "0 1px 0 0",
        borderRadius: `0 ${raio.xl} ${raio.xl} 0`,
        "&[open]": { margin: 0 },
        // Desliza da borda esquerda na entrada e de volta a ela na saída, sem esmaecer.
        opacity: 1,
        translate: aberto ? "none" : "-100% 0",
        transition: `translate ${movimento.saida.duracao} ${movimento.saida.curva}`,
        "@keyframes abrir-menu": { from: { translate: "-100% 0" } },
        animation: `abrir-menu ${movimento.entrada.duracao} ${movimento.entrada.curva}`,
      }}
    >
      {/* A mesma altura e a mesma margem da barra do topo: fechar fica onde estava o abrir. */}
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: espaco.sm,
          flexShrink: 0,
          height: TOKENS_LAYOUT.barra.celular,
          px: ESPACAMENTO_LATERAL_CONTEUDO,
        }}
      >
        <BotaoIcone rotulo="Fechar menu" icone={<Simbolo nome="close" />} onClick={onFechar} />
        <Box
          component="span"
          sx={{
            minWidth: 0,
            ...tipo.tituloGrande,
            fontFamily: familia.display,
            color: cor.naSuperficie,
            ...truncar,
          }}
        >
          FrequenciApp
        </Box>
      </Box>
      <ConteudoDoMenu {...menu} />
    </SuperficieModal>
  );
}
