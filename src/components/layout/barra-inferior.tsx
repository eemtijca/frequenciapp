"use client";

// Barra inferior mobile: destinos diários adaptativos por papel e atalho para a folha "Mais".
import type { RefObject } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Typography from "@mui/material/Typography";
import type { Visao } from "@/components/aplicacao";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { COM_MENU_LATERAL } from "@/theme/preferencia-navegacao";

export interface ItemBarraInferior {
  visao: Visao;
  rotulo: string;
  rotuloCurto?: string;
  icone: string;
}

interface Props {
  itens: ItemBarraInferior[];
  visaoAtual: Visao;
  aoEscolher: (visao: Visao) => void;
  maisAberto: boolean;
  maisPendente: boolean;
  aoAbrirMais: () => void;
  gatilhoMaisRef: RefObject<HTMLButtonElement | null>;
}

export function BarraInferiorMobile({
  itens,
  visaoAtual,
  aoEscolher,
  maisAberto,
  maisPendente,
  aoAbrirMais,
  gatilhoMaisRef,
}: Props) {
  const altura = TOKENS_LAYOUT.barra.inferior;
  return (
    <Box
      component="nav"
      aria-label="Navegação principal"
      data-imprimir-ocultar=""
      sx={{
        display: { xs: "flex", lg: "none" },
        [COM_MENU_LATERAL]: { display: "none" },
        position: "fixed",
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 1100,
        height: `calc(${altura}px + env(safe-area-inset-bottom, 0px))`,
        paddingBottom: "env(safe-area-inset-bottom, 0px)",
        paddingLeft: "env(safe-area-inset-left, 0px)",
        paddingRight: "env(safe-area-inset-right, 0px)",
        boxSizing: "border-box",
        bgcolor: "background.paper",
        borderTop: 1,
        borderColor: "divider",
      }}
    >
      {itens.map((item) => {
        const ativo = item.visao === visaoAtual && !maisAberto;
        return (
          <ButtonBase
            key={item.visao}
            type="button"
            aria-label={item.rotulo}
            aria-current={ativo ? "page" : undefined}
            onClick={() => aoEscolher(item.visao)}
            sx={{
              flex: 1,
              minWidth: 0,
              minHeight: altura,
              px: 0.25,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 0.25,
              color: ativo ? "primary.main" : "text.secondary",
              borderRadius: 0,
            }}
          >
            <Box
              sx={(tema) => ({
                px: { xs: 1.5, sm: 2.5 },
                py: 0.375,
                borderRadius: 999,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: ativo ? "#D9F9E1" : "transparent",
                ...tema.applyStyles("dark", {
                  backgroundColor: ativo ? "#314D3C" : "transparent",
                }),
              })}
            >
              <Simbolo nome={item.icone} tamanho={22} preenchido={ativo} />
            </Box>
            <Typography
              component="span"
              sx={{
                width: "100%",
                textAlign: "center",
                fontSize: 11,
                lineHeight: 1.2,
                fontWeight: ativo ? 600 : 500,
                letterSpacing: "0.2px",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {item.rotuloCurto ?? (item.visao === "chamada-parcial" ? "Parcial" : item.rotulo)}
            </Typography>
          </ButtonBase>
        );
      })}
      <ButtonBase
        ref={gatilhoMaisRef}
        type="button"
        aria-label={maisPendente ? "Mais, alterações não salvas" : "Mais"}
        aria-haspopup="dialog"
        aria-expanded={maisAberto}
        onClick={aoAbrirMais}
        sx={{
          flex: 1,
          minWidth: 0,
          minHeight: altura,
          px: 0.25,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 0.25,
          color: maisAberto ? "primary.main" : "text.secondary",
          borderRadius: 0,
        }}
      >
        <Box
          sx={(tema) => ({
            position: "relative",
            px: { xs: 1.5, sm: 2.5 },
            py: 0.375,
            borderRadius: 999,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: maisAberto ? "#D9F9E1" : "transparent",
            ...tema.applyStyles("dark", {
              backgroundColor: maisAberto ? "#314D3C" : "transparent",
            }),
          })}
        >
          <Simbolo nome="apps" tamanho={22} preenchido={maisAberto} />
          {maisPendente && (
            <Box
              component="span"
              aria-hidden="true"
              sx={{
                position: "absolute",
                top: 2,
                right: 6,
                width: 7,
                height: 7,
                borderRadius: "50%",
                bgcolor: "alerta.main",
                border: "1px solid",
                borderColor: "background.paper",
              }}
            />
          )}
        </Box>
        <Typography
          component="span"
          sx={{
            width: "100%",
            textAlign: "center",
            fontSize: 11,
            lineHeight: 1.2,
            fontWeight: maisAberto ? 600 : 500,
            letterSpacing: "0.2px",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          Mais
        </Typography>
      </ButtonBase>
    </Box>
  );
}
