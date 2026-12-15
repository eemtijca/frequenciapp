"use client";

// Botão de atualização ligado ao contexto da visão ativa, com estado ocupado e ajuda.
import Box from "@mui/material/Box";
import Tooltip from "@mui/material/Tooltip";
import type { SxProps, Theme } from "@mui/material/styles";
import { useContextoAtualizacao } from "@/components/atualizacao/contexto-atualizacao";
import { BotaoIcone, type TamanhoBotao, type VarianteBotao } from "./botao";
import { Simbolo } from "./simbolo";

export interface BotaoAtualizarProps {
  onAtualizar?: () => Promise<void> | void;
  ocupado?: boolean;
  disponivel?: boolean;
  rotulo?: string;
  variante?: VarianteBotao;
  tamanho?: TamanhoBotao;
  sx?: SxProps<Theme>;
}

/** Atualização da tela atual, desabilitada quando a visão não registra recarga. */
export function BotaoAtualizar({
  onAtualizar,
  ocupado,
  disponivel,
  rotulo = "Atualizar tela",
  variante = "contorno",
  tamanho = "medio",
  sx,
}: BotaoAtualizarProps) {
  const contexto = useContextoAtualizacao();
  const executar = onAtualizar ?? contexto?.atualizar;
  const carregando = ocupado ?? contexto?.ocupado ?? false;
  const ativo = disponivel ?? (onAtualizar !== undefined || contexto?.disponivel === true);
  const ajuda = carregando
    ? "Atualizando os dados da tela"
    : ativo
      ? rotulo
      : "Atualização indisponível nesta tela";

  return (
    <Tooltip title={ajuda} describeChild>
      <Box component="span" sx={{ display: "inline-flex", flexShrink: 0 }}>
        <BotaoIcone
          rotulo={rotulo}
          icone={<Simbolo nome="refresh" tamanho={18} peso={600} />}
          variante={variante}
          tamanho={tamanho}
          carregando={carregando}
          disabled={!ativo || carregando}
          onClick={() => void executar?.()}
          sx={sx}
        />
      </Box>
    </Tooltip>
  );
}
