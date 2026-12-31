"use client";

// Avisos globais em toast, com fila curta, repetição e leitura acessível.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import Alert, { alertClasses } from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import "react-toastify/dist/ReactToastify.css";
import { ToastContainer, toast, type ToastTransitionProps } from "react-toastify";
import "./avisos.css";
import { assinarCamadaModal, obterModalAtivo, obterRaizFlutuante } from "@/theme/camada-modal";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { useAnimacoesDaInterface } from "@/theme/animacoes-da-interface";
import { movimento } from "@/theme/sistema";
import { publicarAltura } from "@/lib/publicar-altura";
import { Simbolo } from "./simbolo";

export type SeveridadeAviso = "success" | "info" | "error";

export interface Aviso {
  id: string;
  chave: number;
  publico?: boolean;
  severidade: SeveridadeAviso;
  titulo: string;
  descricao?: string;
  duracao: number;
  expiraEm: number;
  tentarDeNovo?: () => void;
}

export interface EntradaAviso {
  id?: string;
  severidade: SeveridadeAviso;
  titulo: string;
  descricao?: string;
  duracao?: number;
  tentarDeNovo?: () => void;
}

export const DURACOES_AVISO = {
  success: 8000,
  info: 6000,
  error: 8000,
} as const satisfies Record<SeveridadeAviso, number>;

export const LIMITE_AVISOS = 3;

const PAPEIS = {
  success: "status",
  info: "status",
  error: "alert",
} as const satisfies Record<SeveridadeAviso, "status" | "alert">;

const LEITURAS = {
  success: "polite",
  info: "polite",
  error: "assertive",
} as const satisfies Record<SeveridadeAviso, "polite" | "assertive">;

const ICONES = {
  success: "check_circle",
  info: "info",
  error: "error",
} as const satisfies Record<SeveridadeAviso, string>;

const AVISOS_VAZIOS: readonly Aviso[] = [];

let avisos: readonly Aviso[] = AVISOS_VAZIOS;
let sequencia = 0;
const ouvintes = new Set<() => void>();

// Sem sessão ativa, inclusive em montagens isoladas, só avisos públicos entram na fila.
let escopoAtivo: symbol | null = null;
let pausado = false;
export const ContextoEscopoAvisos = createContext<symbol | null>(null);

function limparAvisosPrivados() {
  const publicos = avisos.filter((aviso) => aviso.publico);
  if (publicos.length === avisos.length) return;
  avisos = publicos;
  emitir();
}

export function pausarAvisosDaSessao() {
  pausado = true;
  limparAvisosPrivados();
}

export function retomarAvisosDaSessao() {
  pausado = false;
}

export function encerrarAvisosDaSessao() {
  escopoAtivo = null;
  pausarAvisosDaSessao();
}

export function EscopoAvisosDaSessao({
  autenticado,
  children,
}: {
  autenticado: boolean;
  children: ReactNode;
}) {
  const [identidade] = useState(() => Symbol("sessão"));
  const escopo = autenticado ? identidade : null;
  useLayoutEffect(() => {
    const mudouEscopo = escopoAtivo !== escopo;
    escopoAtivo = escopo;
    pausado = false;
    if (mudouEscopo) limparAvisosPrivados();
    return () => {
      if (escopoAtivo === escopo) encerrarAvisosDaSessao();
    };
  }, [escopo]);
  return <ContextoEscopoAvisos.Provider value={escopo}>{children}</ContextoEscopoAvisos.Provider>;
}

function emitir(): void {
  for (const ouvinte of ouvintes) ouvinte();
}

function assinarAvisos(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  return () => {
    ouvintes.delete(ouvinte);
  };
}

/** Instantâneo atual da fila, estável entre publicações. */
export function obterAvisos(): readonly Aviso[] {
  return avisos;
}

export function obterAvisoVigente(chave: number): Aviso | undefined {
  return avisos.find((aviso) => aviso.chave === chave && aviso.expiraEm > Date.now());
}

function obterAvisosNoServidor(): readonly Aviso[] {
  return AVISOS_VAZIOS;
}

/** Publica um aviso privado apenas no escopo capturado pelo produtor. */
export function publicarAviso(entrada: EntradaAviso, escopo: symbol | null): string {
  return enfileirar(entrada, false, escopo);
}

export function publicarAvisoPublico(entrada: EntradaAviso): string {
  return enfileirar(entrada, true);
}

