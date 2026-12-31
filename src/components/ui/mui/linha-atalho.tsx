"use client";

// Linha de cartão que leva a outra tela: texto à esquerda e a seta à direita.
import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import ButtonBase, { type ButtonBaseProps } from "@mui/material/ButtonBase";
import type { SxProps, Theme } from "@mui/material/styles";
import { cor, espaco, tipo, veuDoPonteiro } from "@/theme/sistema";
import { Simbolo } from "./simbolo";

interface Props extends Pick<ButtonBaseProps, "aria-haspopup"> {
  children: ReactNode;
  /** Número na lista da turma, que o leitor de tela já anuncia pela posição. */
  numero?: string;
  /** Segunda linha, menor. */
  detalhe?: ReactNode;
  /** Sem ação, a linha só informa e perde a seta. */
  onClick?: () => void;
  /** Sobre uma área em tom, a seta usa `fundoSobreTom`. */
  fundoDaSeta?: string | { xs: string; lg: string };
  sx?: SxProps<Theme>;
}

export function LinhaAtalho({
  children,
  numero,
  detalhe,
  onClick,
  fundoDaSeta = cor.fundoNeutro,
  sx,
  ...props
}: Props) {
  return (
    <Box
      component={onClick ? ButtonBase : "div"}
      {...props}
      {...(onClick && { type: "button", onClick })}
      sx={[
        {
          display: "flex",
          alignItems: "center",
          gap: espaco.md,
          width: "100%",
          minHeight: 56,
          px: "var(--cartao-padding)",
          py: espaco.sm,
          textAlign: "left",
          ...tipo.tituloMedio,
          fontWeight: 500,
          ...(onClick && veuDoPonteiro),
          "&:focus-visible": { outlineOffset: -3 },
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      {numero && (
        <Box
          component="span"
          aria-hidden="true"
          sx={{ flex: "none", width: 19, ...tipo.monoMedio, color: cor.naSuperficieVariante }}
        >
          {numero}
        </Box>
      )}
      <Box
        component="span"
        sx={{
          flex: "1 1 0",
          minWidth: 0,
          display: "grid",
          gap: "1px",
          overflowWrap: "anywhere",
        }}
      >
        <span>{children}</span>
        {detalhe && (
          <Box component="span" sx={{ ...tipo.corpoPequeno, color: cor.naSuperficieVariante }}>
            {detalhe}
          </Box>
        )}
      </Box>
      {onClick && (
        <Box
          component="span"
          sx={{
            display: "grid",
            placeItems: "center",
            flex: "none",
            width: 28,
            height: 28,
            borderRadius: "50%",
            color: cor.naSuperficieVariante,
            bgcolor: fundoDaSeta,
          }}
        >
          <Simbolo nome="chevron_right" tamanho={20} />
        </Box>
      )}
    </Box>
  );
}
