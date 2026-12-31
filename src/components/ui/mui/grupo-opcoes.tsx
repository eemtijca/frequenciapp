"use client";

// Grupo exclusivo de opções em pílulas, com semântica de rádio, teclado e alvo de 48 dp.
import type { KeyboardEvent } from "react";
import Box from "@mui/material/Box";
import ToggleButton from "@mui/material/ToggleButton";
import type { SxProps, Theme } from "@mui/material/styles";
import { ESTILO_ALVO_TOQUE } from "./alvo-toque";

export interface OpcaoGrupo<T extends string> {
  valor: T;
  rotulo: string;
  disabled?: boolean;
}

export interface GrupoOpcoesProps<T extends string> {
  rotulo: string;
  valor: T;
  opcoes: readonly OpcaoGrupo<T>[];
  onValor: (valor: T) => void;
  disabled?: boolean;
  sx?: SxProps<Theme>;
}

/** Opções mutuamente exclusivas em botões alternáveis, sem permitir desmarcar. */
export function GrupoOpcoes<T extends string>({
  rotulo,
  valor,
  opcoes,
  onValor,
  disabled = false,
  sx,
}: GrupoOpcoesProps<T>) {
  function aoTeclar(evento: KeyboardEvent<HTMLDivElement>) {
    if (disabled || evento.altKey || evento.shiftKey || evento.ctrlKey || evento.metaKey) return;
    const atual = opcoes.findIndex((opcao) => opcao.valor === valor);
    if (atual < 0 || opcoes.length === 0) return;
    const avancar = evento.key === "ArrowRight" || evento.key === "ArrowDown";
    const voltar = evento.key === "ArrowLeft" || evento.key === "ArrowUp";
    if (!avancar && !voltar && evento.key !== "Home" && evento.key !== "End") return;
    const inicio =
      evento.key === "Home"
        ? 0
        : evento.key === "End"
          ? opcoes.length - 1
          : avancar
            ? atual + 1
            : atual - 1;
    const passo = evento.key === "Home" || avancar ? 1 : -1;
    for (let tentativa = 0; tentativa < opcoes.length; tentativa += 1) {
      const indice = (inicio + tentativa * passo + opcoes.length) % opcoes.length;
      const opcao = opcoes[indice];
      if (opcao && !opcao.disabled) {
        onValor(opcao.valor);
        return;
      }
    }
  }

  return (
    <Box
      role="radiogroup"
      aria-label={rotulo}
      onKeyDown={aoTeclar}
      sx={[
        {
          display: "flex",
          flexWrap: "wrap",
          gap: 1,
          maxWidth: "100%",
          alignSelf: "flex-start",
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      {opcoes.map((opcao) => {
        const selecionada = opcao.valor === valor;
        return (
          <ToggleButton
            key={opcao.valor}
            value={opcao.valor}
            selected={selecionada}
            role="radio"
            aria-checked={selecionada}
            aria-pressed={undefined}
            disabled={disabled || opcao.disabled}
            onChange={() => {
              if (!selecionada) onValor(opcao.valor);
            }}
            sx={ESTILO_ALVO_TOQUE}
          >
            {opcao.rotulo}
          </ToggleButton>
        );
      })}
    </Box>
  );
}
