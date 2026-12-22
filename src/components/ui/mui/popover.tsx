"use client";

// Janela modal nativa ancorada ao controle, com ajuste à área visível.
import type { ReactNode } from "react";
import { espaco, raio } from "@/theme/sistema";
import { SuperficieModal } from "./superficie-modal";

export type PosicaoPopover =
  | "inferior-inicio"
  | "inferior-centro"
  | "inferior-fim"
  | "superior-inicio"
  | "superior-centro"
  | "superior-fim";

type Origem = { vertical: "top" | "bottom"; horizontal: "left" | "center" | "right" };

interface OrigemPopover {
  anchorOrigin: Origem;
  transformOrigin: Origem;
}

export const POSICOES_POPOVER: Record<PosicaoPopover, OrigemPopover> = {
  "inferior-inicio": {
    anchorOrigin: { vertical: "bottom", horizontal: "left" },
    transformOrigin: { vertical: "top", horizontal: "left" },
  },
  "inferior-centro": {
    anchorOrigin: { vertical: "bottom", horizontal: "center" },
    transformOrigin: { vertical: "top", horizontal: "center" },
  },
  "inferior-fim": {
    anchorOrigin: { vertical: "bottom", horizontal: "right" },
    transformOrigin: { vertical: "top", horizontal: "right" },
  },
  "superior-inicio": {
    anchorOrigin: { vertical: "top", horizontal: "left" },
    transformOrigin: { vertical: "bottom", horizontal: "left" },
  },
  "superior-centro": {
    anchorOrigin: { vertical: "top", horizontal: "center" },
    transformOrigin: { vertical: "bottom", horizontal: "center" },
  },
  "superior-fim": {
    anchorOrigin: { vertical: "top", horizontal: "right" },
    transformOrigin: { vertical: "bottom", horizontal: "right" },
  },
};

interface PopoverProps {
  aberto: boolean;
  ancora: Element | null;
  onFechar: () => void;
  children: ReactNode;
  posicao?: PosicaoPopover;
  rotuloAcessivel?: string;
  rotuloId?: string;
  descricaoId?: string;
}

export function Popover({
  aberto,
  ancora,
  onFechar,
  children,
  posicao = "inferior-inicio",
  rotuloAcessivel,
  rotuloId,
  descricaoId,
}: PopoverProps) {
  const { anchorOrigin, transformOrigin } = POSICOES_POPOVER[posicao];

  function posicionar(dialogo: HTMLDialogElement) {
    if (!ancora) return;
    const margem = 16;
    const alvo = ancora.getBoundingClientRect();
    const largura = dialogo.offsetWidth;
    const altura = dialogo.offsetHeight;
    const viewport = dialogo.ownerDocument.documentElement;
    const alinhar = (tamanho: number, lado: Origem["horizontal"]) =>
      lado === "left" ? 0 : lado === "right" ? tamanho : tamanho / 2;
    const x =
      alvo.left +
      alinhar(alvo.width, anchorOrigin.horizontal) -
      alinhar(largura, transformOrigin.horizontal);
    const y = alvo[anchorOrigin.vertical] - (transformOrigin.vertical === "bottom" ? altura : 0);
    dialogo.style.left = `${Math.max(margem, Math.min(x, viewport.clientWidth - largura - margem))}px`;
    dialogo.style.top = `${Math.max(margem, Math.min(y, viewport.clientHeight - altura - margem))}px`;
  }

  return (
    <SuperficieModal
      aberto={aberto && ancora !== null}
      onFechar={onFechar}
      rotulo={rotuloAcessivel}
      rotuloId={rotuloId}
      descricaoId={descricaoId}
      posicionar={posicionar}
      sx={{
        inset: "0 auto auto 0",
        width: "max-content",
        maxWidth: "calc(100% - 32px)",
        borderRadius: raio.md,
        "& > :first-child": { padding: espaco.lg },
        "&::backdrop": { backgroundColor: "transparent !important" },
      }}
    >
      {children}
    </SuperficieModal>
  );
}
