"use client";

// Diálogo modal com título, descrição, alerta, ações, foco contido e retorno de foco.
import { useId, useRef, type ReactNode } from "react";
import Box from "@mui/material/Box";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from "@mui/material/IconButton";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { RAIOS, TOKENS_LAYOUT } from "@/theme/layout";
import { Simbolo } from "./simbolo";

export type TamanhoDialogo = "pequeno" | "medio" | "grande";

interface DialogoProps {
  aberto: boolean;
  onFechar: () => void;
  titulo: string;
  quebrarTitulo?: boolean;
  descricao?: ReactNode;
  children: ReactNode;
  acoes?: ReactNode;
  alerta?: ReactNode;
  /** O tamanho grande abre em tela cheia no celular, para formulários longos. */
  tamanho?: TamanhoDialogo;
  /** Força tela cheia no celular independentemente do tamanho. */
  telaCheiaNoCelular?: boolean;
  /** Confirmações destrutivas usam alertdialog; formulários usam dialog. */
  papel?: "dialog" | "alertdialog";
  /** Bloqueia o fechar enquanto uma gravação está em andamento. */
  fecharDesabilitado?: boolean;
}

export function Dialogo({
  aberto,
  onFechar,
  titulo,
  quebrarTitulo = false,
  descricao,
  children,
  acoes,
  alerta,
  tamanho = "medio",
  telaCheiaNoCelular,
  papel = "dialog",
  fecharDesabilitado = false,
}: DialogoProps) {
  const tituloId = useId();
  const descricaoId = useId();
  const tema = useTheme();
  const telaPequena = useMediaQuery(tema.breakpoints.down("sm"));
  const telaCheia = telaPequena && (telaCheiaNoCelular ?? tamanho === "grande");
  const padding = `${TOKENS_LAYOUT.dialogo.padding}px`;
  const papelRef = useRef<HTMLDivElement | null>(null);

  // O trap do modal foca o contêiner ao montar; o campo marcado recebe o foco quando a entrada termina.
  function focarCampoAutofocus() {
    const escopo =
      papelRef.current ??
      document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');
    const alvo =
      escopo?.querySelector<HTMLElement>("[data-autofocus] input") ??
      escopo?.querySelector<HTMLElement>("input[data-autofocus]");
    alvo?.focus({ preventScroll: true });
  }

  return (
    <Dialog
      open={aberto}
      onClose={onFechar}
      fullWidth
      fullScreen={telaCheia}
      maxWidth="sm"
      scroll="paper"
      role={papel}
      aria-labelledby={tituloId}
      aria-describedby={descricao ? descricaoId : undefined}
      disableEnforceFocus={false}
      disableRestoreFocus={false}
      slotProps={{
        transition: { onEntered: focarCampoAutofocus },
        paper: {
          ref: papelRef,
          sx: {
            maxWidth: telaCheia ? "none" : `${TOKENS_LAYOUT.dialogo.larguraMaxima}px`,
            borderRadius: telaCheia ? 0 : `${RAIOS.dialogo}px`,
          },
        },
      }}
    >
      <Box sx={{ position: "relative" }}>
        <DialogTitle
          id={tituloId}
          sx={{
            padding,
            paddingBottom: 0,
            paddingRight: `calc(${padding} + ${TOKENS_LAYOUT.alvoToque}px)`,
            ...(quebrarTitulo && { overflowWrap: "anywhere" }),
          }}
        >
          {titulo}
        </DialogTitle>
        <IconButton
          aria-label="Fechar"
          disabled={fecharDesabilitado}
          onClick={onFechar}
          sx={{
            position: "absolute",
            top: padding,
            right: padding,
            minWidth: TOKENS_LAYOUT.alvoToque,
            minHeight: TOKENS_LAYOUT.alvoToque,
          }}
        >
          <Simbolo nome="close" />
        </IconButton>
      </Box>
      <DialogContent
        sx={{
          display: "flex",
          flexDirection: "column",
          gap: 2,
          padding,
        }}
      >
        {alerta}
        {descricao ? (
          <DialogContentText id={descricaoId} component="div">
            {descricao}
          </DialogContentText>
        ) : null}
        {children}
      </DialogContent>
      {acoes ? <DialogActions sx={{ padding, paddingTop: 0 }}>{acoes}</DialogActions> : null}
    </Dialog>
  );
}
