"use client";

// Selos da barra superior, como o da última atualização, e a altura dela para os avisos.
import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import { dataNoFuso, horaNoFuso } from "@/domain/frequencia";
import { useAtualizadoEm } from "@/components/atualizacao/contexto-atualizacao";
import { cor, espaco, raio, tabular, tipo, truncar } from "@/theme/sistema";

/** Informa o fim do cabeçalho aos avisos, incluindo a área segura e linhas extras. */
export function medirCabecalhoParaAvisos(cabecalho: HTMLElement | null) {
  if (!cabecalho) return;
  const raiz = cabecalho.ownerDocument.documentElement;
  const propriedade = "--fim-cabecalho-aplicacao";
  const atualizar = () => {
    raiz.style.setProperty(propriedade, `${Math.ceil(cabecalho.getBoundingClientRect().bottom)}px`);
  };
  atualizar();
  const observador = new ResizeObserver(atualizar);
  observador.observe(cabecalho, { box: "border-box" });
  return () => {
    observador.disconnect();
    raiz.style.removeProperty(propriedade);
  };
}

export type TomSeloCabecalho = "neutro" | "presente" | "aviso" | "falta" | "justificada";

const TONS: Record<TomSeloCabecalho, { fundo: string; texto: string }> = {
  neutro: { fundo: cor.fundoNeutro, texto: cor.naSuperficieVariante },
  presente: { fundo: cor.presente, texto: cor.naPresente },
  aviso: { fundo: cor.aviso, texto: cor.naAviso },
  falta: { fundo: cor.falta, texto: cor.naFalta },
  justificada: { fundo: cor.justificada, texto: cor.naJustificada },
};

/** Pílula da barra superior: rótulo pequeno, com ícone opcional de 14 px. */
export function PilulaCabecalho({
  tom = "neutro",
  icone,
  children,
  titulo,
  mono = false,
}: {
  tom?: TomSeloCabecalho;
  icone?: ReactNode;
  children: ReactNode;
  titulo?: string;
  /** Texto em mono médio, como a hora da última atualização. */
  mono?: boolean;
}) {
  const { fundo, texto } = TONS[tom];
  return (
    <Box
      component="span"
      title={titulo}
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: espaco.xs,
        px: espaco.sm,
        py: "2px",
        minWidth: 0,
        borderRadius: raio.pilula,
        bgcolor: fundo,
        color: texto,
        ...(mono ? tipo.monoMedio : tipo.rotuloPequeno),
        ...tabular,
        ...truncar,
        flexShrink: 1,
      }}
    >
      {icone}
      {children}
    </Box>
  );
}

/** Data de hoje no fuso da escola, para decidir se a hora basta no selo. */
function hojeNoFuso(fuso: string): string {
  return dataNoFuso(new Date().toISOString(), fuso);
}

/** Selo padrão: hora da última leitura bem-sucedida da visão ativa. */
export function SeloAtualizado({ fuso }: { fuso: string }) {
  const instante = useAtualizadoEm();
  const hora = instante ? horaNoFuso(instante, fuso) : "";
  const data = instante ? dataNoFuso(instante, fuso) : "";
  if (!hora || !data) {
    return <PilulaCabecalho mono>Ainda não atualizado</PilulaCabecalho>;
  }
  const completo = `Atualizado em ${data} às ${hora}`;
  const texto = data === hojeNoFuso(fuso) ? `Atualizado às ${hora}` : completo;
  return (
    <PilulaCabecalho mono titulo={completo}>
      {texto}
    </PilulaCabecalho>
  );
}
