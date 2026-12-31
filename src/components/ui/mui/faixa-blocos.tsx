"use client";

// Escolha única em blocos de rótulo e número: os filtros do Resumo e os dias da semana.
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import type { SxProps, Theme } from "@mui/material/styles";
import { cor, espaco, raio, tabular, tipo, transicaoCores } from "@/theme/sistema";

export interface Bloco<T extends string> {
  valor: T;
  rotulo: string;
  numero: number;
  /** Nome acessível, quando o rótulo curto não basta. */
  nome?: string;
  /** O dia corrente tem contorno, como no calendário. */
  atual?: boolean;
  disabled?: boolean;
}

interface Props<T extends string> {
  rotulo: string;
  blocos: readonly Bloco<T>[];
  valor: T | null;
  onValor: (valor: T) => void;
  sx?: SxProps<Theme>;
}

export function FaixaBlocos<T extends string>({ rotulo, blocos, valor, onValor, sx }: Props<T>) {
  return (
    <Box
      role="group"
      aria-label={rotulo}
      sx={[
        {
          display: "grid",
          gridAutoFlow: "column",
          gridAutoColumns: "minmax(0, 1fr)",
          gap: "2px",
          p: espaco.xs,
          // Raio do bloco mais a folga em volta, para as curvas ficarem paralelas.
          borderRadius: "20px",
          bgcolor: cor.fundoNeutro,
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      {blocos.map((bloco) => {
        const escolhido = bloco.valor === valor;
        return (
          <ButtonBase
            key={bloco.valor}
            type="button"
            aria-pressed={escolhido}
            aria-label={bloco.nome}
            disabled={bloco.disabled}
            onClick={() => onValor(bloco.valor)}
            sx={{
              display: "grid",
              alignContent: "center",
              justifyItems: "center",
              minWidth: 0,
              minHeight: 56,
              px: "2px",
              borderRadius: raio.lg,
              bgcolor: escolhido ? cor.primaria : "transparent",
              color: escolhido ? cor.naPrimaria : cor.naSuperficie,
              ...(bloco.atual && !escolhido && { boxShadow: `inset 0 0 0 1px ${cor.primaria}` }),
              ...transicaoCores,
              "&.Mui-disabled": { color: cor.contorno },
              "@media (forced-colors: active)": {
                border: `1px solid ${escolhido ? "Highlight" : "ButtonText"}`,
              },
            }}
          >
            <Box component="span" sx={{ ...tipo.rotuloMedio, letterSpacing: 0 }}>
              {bloco.rotulo}
            </Box>
            <Box component="span" sx={{ ...tipo.tituloGrande, ...tabular }}>
              {bloco.numero}
            </Box>
          </ButtonBase>
        );
      })}
    </Box>
  );
}
