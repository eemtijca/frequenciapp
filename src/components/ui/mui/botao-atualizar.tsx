"use client";

// Botão de atualização ligado ao contexto da visão ativa, com estado ocupado e ajuda.
import Box from "@mui/material/Box";
import Tooltip from "@mui/material/Tooltip";
import type { SxProps, Theme } from "@mui/material/styles";
import { useContextoAtualizacao } from "@/components/atualizacao/contexto-atualizacao";
import { rotuloDaLeitura } from "@/lib/rotulo-leitura";
import { BotaoIcone, type VarianteBotao } from "./botao";
import { Simbolo } from "./simbolo";

export interface BotaoAtualizarProps {
  onAtualizar?: () => Promise<void> | void;
  ocupado?: boolean;
  disponivel?: boolean;
  rotulo?: string;
  /** Com o fuso da escola, a ajuda informa a hora da última leitura da visão ativa. */
  fuso?: string;
  variante?: VarianteBotao;
  sx?: SxProps<Theme>;
}

/** Atualização da tela atual, desabilitada quando a visão não registra recarga. */
export function BotaoAtualizar({
  onAtualizar,
  ocupado,
  disponivel,
  rotulo = "Atualizar tela",
  fuso,
  variante = "contorno",
  sx,
}: BotaoAtualizarProps) {
  const contexto = useContextoAtualizacao();
  const executar = onAtualizar ?? contexto?.atualizar;
  const carregando = ocupado ?? contexto?.ocupado ?? false;
  const ativo = disponivel ?? (onAtualizar !== undefined || contexto?.disponivel === true);
  const ajuda = carregando
    ? "Atualizando os dados da tela"
    : !ativo
      ? "Atualização indisponível nesta tela"
      : fuso
        ? `${rotulo}. ${rotuloDaLeitura(contexto?.atualizadoEm, fuso)}`
        : rotulo;

  return (
    <Tooltip title={ajuda} describeChild>
      <Box component="span" sx={{ display: "inline-flex", flexShrink: 0 }}>
        <BotaoIcone
          rotulo={rotulo}
          icone={<Simbolo nome="refresh" />}
          variante={variante}
          carregando={carregando}
          disabled={!ativo || carregando}
          onClick={() => void executar?.()}
          sx={sx}
        />
      </Box>
    </Tooltip>
  );
}
