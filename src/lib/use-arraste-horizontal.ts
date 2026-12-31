"use client";

// Rolagem horizontal arrastando com o mouse, sem tomar cliques, controles nem gestos verticais.
import { useRef, type DragEvent, type MouseEvent, type PointerEvent } from "react";

const LIMIAR = 6;
const CONTROLES =
  "a, button, input, select, textarea, label, summary, [contenteditable], [tabindex], [role='button'], [role='link']";

/** Devolve as propriedades da região que rola. Durante o gesto, ela ganha `data-arrastando`. */
export function useArrasteHorizontal() {
  const gesto = useRef<{ id: number; x: number; y: number; ativo: boolean } | null>(null);
  const suprimirClique = useRef(false);

  function preparar(evento: PointerEvent<HTMLElement>) {
    suprimirClique.current = false;
    const { currentTarget: regiao, target } = evento;
    if (
      evento.pointerType !== "mouse" ||
      evento.button !== 0 ||
      evento.altKey ||
      evento.ctrlKey ||
      evento.metaKey ||
      evento.shiftKey ||
      regiao.scrollWidth <= regiao.clientWidth ||
      !(target instanceof Element)
    )
      return;

    const tabela = target.closest("table");
    const controle = target.closest(CONTROLES);
    // A barra nativa está fora da tabela; não capturar seus gestos nem os de controles.
    if (!tabela || !regiao.contains(tabela) || (controle && tabela.contains(controle))) return;
    gesto.current = { id: evento.pointerId, x: evento.clientX, y: evento.clientY, ativo: false };
  }

  function encerrar(evento: PointerEvent<HTMLElement>) {
    const atual = gesto.current;
    if (!atual || atual.id !== evento.pointerId) return;
    gesto.current = null;
    if (!atual.ativo) return;
    const regiao = evento.currentTarget;
    regiao.removeAttribute("data-arrastando");
    suprimirClique.current = evento.type === "pointerup" || evento.type === "pointermove";
    // Soltar o botão principal com outro ainda pressionado pode não emitir pointerup.
    if (regiao.hasPointerCapture(atual.id)) regiao.releasePointerCapture(atual.id);
  }

  function mover(evento: PointerEvent<HTMLElement>) {
    const atual = gesto.current;
    if (!atual || atual.id !== evento.pointerId) return;
    if ((evento.buttons & 1) === 0) {
      encerrar(evento);
      return;
    }
    const dx = evento.clientX - atual.x;
    const dy = evento.clientY - atual.y;
    const regiao = evento.currentTarget;
    if (!atual.ativo) {
      if (Math.abs(dy) >= LIMIAR && Math.abs(dy) >= Math.abs(dx)) {
        gesto.current = null;
        return;
      }
      if (Math.abs(dx) < LIMIAR) return;
      // Só captura depois de distinguir o arraste de um clique ou gesto vertical.
      regiao.setPointerCapture(evento.pointerId);
      atual.ativo = true;
      regiao.setAttribute("data-arrastando", "");
      const selecao = regiao.ownerDocument.getSelection();
      if (selecao?.anchorNode && regiao.contains(selecao.anchorNode)) selecao.removeAllRanges();
    }
    evento.preventDefault();
    // A rolagem real já respeita os limites; a sobra não deve atrasar a inversão.
    regiao.scrollLeft -= dx;
    atual.x = evento.clientX;
  }

  return {
    onPointerDown: preparar,
    onPointerMove: mover,
    onPointerUp: encerrar,
    onPointerCancel: encerrar,
    onLostPointerCapture: encerrar,
    onPointerLeave: (evento: PointerEvent<HTMLElement>) => {
      if (!gesto.current?.ativo) encerrar(evento);
    },
    onDragStart: (evento: DragEvent<HTMLElement>) => {
      if (gesto.current) evento.preventDefault();
    },
    onClickCapture: (evento: MouseEvent<HTMLElement>) => {
      if (!suprimirClique.current || evento.detail === 0) return;
      suprimirClique.current = false;
      evento.preventDefault();
      evento.stopPropagation();
    },
  };
}