function enfileirar(entrada: EntradaAviso, publico: boolean, escopo: symbol | null = null): string {
  const chave = ++sequencia;
  const id = entrada.id ?? `aviso-${chave}`;
  if (!publico && (pausado || escopo === null || escopo !== escopoAtivo)) return id;
  const duracao = entrada.duracao ?? DURACOES_AVISO[entrada.severidade];
  const aviso: Aviso = {
    id,
    chave,
    publico,
    severidade: entrada.severidade,
    titulo: entrada.titulo,
    descricao: entrada.descricao,
    duracao,
    expiraEm: Date.now() + duracao,
    tentarDeNovo:
      entrada.tentarDeNovo &&
      (() => {
        if (obterAvisoVigente(chave)) entrada.tentarDeNovo?.();
      }),
  };
  const semRepetido = avisos.filter((atual) => atual.id !== id || atual.publico !== publico);
  avisos = [...semRepetido, aviso].slice(-LIMITE_AVISOS);
  emitir();
  return id;
}

/** Remove um aviso pelo identificador, sem efeito quando ele já saiu da fila. */
export function removerAviso(id: string, chave?: number): void {
  const restantes = avisos.filter(
    (atual) => atual.id !== id || (chave !== undefined && atual.chave !== chave),
  );
  if (restantes.length === avisos.length) return;
  avisos = restantes;
  emitir();
}

/** Esvazia a fila em limpezas explícitas e nos testes. */
export function limparAvisos(): void {
  if (avisos.length === 0) return;
  avisos = AVISOS_VAZIOS;
  emitir();
}

/** Alinha ícone e fechamento à mensagem, com a ação em uma linha independente. */
export function AvisoFlutuante({
  severidade,
  children,
  aoFechar,
  acao,
  sombra = false,
}: {
  severidade: SeveridadeAviso;
  children: ReactNode;
  aoFechar: () => void;
  acao?: { rotulo: string; executar: () => void };
  sombra?: boolean;
}) {
  return (
    <Alert
      severity={severidade}
      role={PAPEIS[severidade]}
      aria-live={LEITURAS[severidade]}
      aria-atomic="true"
      variant="standard"
      icon={<Simbolo nome={ICONES[severidade]} tamanho={20} />}
      sx={{
        width: "100%",
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr) auto",
        alignItems: "center",
        rowGap: 0.5,
        boxShadow: sombra ? "var(--template-palette-baseShadow)" : undefined,
        [`& .${alertClasses.icon}`]: { gridArea: "1 / 1", p: 0 },
        [`& .${alertClasses.message}`]: { display: "contents" },
        [`& .${alertClasses.action}`]: { gridArea: "1 / 3", m: 0, py: 0, pl: 1 },
      }}
      action={
        <IconButton
          color="inherit"
          aria-label="Fechar aviso"
          onClick={aoFechar}
          sx={{ width: TOKENS_LAYOUT.alvoToque, height: TOKENS_LAYOUT.alvoToque }}
        >
          <Simbolo nome="close" tamanho={18} />
        </IconButton>
      }
    >
      <Box sx={{ gridArea: "1 / 2", overflowWrap: "anywhere" }}>{children}</Box>
      {acao && (
        <Button
          color="inherit"
          size="small"
          onClick={acao.executar}
          sx={{
            gridArea: "2 / 2 / 3 / 4",
            justifySelf: "start",
            minWidth: TOKENS_LAYOUT.alvoToque,
            minHeight: TOKENS_LAYOUT.alvoToque,
          }}
        >
          {acao.rotulo}
        </Button>
      )}
    </Alert>
  );
}

/** Com a altura da pilha publicada, a tela rola o que está em foco para fora dos avisos. */
function publicarAlturaDaPilha(conteudo: HTMLElement | null) {
  const pilha = conteudo?.closest<HTMLElement>(".Toastify__toast-container");
  return pilha ? publicarAltura(pilha, "--altura-avisos") : undefined;
}

