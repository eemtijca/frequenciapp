"use client";

// Selo contextual da barra superior: a visão ativa pode trocar o selo padrão
// de última atualização por um estado próprio, como o salvamento da chamada.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import Box from "@mui/material/Box";
import { dataNoFuso, horaNoFuso } from "@/domain/frequencia";
import { useAtualizadoEm } from "@/components/atualizacao/contexto-atualizacao";
import { cor, espaco, raio, tabular, tipo, truncar } from "@/theme/sistema";

type Variante = "amplo" | "compacto";

interface ContextoCabecalho {
  alvos: Readonly<Record<Variante, HTMLElement | null>>;
  definirAlvo: (variante: Variante, alvo: HTMLElement | null) => void;
  visaoAtiva: string;
  registradas: ReadonlyMap<string, number>;
  registrar: (visao: string) => () => void;
}

const Contexto = createContext<ContextoCabecalho | null>(null);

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

/** Provedor do selo da barra: guarda os destinos do portal e as visões com selo próprio. */
export function ProvedorCabecalho({
  visaoAtiva,
  children,
}: {
  visaoAtiva: string;
  children: ReactNode;
}) {
  const [alvos, setAlvos] = useState<Readonly<Record<Variante, HTMLElement | null>>>({
    amplo: null,
    compacto: null,
  });
  const definirAlvo = useCallback((variante: Variante, alvo: HTMLElement | null) => {
    setAlvos((atual) => (atual[variante] === alvo ? atual : { ...atual, [variante]: alvo }));
  }, []);
  const [registradas, setRegistradas] = useState<ReadonlyMap<string, number>>(() => new Map());
  const registrar = useCallback((visao: string) => {
    setRegistradas((atual) => {
      const proximo = new Map(atual);
      proximo.set(visao, (proximo.get(visao) ?? 0) + 1);
      return proximo;
    });
    return () =>
      setRegistradas((atual) => {
        const proximo = new Map(atual);
        const restante = (proximo.get(visao) ?? 1) - 1;
        if (restante > 0) proximo.set(visao, restante);
        else proximo.delete(visao);
        return proximo;
      });
  }, []);
  const valor = useMemo(
    () => ({ alvos, definirAlvo, visaoAtiva, registradas, registrar }),
    [alvos, definirAlvo, visaoAtiva, registradas, registrar],
  );
  return <Contexto.Provider value={valor}>{children}</Contexto.Provider>;
}

/**
 * Lugar do selo na barra: junto ao título no desktop (amplo) ou ao lado dos
 * botões no celular (compacto). Sem selo próprio da visão, mostra o padrão.
 */
export function LugarSeloCabecalho({
  variante,
  padrao = null,
}: {
  variante: Variante;
  padrao?: ReactNode;
}) {
  const contexto = useContext(Contexto);
  const definirAlvo = contexto?.definirAlvo;
  const ref = useCallback(
    (elemento: HTMLElement | null) => definirAlvo?.(variante, elemento),
    [definirAlvo, variante],
  );
  const proprio = contexto ? contexto.registradas.has(contexto.visaoAtiva) : false;
  return (
    <>
      <Box component="span" ref={ref} sx={{ display: "contents" }} />
      {proprio ? null : padrao}
    </>
  );
}

/**
 * Selo próprio da visão na barra superior. Só aparece enquanto a visão está
 * ativa; nas demais, a barra mostra o selo padrão de última atualização.
 * `compacto` é a versão curta do celular; sem ela, o selo amplo se repete.
 */
export function SeloDoCabecalho({
  visao,
  children,
  compacto,
}: {
  visao: string;
  children: ReactNode;
  compacto?: ReactNode;
}) {
  const contexto = useContext(Contexto);
  const registrar = contexto?.registrar;
  useEffect(() => registrar?.(visao), [registrar, visao]);
  if (!contexto || contexto.visaoAtiva !== visao) return null;
  const { amplo, compacto: alvoCompacto } = contexto.alvos;
  return (
    <>
      {amplo ? createPortal(children, amplo) : null}
      {alvoCompacto
        ? createPortal(compacto === undefined ? children : compacto, alvoCompacto)
        : null}
    </>
  );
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
