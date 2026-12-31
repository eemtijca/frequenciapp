"use client";

// Adapta o slot de diálogo dos seletores de data e hora à camada superior nativa.
import type { DialogProps } from "@mui/material/Dialog";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { ESTILO_ALVO_TOQUE } from "./alvo-toque";
import { SuperficieModal } from "./superficie-modal";

/** Botão que abre o seletor: círculo pequeno dentro do campo, com alvo de toque de 48 px. */
export const BOTAO_ABRIR_SELETOR = {
  ...ESTILO_ALVO_TOQUE,
  width: TOKENS_LAYOUT.controle.pequeno,
  height: TOKENS_LAYOUT.controle.pequeno,
  // Com o recuo padrão, sobravam 18 px para um ícone de 24, e o relógio saía cortado.
  p: 0,
  mr: "-6px",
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