function ConteudoAviso({
  aviso,
  fechar,
  fecharProprio = false,
  comPapel = true,
  fechando = false,
}: {
  aviso: Aviso;
  fechar: () => void;
  fecharProprio?: boolean;
  comPapel?: boolean;
  fechando?: boolean;
}) {
  const tentarDeNovo = aviso.tentarDeNovo;
  return (
    <Box
      ref={publicarAlturaDaPilha}
      inert={fechando}
      role={comPapel ? PAPEIS[aviso.severidade] : undefined}
      aria-live={comPapel ? LEITURAS[aviso.severidade] : undefined}
      aria-atomic="true"
      sx={{
        display: "grid",
        gridTemplateColumns: fecharProprio ? "36px minmax(0, 1fr) auto" : "36px minmax(0, 1fr)",
        columnGap: 1.5,
        alignItems: "center",
        width: "100%",
      }}
    >
      <Box
        aria-hidden="true"
        className={`aviso-selo aviso-selo--${aviso.severidade}`}
        sx={{
          width: 36,
          height: 36,
          borderRadius: "50%",
          display: "grid",
          placeItems: "center",
          flexShrink: 0,
        }}
      >
        <Simbolo nome={ICONES[aviso.severidade]} tamanho={20} preenchido />
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography
          component="p"
          variant="subtitle2"
          sx={{ lineHeight: 1.35, overflowWrap: "anywhere" }}
        >
          {aviso.titulo}
        </Typography>
        {aviso.descricao && (
          <Typography
            component="p"
            variant="body2"
            color="text.secondary"
            sx={{ mt: 0.25, overflowWrap: "anywhere" }}
          >
            {aviso.descricao}
          </Typography>
        )}
      </Box>
      {tentarDeNovo && (
        <Button
          variant="text"
          size="small"
          onClick={() => {
            tentarDeNovo();
            fechar();
          }}
          sx={{
            gridArea: "2 / 2",
            justifySelf: "start",
            mt: 0.5,
            ml: -1,
            px: 1,
            minHeight: TOKENS_LAYOUT.alvoToque,
            color: "primary.main",
          }}
        >
          Tentar novamente
        </Button>
      )}
      {fecharProprio && (
        <IconButton
          aria-label="Fechar aviso"
          onClick={fechar}
          sx={{
            width: TOKENS_LAYOUT.alvoToque,
            height: TOKENS_LAYOUT.alvoToque,
            mr: -1,
          }}
        >
          <Simbolo nome="close" tamanho={18} />
        </IconButton>
      )}
    </Box>
  );
}

/** Um alerta da fila, com título, descrição, fechamento e ação de repetir. */
export function AvisoAlerta({ aviso, aoFechar }: { aviso: Aviso; aoFechar: () => void }) {
  return <ConteudoAviso aviso={aviso} fechar={aoFechar} fecharProprio />;
}

/** Mantém a árvore React no mesmo portal, acima da página ou do diálogo ativo. */
function CamadaAvisos({ children }: { children: ReactNode }) {
  const modal = useSyncExternalStore(assinarCamadaModal, obterModalAtivo, () => null);
  const [hospedeiro, setHospedeiro] = useState<HTMLDivElement | null>(null);
  const prepararHospedeiro = useCallback((alvo: HTMLSpanElement | null) => {
    if (!alvo) return;
    const no = alvo.ownerDocument.createElement("div");
    no.className = "aviso-camada";
    no.style.setProperty(
      "--aviso-fim-cabecalho",
      `var(--fim-cabecalho-aplicacao, calc(${TOKENS_LAYOUT.barra.celular}px + env(safe-area-inset-top, 0px)))`,
    );
    if (typeof no.showPopover === "function") no.popover = "manual";
    setHospedeiro(no);
    return () => no.remove();
  }, []);

  useLayoutEffect(() => {
    if (!hospedeiro) return;
    const destino = obterRaizFlutuante(modal);
    if (!destino) return;
    // O destino do portal React é estável: só o hospedeiro muda de camada.
    if (hospedeiro.parentElement !== destino) destino.append(hospedeiro);
    if (hospedeiro.popover && !hospedeiro.matches(":popover-open")) hospedeiro.showPopover();
  }, [hospedeiro, modal]);

  return (
    <>
      <span ref={prepararHospedeiro} hidden />
      {hospedeiro && createPortal(children, hospedeiro)}
    </>
  );
}

/** Aviso que permanece visível até uma decisão, como a atualização do PWA. */
export function AvisoPersistente({ children }: { children: ReactNode }) {
  return (
    <CamadaAvisos>
      <Box
        data-imprimir-ocultar=""
        sx={{
          position: "fixed",
          insetBlockStart: {
            xs: "calc(var(--aviso-fim-cabecalho) + 8px)",
            lg: `${TOKENS_LAYOUT.barra.desktop + 16}px`,
          },
          insetInlineEnd: { xs: "12px", lg: "24px" },
          width: "min(440px, calc(100vw - 24px))",
          pointerEvents: "auto",
          zIndex: 1200,
        }}
      >
        {children}
      </Box>
    </CamadaAvisos>
  );
}

