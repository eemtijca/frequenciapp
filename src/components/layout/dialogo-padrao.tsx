"use client";

// Diálogo padrão com título, descrição, alerta, conteúdo, ações e fechamento.
import type { ReactNode } from "react";
import { Dialogo, type TamanhoDialogo } from "../ui/mui/dialogo";

export type { TamanhoDialogo } from "../ui/mui/dialogo";

interface DialogoPadraoProps {
  aberto: boolean;
  onFechar: () => void;
  titulo: string;
  descricao?: ReactNode;
  acoes?: ReactNode;
  alerta?: ReactNode;
  tamanho?: TamanhoDialogo;
  children: ReactNode;
}

export function DialogoPadrao(props: DialogoPadraoProps) {
  return <Dialogo {...props} papel={props.alerta ? "alertdialog" : "dialog"} />;
}
