// Mantém a descrição da espera para leitores de tela, sem ocupá-la no layout.
import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import LinearProgress from "@mui/material/LinearProgress";
import { somenteLeitor } from "@/theme/sistema";

export function IndicadorDeCarregamento({ texto }: { texto: string }) {
  return (
    <Box role="status" sx={{ py: 0.75 }}>
      <LinearProgress aria-hidden="true" sx={{ width: 80, maxWidth: "100%" }} />
      <TextoDeCarregamento>{texto}</TextoDeCarregamento>
    </Box>
  );
}

/** Ocupa o lugar de uma lista ou de um cartão até o conteúdo chegar. */
export function EsperaDoConteudo({ texto }: { texto: string }) {
  return (
    <Box role="status" sx={{ display: "grid", placeItems: "center", minHeight: 160 }}>
      <CircularProgress size={18} aria-hidden="true" />
      <TextoDeCarregamento>{texto}</TextoDeCarregamento>
    </Box>
  );
}

export function TextoDeCarregamento({
  children,
  anunciar,
}: {
  children: ReactNode;
  anunciar?: boolean;
}) {
  return (
    <Box component="span" role={anunciar ? "status" : undefined} sx={somenteLeitor}>
      {children}
    </Box>
  );
}