const ContextoDoToast = createContext<{ aviso: Aviso; fechando: boolean } | null>(null);

function ConteudoDoToast({ fechar }: { fechar: () => void }) {
  const atual = useContext(ContextoDoToast);
  if (!atual) return null;
  return <ConteudoAviso {...atual} comPapel={false} fecharProprio fechar={fechar} />;
}

/** A fila do aplicativo é a autoridade até para toasts em transição. */
function TransicaoAviso({
  chave,
  children,
  isIn,
  nodeRef,
  done,
  playToast,
  preventExitTransition,
}: ToastTransitionProps & { chave: number }) {
  const aviso = useSyncExternalStore(
    assinarAvisos,
    () => obterAvisoVigente(chave),
    () => undefined,
  );
  const temAviso = aviso !== undefined;
  const { animacoesAtivas } = useAnimacoesDaInterface();
  const entrou = useRef(false);
  const concluir = useEffectEvent(() => {
    if (isIn) {
      entrou.current = true;
      playToast();
    } else {
      done();
      if (aviso) removerAviso(aviso.id, chave);
    }
  });
  useLayoutEffect(() => {
    if (isIn && (entrou.current || !temAviso)) return;
    const no = nodeRef.current;
    if (!animacoesAtivas || !no?.animate || (!isIn && preventExitTransition)) {
      concluir();
      return;
    }

    const fase = isIn ? movimento.entrada : movimento.saida;
    const quadros = isIn ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }];
    const animacao = no.animate(quadros, {
      duration: Number.parseFloat(fase.duracao),
      easing: fase.curva,
    });
    let vigente = true;
    const terminar = () => {
      if (vigente) concluir();
    };
    void animacao.finished.then(terminar, terminar);
    return () => {
      vigente = false;
      animacao.cancel();
    };
  }, [animacoesAtivas, isIn, nodeRef, preventExitTransition, temAviso]);

  if (!aviso) return null;
  return (
    <ContextoDoToast.Provider value={{ aviso, fechando: !isIn }}>
      {children}
    </ContextoDoToast.Provider>
  );
}

/** Provedor dos avisos: assina a fila, agenda a expiração e espelha a parte vigente. */
export function ProvedorAvisos() {
  const avisosAtuais = useSyncExternalStore(assinarAvisos, obterAvisos, obterAvisosNoServidor);
  const criados = useRef(new Set<number>());

  useEffect(() => {
    if (avisosAtuais.length === 0) return;
    const proximo = avisosAtuais.reduce(
      (menor, aviso) => Math.min(menor, aviso.expiraEm),
      Number.POSITIVE_INFINITY,
    );
    const espera = Math.max(0, proximo - Date.now());
    const temporizador = window.setTimeout(() => {
      const agora = Date.now();
      for (const aviso of avisosAtuais) {
        if (aviso.expiraEm <= agora) removerAviso(aviso.id, aviso.chave);
      }
    }, espera);
    return () => window.clearTimeout(temporizador);
  }, [avisosAtuais]);

  useEffect(() => {
    const chaves = new Set(avisosAtuais.map((atual) => atual.chave));
    for (const chave of [...criados.current]) {
      if (!chaves.has(chave)) {
        toast.dismiss(chave);
        criados.current.delete(chave);
      }
    }
    for (const { chave, severidade, expiraEm } of avisosAtuais) {
      const restante = expiraEm - Date.now();
      if (restante <= 0 || criados.current.has(chave)) continue;
      criados.current.add(chave);
      toast((conteudo) => <ConteudoDoToast fechar={() => conteudo.closeToast()} />, {
        toastId: chave,
        transition: (props) => <TransicaoAviso {...props} chave={chave} />,
        role: PAPEIS[severidade],
        type: severidade,
        autoClose: restante,
        icon: false,
      });
    }
  }, [avisosAtuais]);

  useEffect(
    () => () => {
      for (const chave of criados.current) toast.dismiss(chave);
      criados.current.clear();
    },
    [],
  );

  return (
    <CamadaAvisos>
      {/* Sem segunda fila: a de avisos já limita os itens visíveis. */}
      <ToastContainer
        position="bottom-right"
        newestOnTop={false}
        autoClose={false}
        closeOnClick={false}
        pauseOnHover
        pauseOnFocusLoss={false}
        draggable={false}
        closeButton={false}
      />
    </CamadaAvisos>
  );
}
