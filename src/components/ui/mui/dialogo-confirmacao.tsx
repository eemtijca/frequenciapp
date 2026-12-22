"use client";

// Confirmação modal com alertdialog, ação principal, cancelamento e bloqueio durante a operação.
import { useId, type ReactNode } from "react";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { Botao } from "./botao";
import { SuperficieModal } from "./superficie-modal";

interface DialogoConfirmacaoProps {
  aberto: boolean;
  titulo: string;
  quebrarTitulo?: boolean;
  descricao?: ReactNode;
  onConfirmar: () => void;
  onCancelar: () => void;
  aposFechar?: () => void;
  rotuloConfirmar?: string;
  rotuloCancelar?: string;
  acoesEmUmaLinhaQuandoCouberem?: boolean;
  destrutivo?: boolean;
  operacaoEmAndamento?: boolean;
  fecharNoVeu?: boolean;
  devolverFoco?: boolean;
}

export function DialogoConfirmacao({
  aberto,
  titulo,
  quebrarTitulo = false,
  descricao,
  onConfirmar,
  onCancelar,
  aposFechar,
  rotuloConfirmar = "Confirmar",
  rotuloCancelar = "Cancelar",
  acoesEmUmaLinhaQuandoCouberem = false,
  destrutivo = false,
  operacaoEmAndamento = false,
  fecharNoVeu = false,
  devolverFoco = true,
}: DialogoConfirmacaoProps) {
  const tituloId = useId();
  const descricaoId = useId();
  const padding = `${TOKENS_LAYOUT.dialogo.padding}px`;

  return (
    <SuperficieModal
      aberto={aberto}
      onFechar={() => {
        if (!operacaoEmAndamento) onCancelar();
      }}
      onFechado={aposFechar}
      devolverFoco={devolverFoco}
      alerta
      ocupado={operacaoEmAndamento}
      fecharNoVeu={fecharNoVeu}
      rotuloId={tituloId}
      descricaoId={descricao ? descricaoId : undefined}
      focoInicial={(dialogo) =>
        dialogo.querySelector<HTMLElement>("[data-cancelar]:not(:disabled)")
      }
    >
      <DialogTitle
        id={tituloId}
        sx={{ padding, paddingBottom: 0, ...(quebrarTitulo && { overflowWrap: "anywhere" }) }}
      >
        {titulo}
      </DialogTitle>
      <DialogContent sx={{ padding }}>
        {descricao ? (
          <DialogContentText id={descricaoId} component="div">
            {descricao}
          </DialogContentText>
        ) : null}
      </DialogContent>
      <DialogActions
        disableSpacing={acoesEmUmaLinhaQuandoCouberem}
        sx={{
          padding,
          paddingTop: 0,
          ...(acoesEmUmaLinhaQuandoCouberem && { flexWrap: "wrap", gap: 1 }),
        }}
      >
        <Botao
          data-cancelar=""
          variante="contorno"
          onClick={onCancelar}
          disabled={operacaoEmAndamento}
          sx={acoesEmUmaLinhaQuandoCouberem ? { whiteSpace: "nowrap" } : undefined}
        >
          {rotuloCancelar}
        </Botao>
        <Botao
          variante={destrutivo ? "destrutivo" : "principal"}
          onClick={onConfirmar}
          disabled={operacaoEmAndamento}
          aria-busy={operacaoEmAndamento}
        >
          {rotuloConfirmar}
        </Botao>
      </DialogActions>
    </SuperficieModal>
  );
}
