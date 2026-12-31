"use client";

// Campo de busca com ícone e limpeza acessível.
import type { ChangeEvent } from "react";
import InputAdornment from "@mui/material/InputAdornment";
import TextField from "@mui/material/TextField";
import type { SxProps, Theme } from "@mui/material/styles";
import { BotaoIcone } from "./botao";
import { Simbolo } from "./simbolo";

export interface BarraBuscaProps {
  id: string;
  valor: string;
  onValor: (valor: string) => void;
  placeholder: string;
  rotulo?: string;
  sx?: SxProps<Theme>;
}

/** Busca controlada com lupa, limpeza e rótulo acessível no próprio campo. */
export function BarraBusca({
  id,
  valor,
  onValor,
  placeholder,
  rotulo = placeholder,
  sx,
}: BarraBuscaProps) {
  function alterar(evento: ChangeEvent<HTMLInputElement>) {
    onValor(evento.target.value);
  }

  return (
    <TextField
      id={id}
      type="search"
      value={valor}
      onChange={alterar}
      placeholder={placeholder}
      autoComplete="off"
      fullWidth
      slotProps={{
        htmlInput: {
          "aria-label": rotulo,
          spellCheck: false,
        },
        input: {
          startAdornment: (
            <InputAdornment position="start">
              <Simbolo nome="search" tamanho={18} />
            </InputAdornment>
          ),
          endAdornment: valor ? (
            <InputAdornment position="end">
              <BotaoIcone
                rotulo="Limpar busca"
                icone={<Simbolo nome="close" />}
                variante="texto"
                tamanho="pequeno"
                edge="end"
                onClick={() => onValor("")}
              />
            </InputAdornment>
          ) : undefined,
        },
      }}
      sx={[
        (theme) => ({
          minWidth: 0,
          "& .MuiInputAdornment-root": {
            color: theme.vars.palette.text.secondary,
          },
          "& input[type='search']::-webkit-search-cancel-button": {
            display: "none",
          },
          "& input[type='search']::-webkit-search-decoration": {
            display: "none",
          },
        }),
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    />
  );
}
