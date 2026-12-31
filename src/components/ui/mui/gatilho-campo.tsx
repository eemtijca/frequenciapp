"use client";

// Campo que abre uma janela ou um calendário: valor à esquerda e setas à direita.
import type { ComponentProps } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, sombraCurta, tipo, transicaoCores } from "@/theme/sistema";
import { ESTILO_ALVO_TOQUE } from "./alvo-toque";
import { Simbolo } from "./simbolo";

export function GatilhoCampo({
  children,
  ...props
}: Omit<ComponentProps<typeof ButtonBase>, "sx">) {
  return (
    <ButtonBase
      type="button"
      aria-haspopup="dialog"
      sx={(tema) => ({
        ...ESTILO_ALVO_TOQUE,
        display: "flex",
        width: "100%",
        minHeight: TOKENS_LAYOUT.controle.medio,
        gap: espaco.xs,
        pl: `${TOKENS_LAYOUT.controle.recuo - 1}px`,
        pr: "13px",
        py: "5px",
        border: `1px solid ${cor.contorno}`,
        borderRadius: `${TOKENS_LAYOUT.controle.raio}px`,
        bgcolor: cor.fundoControle,
        color: cor.naSuperficie,
        boxShadow: sombraCurta,
        ...transicaoCores,
        "@media (hover: hover)": { "&:hover": { bgcolor: cor.fundoRealce } },
        "&.Mui-focusVisible": {
          outline: `${TOKENS_LAYOUT.controle.foco}px solid ${cor.primaria}`,
          outlineOffset: 2,
        },
        "&.Mui-disabled": { color: tema.vars.palette.text.disabled },
      })}
      {...props}
    >
      <Box
        component="span"
        sx={{
          flex: 1,
          minWidth: 0,
          overflowWrap: "anywhere",
          textAlign: "left",
          ...tipo.tituloMedio,
        }}
      >
        {children}
      </Box>
      <Simbolo
        nome="unfold_more"
        tamanho={TOKENS_LAYOUT.icone}
        sx={{ flexShrink: 0, color: cor.naSuperficieVariante }}
      />
    </ButtonBase>
  );
}
