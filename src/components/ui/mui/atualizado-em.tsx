"use client";

// Rótulo passivo com o momento da última leitura bem-sucedida da visão.
import Typography from "@mui/material/Typography";
import type { SxProps, Theme } from "@mui/material/styles";
import { useAtualizadoEm } from "@/components/atualizacao/contexto-atualizacao";
import { rotuloDaLeitura } from "@/lib/rotulo-leitura";
import { Simbolo } from "./simbolo";

interface Props {
  instante?: string;
  fuso: string;
  sx?: SxProps<Theme>;
}

/** Momento da leitura no fuso da escola, com estado vazio quando não há leitura. */
export function AtualizadoEm({ instante, fuso, sx }: Props) {
  return (
    <Typography
      component="span"
      variant="caption"
      sx={[
        (theme) => ({
          display: "inline-flex",
          alignItems: "center",
          gap: 0.5,
          color: theme.vars.palette.text.secondary,
          whiteSpace: "nowrap",
        }),
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Simbolo nome="schedule" tamanho={14} sx={{ flexShrink: 0 }} />
      <span>{rotuloDaLeitura(instante, fuso)}</span>
    </Typography>
  );
}

/** Versão conectada ao shell principal, que lê a visão ativa. */
export function AtualizadoDaVisao(props: Omit<Props, "instante">) {
  return <AtualizadoEm instante={useAtualizadoEm()} {...props} />;
}
