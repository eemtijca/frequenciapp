"use client";

// Superfície modal nativa, com espaço independente para conteúdo e portais.
import { useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";
import Box from "@mui/material/Box";
import type { SxProps, Theme } from "@mui/material/styles";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, movimento, noEscuro, raio, sombraSoNoClaro } from "@/theme/sistema";
import { useAceitaToque } from "./aceita-toque";
import { useDialogoNativo, type OpcoesDialogoNativo } from "./dialogo-nativo";

interface Props extends OpcoesDialogoNativo {
  children: ReactNode;
  id?: string;
  posicionar?: (dialogo: HTMLDialogElement) => void;
  rotuloId?: string;
  descricaoId?: string;
  rotulo?: string;
  alerta?: boolean;
  ocupado?: boolean;
  fecharNoVeu?: boolean;
  /** No celular, ocupa a tela inteira, como nos formulários longos. */
  telaCheiaNoCelular?: boolean;
  sx?: SxProps<Theme>;
}

export function SuperficieModal({
  children,
  id,
  posicionar,
  rotuloId,
  descricaoId,
  rotulo,
  alerta = false,
  ocupado = false,
  fecharNoVeu = true,
  telaCheiaNoCelular = false,
  sx,
  ...opcoes
}: Props) {
  const { ref, montado, visivel, animado, aoTeclar } = useDialogoNativo(opcoes);
  const inicioFora = useRef(false);
  const aberto = opcoes.aberto;
  const aceitaToque = useAceitaToque(aberto);
  useLayoutEffect(() => {
    const dialogo = ref.current;
    if (!aberto || !posicionar || !dialogo) return;
    const atualizar = () => posicionar(dialogo);
    atualizar();
    const observador = new ResizeObserver(atualizar);
    observador.observe(dialogo);
    window.addEventListener("resize", atualizar);
    return () => {
      observador.disconnect();
      window.removeEventListener("resize", atualizar);
    };
  }, [aberto, posicionar, ref]);
  if (!montado) return null;

  const fase = visivel ? movimento.entrada : movimento.saida;
  const duracao = animado ? fase.duracao : "0ms";
  return (
    <Box
      component="dialog"
      ref={ref}
      id={id}
      data-superficie-modal=""
      role={alerta ? "alertdialog" : undefined}
      aria-modal="true"
      aria-labelledby={rotuloId}
      aria-describedby={descricaoId}
      aria-label={rotuloId ? undefined : rotulo}
      aria-busy={ocupado || undefined}
      closedby={ocupado ? "none" : "closerequest"}
      onKeyDown={aoTeclar}
      onPointerDown={(evento) => {
        inicioFora.current = evento.target === evento.currentTarget;
      }}
      onClick={(evento) => {
        const fora = inicioFora.current && evento.target === evento.currentTarget;
        inicioFora.current = false;
        if (fora && fecharNoVeu && !ocupado && opcoes.aberto) opcoes.onFechar();
      }}
      sx={[
        {
          position: "fixed",
          inset: 0,
          p: 0,
          width: "calc(100% - 24px)",
          maxWidth: `${TOKENS_LAYOUT.dialogo.larguraMaxima}px`,
          // Com inset 0, "auto" esticaria o diálogo até a altura da janela; o conteúdo define a altura.
          height: "fit-content",
          maxHeight: "calc(100dvh - 48px)",
          border: `1px solid ${cor.contornoVariante}`,
          borderRadius: raio.xl,
          bgcolor: cor.fundoCartao,
          color: cor.naSuperficie,
          opacity: visivel ? 1 : 0,
          pointerEvents: aceitaToque ? undefined : "none",
          overflow: "visible",
          transition: `opacity ${duracao} ${fase.curva}`,
          ...sombraSoNoClaro,
          "&[open]": {
            display: "flex",
            flexDirection: "column",
            // Perto do polegar no celular e no centro da tela a partir de 768 px. A margem do
            // Stack que abriga o diálogo não pode mover a camada modal.
            margin: posicionar
              ? 0
              : { xs: "auto auto max(12px, env(safe-area-inset-bottom, 0px))", md: "auto" },
          },
          "&::backdrop": {
            overflow: "hidden",
            overscrollBehavior: "contain",
            backgroundColor: visivel ? "rgb(24 29 25 / 0.35)" : "transparent",
            transition: `background-color ${duracao} ${fase.curva}`,
          },
          [noEscuro]: {
            "&::backdrop": { backgroundColor: visivel ? "rgb(11 15 12 / 0.75)" : "transparent" },
          },
        },
        telaCheiaNoCelular &&
          ((tema) => ({
            [tema.breakpoints.down("sm")]: {
              width: "100%",
              maxWidth: "none",
              height: "100%",
              maxHeight: "100dvh",
              border: 0,
              borderRadius: 0,
              "&[open]": { margin: 0 },
            },
          })),
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Box
        // Enquanto sai, a janela segura o foco: a tecla repetida não aciona de novo o botão.
        onClickCapture={(evento: MouseEvent) => {
          if (aberto) return;
          evento.preventDefault();
          evento.stopPropagation();
        }}
        sx={{
          display: "flex",
          flexDirection: "column",
          flex: "1 1 auto",
          minHeight: 0,
          borderRadius: "inherit",
          overflow: "auto",
          overscrollBehavior: "contain",
        }}
      >
        {children}
      </Box>
      <div data-portais-modal="" />
    </Box>
  );
}
