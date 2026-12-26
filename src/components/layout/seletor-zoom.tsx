"use client";

// Seletor de escala do conteúdo, com preferência guardada neste aparelho.
import { useId, useState, useSyncExternalStore } from "react";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import type { SxProps, Theme } from "@mui/material/styles";
import { BotaoIcone } from "@/components/ui/mui/botao";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { TOKENS_LAYOUT } from "@/theme/layout";

const CHAVE_ZOOM = "frequenciapp:zoom";
const NIVEIS_ZOOM = [90, 100, 110, 125] as const;
const ZOOM_PADRAO = 100;
type Zoom = (typeof NIVEIS_ZOOM)[number];

const semInscricao = () => () => undefined;
const semValorNoServidor = () => null;

function lerZoom(): string | null {
  try {
    return window.localStorage.getItem(CHAVE_ZOOM);
  } catch {
    return null;
  }
}

export function useZoomDaTela() {
  const gravado = useSyncExternalStore(semInscricao, lerZoom, semValorNoServidor);
  const [escolhido, setEscolhido] = useState<Zoom>();
  const zoom = escolhido ?? NIVEIS_ZOOM.find((nivel) => String(nivel) === gravado) ?? ZOOM_PADRAO;

  function definirZoom(nivel: Zoom) {
    setEscolhido(nivel);
    try {
      window.localStorage.setItem(CHAVE_ZOOM, String(nivel));
    } catch {
      // Sem armazenamento, a escolha vale até recarregar a página.
    }
  }

  return { zoom, definirZoom };
}

export function estiloZoomDaTela(zoom: Zoom) {
  return {
    "@media screen": {
      "--zoom-tela": zoom / 100,
      zoom: "var(--zoom-tela)",
      // Diálogos ancorados recebem as coordenadas da janela em pixels sem escala.
      "& dialog[data-superficie-modal]:not(dialog[data-superficie-modal] *)": {
        zoom: "calc(1 / var(--zoom-tela))",
      },
    },
  } as const;
}

interface Props {
  zoom: Zoom;
  onZoom: (nivel: Zoom) => void;
  sx?: SxProps<Theme>;
}

export function SeletorZoom({ zoom, onZoom, sx }: Props) {
  const [ancora, setAncora] = useState<HTMLElement | null>(null);
  const idLista = useId();
  const aberto = ancora !== null;

  return (
    <>
      <BotaoIcone
        rotulo={`Ajustar zoom, ${zoom}%`}
        title="Ajustar zoom"
        icone={<Simbolo nome="zoom_in" tamanho={18} peso={600} />}
        variante="neutro"
        tamanho="pequeno"
        aria-haspopup="menu"
        aria-expanded={aberto}
        aria-controls={aberto ? idLista : undefined}
        onClick={(evento) => setAncora(evento.currentTarget)}
        sx={sx}
      />
      <Menu
        anchorEl={ancora}
        open={aberto}
        onClose={() => setAncora(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{ list: { id: idLista, "aria-label": "Zoom da tela", sx: { minWidth: 128 } } }}
      >
        {NIVEIS_ZOOM.map((nivel) => (
          <MenuItem
            key={nivel}
            role="menuitemradio"
            aria-checked={nivel === zoom}
            selected={nivel === zoom}
            onClick={() => {
              onZoom(nivel);
              setAncora(null);
            }}
            sx={{
              minHeight: TOKENS_LAYOUT.lista.umaLinha,
              justifyContent: "space-between",
              gap: 1,
            }}
          >
            {nivel}%{nivel === zoom ? <Simbolo nome="check" tamanho={18} /> : null}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
