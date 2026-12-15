"use client";

// Rótulo passivo com data e hora da última leitura bem-sucedida da visão.
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import type { SxProps, Theme } from "@mui/material/styles";
import { dataNoFuso, horaNoFuso } from "@/domain/frequencia";
import { useAtualizadoEm } from "@/components/atualizacao/contexto-atualizacao";
import { cor, tipo } from "@/theme/sistema";
import { Simbolo } from "./simbolo";

export interface AtualizadoEmProps {
  instante?: string;
  fuso: string;
  /** Só a hora, em mono, como no cabeçalho do Resumo da turma; o texto completo segue no leitor de tela. */
  compacto?: boolean;
  sx?: SxProps<Theme>;
}

const OCULTO = {
  position: "absolute",
  width: "1px",
  height: "1px",
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
} as const;

/** Data e hora da leitura no fuso da escola, com estado vazio quando não há leitura. */
export function AtualizadoEm({ instante, fuso, compacto = false, sx }: AtualizadoEmProps) {
  const hora = instante ? horaNoFuso(instante, fuso) : "";
  const data = instante ? dataNoFuso(instante, fuso) : "";
  const texto = hora && data ? `Atualizado em ${data} às ${hora}` : "Ainda não atualizado";

  if (compacto) {
    return (
      <Typography
        component="span"
        title={texto}
        sx={[
          {
            position: "relative",
            ...tipo.monoMedio,
            color: cor.naSuperficieVariante,
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
          },
          ...(Array.isArray(sx) ? sx : [sx]),
        ]}
      >
        <span aria-hidden="true">{hora || "--:--"}</span>
        <Box component="span" sx={OCULTO}>
          {texto}
        </Box>
      </Typography>
    );
  }

  return (
    <Typography
      component="span"
      variant="caption"
      title={texto}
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
      <span>{texto}</span>
    </Typography>
  );
}

export interface AtualizadoDaVisaoProps {
  fuso: string;
  compacto?: boolean;
  sx?: SxProps<Theme>;
}

/** Versão conectada ao shell principal, que lê a visão ativa. */
export function AtualizadoDaVisao({ fuso, compacto, sx }: AtualizadoDaVisaoProps) {
  const instante = useAtualizadoEm();
  return <AtualizadoEm instante={instante} fuso={fuso} compacto={compacto} sx={sx} />;
}
