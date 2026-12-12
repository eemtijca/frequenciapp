"use client";

// Avisos globais em toast, com fila curta, repetição e leitura acessível.
import {
  createContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import Alert, { alertClasses } from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import "react-toastify/dist/ReactToastify.css";
import { ToastContainer, toast } from "react-toastify";
import "./avisos.css";
import { TOKENS_LAYOUT } from "@/theme/layout";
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

export function pausarAvisosDaSessao() {
  pausado = true;
  const publicos = avisos.filter((aviso) => aviso.publico);
  if (publicos.length === avisos.length) return;
  avisos = publicos;
  emitir();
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
    escopoAtivo = escopo;
    pausado = false;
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
        if (avisos.some((atual) => atual.chave === chave)) entrada.tentarDeNovo?.();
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

function ConteudoAviso({
  aviso,
  fechar,
  fecharProprio = false,
  comPapel = true,
}: {
  aviso: Aviso;
  fechar: () => void;
  fecharProprio?: boolean;
  comPapel?: boolean;
}) {
  const tentarDeNovo = aviso.tentarDeNovo;
  return (
    <Box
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

/** Provedor dos avisos: assina a fila, agenda a expiração e espelha tudo em toasts. */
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
    for (const aviso of avisosAtuais) {
      // A guarda é o conjunto de criados: um toast ainda na fila interna do
      // Toastify não está ativo, e chamá-lo de novo duplicaria a entrada.
      if (criados.current.has(aviso.chave)) continue;
      criados.current.add(aviso.chave);
      toast(
        (conteudo) => (
          <ConteudoAviso
            aviso={aviso}
            comPapel={false}
            fecharProprio
            fechar={() => {
              removerAviso(aviso.id, aviso.chave);
              conteudo.closeToast();
            }}
          />
        ),
        {
          toastId: aviso.chave,
          role: PAPEIS[aviso.severidade],
          type: aviso.severidade,
          autoClose: Math.max(1, aviso.expiraEm - Date.now()),
          icon: false,
          closeOnClick: false,
          pauseOnHover: true,
          pauseOnFocusLoss: false,
          onClose: () => {
            criados.current.delete(aviso.chave);
            removerAviso(aviso.id, aviso.chave);
          },
        },
      );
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
    <ToastContainer
      position="bottom-right"
      limit={LIMITE_AVISOS}
      newestOnTop={false}
      autoClose={false}
      closeOnClick={false}
      pauseOnHover
      pauseOnFocusLoss={false}
      draggable={false}
      closeButton={false}
    />
  );
}
