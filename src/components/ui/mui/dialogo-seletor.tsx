"use client";

// Adapta o slot de diálogo dos seletores de data e hora à camada superior nativa.
import type { DialogProps } from "@mui/material/Dialog";
import { SuperficieModal } from "./superficie-modal";
import { TOKENS_LAYOUT } from "@/theme/layout";

/** Botão que abre o seletor: visual de 40 px no campo de 40 px, com alvo de toque de 48 px. */
export const BOTAO_ABRIR_SELETOR = {
  width: TOKENS_LAYOUT.campo.medio,
  height: TOKENS_LAYOUT.campo.medio,
  mr: "-4px",
  "&::after": {
    content: '""',
    position: "absolute",
    inset: `${(TOKENS_LAYOUT.campo.medio - TOKENS_LAYOUT.alvoToque) / 2}px`,
  },
} as const;

export function DialogoSeletor({
  open,
  onClose,
  id,
  children,
  slotProps,
  "aria-label": rotulo,
  "aria-labelledby": rotuloId,
  "aria-describedby": descricaoId,
}: DialogProps) {
  const papel = slotProps?.paper;
  const propsDoPapel = typeof papel === "object" ? papel : undefined;
  return (
    <SuperficieModal
      aberto={open}
      onFechar={() => onClose?.(new Event("cancel"), "escapeKeyDown")}
      id={id}
      rotulo={rotulo}
      // O título interno do MUI ("Selecione a hora") é genérico; o campo define
      // o nome acessível para diferenciar os vários seletores na mesma tela.
      rotuloId={rotulo ? undefined : (rotuloId ?? propsDoPapel?.["aria-labelledby"])}
      descricaoId={descricaoId ?? propsDoPapel?.["aria-describedby"]}
      focoInicial={(dialogo) =>
        dialogo.querySelector<HTMLElement>(
          '[role="option"][aria-selected="true"], [role="gridcell"][aria-selected="true"]',
        )
      }
      sx={{ width: "max-content", maxWidth: "calc(100vw - 16px)" }}
    >
      {children}
    </SuperficieModal>
  );
}
