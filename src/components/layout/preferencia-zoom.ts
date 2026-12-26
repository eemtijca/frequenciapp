"use client";

// Preferência compartilhada de tamanho do conteúdo, guardada no navegador.
import { useSyncExternalStore } from "react";

const CHAVE_ZOOM = "frequenciapp:zoom";
const ZOOM_PADRAO = 100;
export const NIVEIS_ZOOM = [90, 100, 110, 125] as const;
type Zoom = (typeof NIVEIS_ZOOM)[number];

let escolhido: Zoom | undefined;
const assinantes = new Set<() => void>();

function assinarZoom(avisar: () => void) {
  assinantes.add(avisar);
  return () => {
    assinantes.delete(avisar);
  };
}

function lerZoom(): Zoom {
  if (escolhido !== undefined) return escolhido;
  try {
    const gravado = window.localStorage.getItem(CHAVE_ZOOM);
    return NIVEIS_ZOOM.find((nivel) => String(nivel) === gravado) ?? ZOOM_PADRAO;
  } catch {
    return ZOOM_PADRAO;
  }
}

function definirZoom(nivel: Zoom) {
  escolhido = nivel;
  try {
    window.localStorage.setItem(CHAVE_ZOOM, String(nivel));
  } catch {
    // Sem armazenamento, a escolha vale até recarregar a página.
  }
  for (const avisar of assinantes) avisar();
}

const zoomNoServidor = (): Zoom => ZOOM_PADRAO;

export function useZoomDaTela() {
  const zoom = useSyncExternalStore(assinarZoom, lerZoom, zoomNoServidor);
  return { zoom, definirZoom };
}

export function estiloZoomDaTela(zoom: Zoom) {
  return {
    "@media screen": {
      "@supports (zoom: 1)": {
        "--zoom-tela": zoom / 100,
        zoom: "var(--zoom-tela)",
        // Diálogos ancorados recebem as coordenadas da janela em pixels sem escala.
        "& dialog[data-superficie-modal]:not(dialog[data-superficie-modal] *)": {
          zoom: "calc(1 / var(--zoom-tela))",
        },
      },
    },
  } as const;
}
