"use client";

import { useId, useRef, useState } from "react";
import CircularProgress from "@mui/material/CircularProgress";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { BotaoIcone } from "./botao";
import { Simbolo } from "./simbolo";

export interface ItemMenuAcoesLinha {
  chave: string;
  rotulo: string;
  icone?: string;
  desabilitado?: boolean;
  motivoIndisponivel?: string;
  perigo?: boolean;
  executar: () => void;
}

interface Props {
  rotulo: string;
  itens: readonly ItemMenuAcoesLinha[];
  desabilitado?: boolean;
  emProcessamento?: boolean;
  /** Lado do gatilho em que o menu abre quando há espaço. */
  alinhamento?: "direita" | "esquerda";
}

const ALTURA_ITEM_MENU = 48;
const ALTURA_BASE_MENU = 24;
const FOLGA_RODAPE = 8;

/** Fecha o menu e devolve o foco antes de executar a ação, inclusive quando ela abre um diálogo. */
export function MenuAcoesLinha({
  rotulo,
  itens,
  desabilitado = false,
  emProcessamento = false,
  alinhamento = "direita",
}: Props) {
  const [estado, setEstado] = useState<"fechado" | "aberto" | "fechando">("fechado");
  const [abertura, setAbertura] = useState<"baixo" | "cima">("baixo");
  const gatilho = useRef<HTMLButtonElement>(null);
  const pendente = useRef<(() => void) | null>(null);
  const idGatilho = useId();
  const idMenu = useId();
  const aberto = estado === "aberto";

  function abrirMenu() {
    const botao = gatilho.current;
    let vertical: "baixo" | "cima" = "baixo";
    if (botao) {
      const caixa = botao.getBoundingClientRect();
      const alturaEstimada = itens.length * ALTURA_ITEM_MENU + ALTURA_BASE_MENU;
      const noCelular = window.matchMedia(
        `(max-width: ${TOKENS_LAYOUT.breakpoints.lg - 0.05}px)`,
      ).matches;
      const reservaInferior = noCelular
        ? TOKENS_LAYOUT.barra.inferior + FOLGA_RODAPE
        : FOLGA_RODAPE;
      if (window.innerHeight - caixa.bottom - reservaInferior < alturaEstimada) {
        vertical = "cima";
      }
    }
    setAbertura(vertical);
    setEstado("aberto");
  }

  function escolher(item: ItemMenuAcoesLinha) {
    if (!aberto || pendente.current || item.desabilitado) return;
    pendente.current = item.executar;
    setEstado("fechando");
  }

  return (
    <>
      <BotaoIcone
        ref={gatilho}
        id={idGatilho}
        rotulo={rotulo}
        icone={
          emProcessamento ? (
            <CircularProgress size={16} color="inherit" aria-hidden="true" />
          ) : (
            <Simbolo nome="more_vert" tamanho={20} />
          )
        }
        aria-busy={emProcessamento || undefined}
        variante="texto"
        disabled={desabilitado}
        aria-haspopup="menu"
        aria-expanded={aberto}
        aria-controls={aberto ? idMenu : undefined}
        sx={{ width: TOKENS_LAYOUT.alvoToque, height: TOKENS_LAYOUT.alvoToque }}
        onClick={() => {
          if (estado === "fechado") abrirMenu();
        }}
      />
      <Menu
        anchorEl={() => gatilho.current}
        open={aberto}
        onClose={() => setEstado("fechando")}
        closeAfterTransition
        disableRestoreFocus
        anchorOrigin={{
          vertical: abertura === "cima" ? "top" : "bottom",
          horizontal: alinhamento === "esquerda" ? "left" : "right",
        }}
        transformOrigin={{
          vertical: abertura === "cima" ? "bottom" : "top",
          horizontal: alinhamento === "esquerda" ? "left" : "right",
        }}
        slotProps={{
          list: { id: idMenu, "aria-labelledby": idGatilho, sx: { minWidth: 176 } },
          transition: {
            onExited: () => {
              // Reabrir durante a saída pode reaproveitar a última opção focada.
              setEstado("fechado");
              gatilho.current?.focus({ preventScroll: true });
              const acao = pendente.current;
              pendente.current = null;
              acao?.();
            },
          },
        }}
      >
        {itens.map((item) => (
          <MenuItem
            key={item.chave}
            disabled={item.desabilitado}
            aria-label={item.motivoIndisponivel ? item.rotulo : undefined}
            aria-description={item.desabilitado ? item.motivoIndisponivel : undefined}
            onClick={() => escolher(item)}
            sx={[
              { gap: 1.5, minHeight: TOKENS_LAYOUT.alvoToque },
              item.perigo === true && ((tema) => ({ color: tema.vars.palette.falta.texto })),
            ]}
          >
            {item.icone && (
              <ListItemIcon sx={{ color: "inherit" }}>
                <Simbolo nome={item.icone} tamanho={18} />
              </ListItemIcon>
            )}
            <ListItemText
              secondary={item.desabilitado ? item.motivoIndisponivel : undefined}
              slotProps={{ secondary: { sx: { whiteSpace: "normal" } } }}
            >
              {item.rotulo}
            </ListItemText>
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
