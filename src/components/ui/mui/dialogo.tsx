"use client";

// Janela do sistema (ADR-113): título com frase de apoio, conteúdo rolável e ações que dividem
// a largura do rodapé, com foco contido e devolvido a quem abriu.
import { useId, type ReactNode } from "react";
import Box from "@mui/material/Box";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, tipo } from "@/theme/sistema";
import { BotaoIcone } from "./botao";
import { Simbolo } from "./simbolo";
import { SuperficieModal } from "./superficie-modal";

const RECUO = `${TOKENS_LAYOUT.dialogo.padding}px`;

export interface DialogoProps {
  aberto: boolean;
  /** Pedido de fechar pelo botão, por Escape ou por um toque fora da janela. */
  onFechar: () => void;
  /** Chamado depois da saída, quando a janela já deixou a tela. */
  onFechado?: (porPonteiro: boolean) => void;
  titulo: string;
  /** Frase de apoio, logo abaixo do título. */
  descricao?: ReactNode;
  children?: ReactNode;
  /** Botões do rodapé: os que não cabem lado a lado descem para a linha seguinte. */
  acoes?: ReactNode;
  /** Formulários longos ocupam a tela inteira no celular. */
  telaCheiaNoCelular?: boolean;
  /** Confirmações usam alertdialog; formulários usam dialog. */
  papel?: "dialog" | "alertdialog";
  /** Com uma operação em andamento, a janela não fecha. */
  ocupado?: boolean;
  /** Sem o botão Fechar, a saída fica por conta das ações do rodapé. */
  semFechar?: boolean;
  fecharNoVeu?: boolean;
  devolverFoco?: boolean;
}

export function Dialogo({
  titulo,
  descricao,
  children,
  acoes,
  papel = "dialog",
  semFechar = false,
  onFechar,
  ocupado = false,
  ...superficie
}: DialogoProps) {
  const id = useId();
  const tituloId = `${id}-titulo`;
  const descricaoId = `${id}-descricao`;
  const conteudoId = `${id}-conteudo`;
  const alerta = papel === "alertdialog";
  function fechar() {
    if (!ocupado) onFechar();
  }

  return (
    <SuperficieModal
      {...superficie}
      onFechar={fechar}
      alerta={alerta}
      ocupado={ocupado}
      rotuloId={tituloId}
      // O leitor de tela anuncia o que a confirmação lista, sem depender de navegar até lá.
      descricaoId={
        [descricao && descricaoId, alerta && children && conteudoId].filter(Boolean).join(" ") ||
        undefined
      }
      focoInicial={(dialogo) =>
        dialogo.querySelector<HTMLElement>(
          "[data-autofocus]:is(input, button):not(:disabled), [data-autofocus] input:not(:disabled)",
        )
      }
    >
      <Box
        sx={{
          display: "flex",
          flexShrink: 0,
          gap: espaco.md,
          p: `${espaco.lg} ${semFechar ? RECUO : espaco.lg} ${espaco.sm} ${RECUO}`,
        }}
      >
        <Box
          sx={{
            flex: 1,
            minWidth: 0,
            display: "grid",
            alignContent: "center",
            gap: "2px",
            overflowWrap: "anywhere",
          }}
        >
          <Box component="h2" id={tituloId} sx={{ m: 0, ...tipo.mancheteMedia }}>
            {titulo}
          </Box>
          {descricao && (
            <Box
              component="p"
              id={descricaoId}
              sx={{ m: 0, ...tipo.corpoMedio, color: cor.naSuperficieVariante }}
            >
              {descricao}
            </Box>
          )}
        </Box>
        {!semFechar && (
          <BotaoIcone
            rotulo="Fechar"
            variante="suave"
            icone={<Simbolo nome="close" />}
            disabled={ocupado}
            onClick={fechar}
          />
        )}
      </Box>
      {children && (
        <Box
          id={conteudoId}
          sx={{
            display: "flex",
            flexDirection: "column",
            flex: "1 1 auto",
            gap: espaco.md,
            minHeight: 0,
            // O respiro do topo guarda o anel de foco do primeiro campo.
            p: `${espaco.xs} ${RECUO} ${acoes ? espaco.sm : RECUO}`,
            overflowY: "auto",
            overscrollBehavior: "contain",
            "& > *": { flexShrink: 0 },
          }}
        >
          {children}
        </Box>
      )}
      {acoes && (
        <Box
          sx={{
            display: "flex",
            flexShrink: 0,
            flexWrap: "wrap",
            gap: "10px",
            p: `${espaco.md} ${RECUO} ${RECUO}`,
            "&& > *": { flex: "1 1 0", px: espaco.md, whiteSpace: "nowrap" },
          }}
        >
          {acoes}
        </Box>
      )}
    </SuperficieModal>
  );
}
