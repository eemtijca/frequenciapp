"use client";

// Tabela padrão com legenda, rolagem, primeira coluna fixa opcional e números alinhados à direita.
import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import Table from "@mui/material/Table";
import TableContainer from "@mui/material/TableContainer";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { somenteLeitor } from "@/theme/sistema";

interface TabelaPadraoProps {
  caption?: string;
  /** Mantém o texto da legenda dentro da largura visível durante a rolagem. */
  legendaNaLarguraVisivel?: boolean;
  /** A legenda nomeia a tabela para leitores de tela sem aparecer na tela. */
  legendaOculta?: boolean;
  children: ReactNode;
  primeiraColunaFixa?: boolean;
  compacta?: boolean;
  /** Nome da região rolável; quando definido, inclui o contêiner na navegação por Tab. */
  rotuloRolagem?: string;
}

export function TabelaPadrao({
  caption,
  legendaNaLarguraVisivel = false,
  legendaOculta = false,
  children,
  primeiraColunaFixa = false,
  compacta = false,
  rotuloRolagem,
}: TabelaPadraoProps) {
  return (
    <TableContainer
      component={Paper}
      variant={compacta ? "elevation" : "outlined"}
      role={rotuloRolagem ? "region" : undefined}
      aria-label={rotuloRolagem}
      tabIndex={rotuloRolagem ? 0 : undefined}
      sx={(tema) => ({
        width: "100%",
        overflowX: "auto",
        // Textos ocultos com posição absoluta ficam presos à rolagem local, sem alargar a página.
        position: "relative",
        ...(legendaNaLarguraVisivel && { containerType: "inline-size" }),
        boxShadow: "none",
        ...(rotuloRolagem && {
          "&:focus-visible": {
            outline: `${TOKENS_LAYOUT.controle.foco}px solid ${tema.vars.palette.primary.main}`,
            outlineOffset: 2,
          },
        }),
      })}
    >
      <Table
        aria-label={caption ? undefined : "Tabela de dados"}
        size={compacta ? "small" : "medium"}
        sx={(tema) => ({
          // O MuiTable aplica padding no caption por seletor descendente.
          ...(legendaNaLarguraVisivel && { "&.MuiTable-root > caption": { p: 0 } }),
          ...(compacta && {
            tableLayout: "fixed",
            "& .MuiTableCell-root": { px: 0.5, whiteSpace: "normal", overflowWrap: "anywhere" },
            "& .MuiTableCell-head": { height: "auto", typography: "caption", fontWeight: 600 },
            "& .MuiTableRow-root:last-child .MuiTableCell-body": { borderBottom: 0 },
          }),
          "& .MuiTableCell-root.MuiTableCell-alignRight, & .MuiTableCell-root[data-numero='true']":
            {
              textAlign: "right",
              fontVariantNumeric: "tabular-nums",
            },
          ...(primeiraColunaFixa
            ? {
                "& .MuiTableCell-root:first-of-type": {
                  position: "sticky",
                  left: 0,
                  zIndex: 2,
                  backgroundColor: tema.vars.palette.background.paper,
                },
                "& .MuiTableHead .MuiTableCell-root:first-of-type": {
                  zIndex: 3,
                },
              }
            : {}),
        })}
      >
        {caption ? (
          <Box
            component="caption"
            sx={
              legendaOculta
                ? somenteLeitor
                : {
                    captionSide: "bottom",
                    p: compacta ? 0.5 : 2,
                    color: "text.secondary",
                    typography: compacta ? "caption" : "body2",
                  }
            }
          >
            {legendaNaLarguraVisivel ? (
              <Box
                component="span"
                sx={{
                  display: "block",
                  position: "sticky",
                  insetInlineStart: 0,
                  // Limita a legenda à janela de rolagem sem alargar tabelas intrínsecas curtas.
                  maxInlineSize: "100cqi",
                  contain: "inline-size",
                  boxSizing: "border-box",
                  p: compacta ? 0.5 : 2,
                }}
              >
                {caption}
              </Box>
            ) : (
              caption
            )}
          </Box>
        ) : null}
        {children}
      </Table>
    </TableContainer>
  );
}
