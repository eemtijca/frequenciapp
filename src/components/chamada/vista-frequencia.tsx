"use client";

// Chamada diária numerada: presença por padrão, F marca a falta e oferece as justificativas.
// O dia aberto, o conflito por revisão e o bloqueio após salvar são preservados.
import {
  mesmasJustificativasAntecipadas,
  type JustificativaAntecipada,
  type RevisaoJustificativaAntecipada,
} from "@/domain/justificativas-antecipadas";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Collapse from "@mui/material/Collapse";
import Fade from "@mui/material/Fade";
import Grid from "@mui/material/Grid";
import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import Paper from "@mui/material/Paper";
import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { type Theme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useAnimacoesDaInterface } from "@/theme/animacoes-da-interface";
import { useAvisosDaSessao } from "@/lib/avisos";
import { estadoDeErro } from "@/lib/estado-http";
import { chaveRascunho } from "@/lib/rascunho-chamada";
import { estilosMarca } from "@/components/chamada/estilos-marca";
import { useReferenciaDaSessao } from "@/components/entrada/transicao-sessao";
import { ouvirBeneficiosMudaram } from "@/lib/eventos-beneficios";
import type {
  AcumuladoAluno,
  Aluno,
  Configuracoes,
  Frequencia,
  JustificativaConfigurada,
  ResumoAcumulado,
  Turma,
} from "@/domain/frequencia";
import {
  alunoDesistenteNoDia,
  dataNoFuso,
  diaDaSemanaIso,
  diasDoMes,
  exibirOrigemNaChamada,
  horaNoFuso,
  horariosDaChamada,
  JUSTIFICATIVA_OUTROS,
  nomeNaChamada,
  rotuloDiaSemana,
  rotuloJustificativa,
  type FaltaAluno,
  ultimoDiaDeChamada,
} from "@/domain/frequencia";
import { temCapacidade, type Identidade } from "@/domain/usuarios";
import { pedir, corpoJson, ErroApi } from "@/lib/api-cliente";
import { AlertaCompacto, TelaEstado, type VarianteEstado } from "@/components/ui/mui/tela-estado";
import { AtualizadoDaVisao } from "@/components/ui/mui/atualizado-em";
import { Botao, BotaoIcone } from "@/components/ui/mui/botao";
import { Campo } from "@/components/ui/mui/campo";
import { CampoTexto } from "@/components/ui/mui/text-field";
import { CirculosAcumulado, fraseAcumulado } from "@/components/ui/mui/circulo-contagem";
import { Dialogo } from "@/components/ui/mui/dialogo";
import { DialogoConfirmacao } from "@/components/ui/mui/dialogo-confirmacao";
import { Selecionar } from "@/components/ui/mui/selecionar";
import { Selo } from "@/components/ui/mui/selo";
import { SeletorPeriodo } from "@/components/ui/seletor-periodo";
import { EstadoVazio } from "@/components/layout/estado-vazio";
import { ESPACAMENTO_LATERAL_CONTEUDO, LayoutConteudo } from "@/components/layout/layout-conteudo";
import { useLeituraDaVisao } from "@/components/layout/quadro-das-visoes";
import { VistaResumoSemana } from "@/components/chamada/resumo-semana";
import { SeletorTurmaChamada } from "@/components/chamada/seletor-turma-chamada";
import { useNavegacaoDoDia } from "@/lib/navegacao-do-dia";
import { useAcoesPorChave } from "@/lib/use-acao-unica";
import { bloqueioDoPeriodo, feriadoNaData, type Feriado } from "@/domain/calendario-letivo";
import type { AlertaFrequenciaBeneficio } from "@/domain/beneficios-frequencia";
import { AvisoBeneficioFrequencia } from "@/components/chamada/aviso-beneficio-frequencia";
import { useAtualizacaoTela } from "@/components/atualizacao/contexto-atualizacao";
import { TextoDeCarregamento } from "@/components/ui/mui/texto-de-carregamento";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { verde } from "@/theme/paleta";
import {
  cor,
  espaco,
  noEscuro,
  raio,
  sombraSoNoClaro,
  tipo,
  transicaoCores,
} from "@/theme/sistema";
import { PilulaCabecalho, SeloDoCabecalho } from "@/components/layout/cabecalho";
import { Simbolo } from "../ui/mui/simbolo";

type FaseDaRevisao = "fechada" | "revisao" | "verificando" | "transicao" | "historica";

type Filtro = "todos" | "faltas" | "justificadas" | "presentes";

interface Props {
  usuario: Identidade;
  ativo: boolean;
  turmas: Turma[];
  alunos: Aluno[];
  diaCorrente: string;
  fuso: string;
  alvo: { dia: string; turmaId: string } | null;
  configuracoes: Configuracoes;
  catalogoJustificativas: JustificativaConfigurada[];
  versaoFrequencias: number;
  onFrequenciasMudaram: (mes: string) => Promise<void>;
  onPendencia: (visoes: "chamada"[]) => void;
  onAbrirGestao?: () => void;
}

interface Rascunho {
  versao: 3;
  faltas: FaltaAluno[];
  revisao: number;
  sabadoLetivo?: boolean;
  justificativasAntecipadas?: RevisaoJustificativaAntecipada[];
}

/** Converte as faltas agrupadas do servidor em mapa por aluno. */
function paraAusencias(faltas: FaltaAluno[]): Map<string, Set<string>> {
  const mapa = new Map<string, Set<string>>();
  for (const falta of faltas) {
    mapa.set(falta.alunoId, new Set(falta.horarios));
  }
  return mapa;
}

function paraJustificativas(faltas: FaltaAluno[]): Map<string, string> {
  const mapa = new Map<string, string>();
  for (const falta of faltas) {
    if (falta.justificativa) mapa.set(falta.alunoId, falta.justificativa);
  }
  return mapa;
}

function paraObservacoes(faltas: FaltaAluno[]): Map<string, string> {
  const mapa = new Map<string, string>();
  for (const falta of faltas) {
    if (falta.observacao) mapa.set(falta.alunoId, falta.observacao);
  }
  return mapa;
}

const VISUALMENTE_OCULTO = {
  position: "absolute",
  width: "1px",
  height: "1px",
  padding: 0,
  margin: "-1px",
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
} as const;

/**
 * Tom da linha da chamada, já composto sobre o cartão: falta e falta justificada
 * a 20% no celular e 25% no desktop; no escuro, contêiner de erro a 25%.
 */
const TOM_LINHA = {
  F: { celular: "#FFF9F9", desktop: "#FFF8F8", escuro: "#371615" },
  FJ: { celular: "#F8FBFF", desktop: "#F6FAFF" },
} as const;

/** Coluna do número da chamada e o espaço até o conteúdo, usados também no recuo do avatar. */
const COLUNA_NUMERO = { largura: "24px", avatarSm: "32px", avatarLg: "36px" } as const;

/** Recuo do subtítulo da linha: avatar de 36 px mais o espaço de 12 px até o nome. */
const RECUO_SUBTITULO = "48px";

/** Setas da data: 36 px no desktop, como na referência, e o alvo de toque no celular. */
const TAMANHO_SETA_DATA = { xs: TOKENS_LAYOUT.alvoToque, lg: 36 } as const;

/**
 * Filtros Todos/Faltas: pílula de 32 px como na referência, com a área de toque
 * estendida a 48 px no celular sem aumentar o desenho.
 */
const ALVO_FILTRO = {
  position: "relative",
  [`@media (max-width: ${TOKENS_LAYOUT.breakpoints.lg - 0.05}px)`]: {
    "&::before": {
      content: '""',
      position: "absolute",
      left: 0,
      right: 0,
      top: -(TOKENS_LAYOUT.alvoToque - 32) / 2,
      bottom: -(TOKENS_LAYOUT.alvoToque - 32) / 2,
    },
  },
} as const;

/** Pílula de contagem do mês ("1 F", "0 FJ") com a leitura por extenso no leitor de tela. */
function PilulaMes({ valor, falta }: { valor: number; falta: "F" | "FJ" }) {
  const legenda =
    falta === "F"
      ? `${valor} ${valor === 1 ? "falta" : "faltas"}`
      : `${valor} ${valor === 1 ? "falta justificada" : "faltas justificadas"}`;
  return (
    <Box
      component="span"
      role="img"
      aria-label={legenda}
      title={legenda}
      sx={{
        display: "inline-flex",
        alignItems: "center",
        px: { xs: "6px", lg: espaco.sm },
        py: "2px",
        borderRadius: raio.pilula,
        bgcolor: falta === "F" ? cor.falta : cor.justificada,
        color: falta === "F" ? cor.naFalta : cor.naJustificada,
        ...tipo.rotuloPequeno,
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
      }}
    >
      <span aria-hidden="true">
        {valor} {falta}
      </span>
    </Box>
  );
}

function BarraSalvamento({ children, ref }: { children: ReactNode; ref: Ref<HTMLElement> }) {
  // No celular, barra ancorada acima da navegação; no desktop, rodapé do cartão Resumo da turma.
  return (
    <Paper
      component="footer"
      ref={ref}
      aria-label="Barra de salvamento"
      elevation={0}
      sx={(theme) => ({
        position: { xs: "sticky", lg: "static" },
        // A raiz do aplicativo e a navegação já tratam a área segura inferior.
        bottom: { xs: `${TOKENS_LAYOUT.barra.inferior}px`, lg: "auto" },
        // Com poucos alunos, a barra desce até a navegação em vez de parar sob a lista.
        marginTop: { xs: "auto", lg: 0 },
        zIndex: theme.zIndex.appBar,
        display: "flex",
        flexWrap: { lg: "wrap" },
        alignItems: "center",
        gap: espaco.sm,
        mx: { xs: "-16px", sm: "-24px", lg: 0 },
        borderRadius: 0,
        paddingTop: { xs: "4px", lg: espaco.md },
        paddingLeft: { xs: "calc(8px + env(safe-area-inset-left, 0px))", lg: 0 },
        paddingRight: { xs: "calc(8px + env(safe-area-inset-right, 0px))", lg: 0 },
        paddingBottom: { xs: "4px", lg: 0 },
        border: 0,
        borderTop: `1px solid ${cor.contornoVariante}`,
        backgroundColor: { xs: cor.fundoCartao, lg: "transparent" },
        [theme.breakpoints.down("lg")]: sombraSoNoClaro,
      })}
    >
      {children}
    </Paper>
  );
}

export default function VistaFrequencia({
  usuario,
  ativo,
  turmas,
  alunos,
  diaCorrente,
  fuso,
  alvo,
  configuracoes,
  catalogoJustificativas,
  versaoFrequencias,
  onFrequenciasMudaram,
  onPendencia,
  onAbrirGestao,
}: Props) {
  const { avisarSucesso, publicarAviso } = useAvisosDaSessao();
  const referenciaSessao = useReferenciaDaSessao();
  const podeAdministrar = temCapacidade(usuario.papel, "administrar");
  const temTurmas = turmas.length > 0;
  const [turmaId, setTurmaId] = useState(() => alvo?.turmaId ?? turmas[0]?.id ?? "");
  // No domingo, a abertura é o resumo da semana encerrada. Um atalho de
  // histórico continua abrindo o dia pedido, nunca o resumo.
  const nav = useNavegacaoDoDia({
    diaCorrente,
    max: diaCorrente,
    diaInicial: alvo?.dia ?? null,
    domingoComoResumo: true,
  });
  const [calendarioAberto, setCalendarioAberto] = useState(false);
  const dia = nav.dia;
  const [ausencias, setAusencias] = useState<Map<string, Set<string>>>(new Map());
  const [justificativas, setJustificativas] = useState<Map<string, string>>(new Map());
  const [justificativaAberta, setJustificativaAberta] = useState<string | null>(null);
  const [observacoes, setObservacoes] = useState<Map<string, string>>(new Map());
  const [aulasAbertas, setAulasAbertas] = useState<string | null>(null);
  const [resumoAberto, setResumoAberto] = useState(false);
  const [sabadoDesbloqueado, setSabadoDesbloqueado] = useState<string | null>(null);
  const idResumo = useId();
  const listaAlunosRef = useRef<HTMLUListElement>(null);
  const gradeDiariaRef = useRef<HTMLDivElement>(null);
  const colunaAlunosRef = useRef<HTMLDivElement>(null);
  const barraSalvamentoRef = useRef<HTMLElement>(null);
  const focoDaBarraRef = useRef<string | null>(null);
  const gatilhoDaRevisaoRef = useRef<HTMLButtonElement | null>(null);
  const gatilhoDoDescarteRef = useRef<HTMLButtonElement | null>(null);
  const [revisaoSalva, setRevisaoSalva] = useState(0);
  const [edicaoLiberada, setEdicaoLiberada] = useState(false);
  // Lista gravada da chamada; nula enquanto o dia não foi salvo.
  const [listaGravada, setListaGravada] = useState<string[] | null>(null);
  const [frequenciasDoDia, setFrequenciasDoDia] = useState<{
    chave: string;
    frequencias: Frequencia[];
    feriado?: Feriado | null;
    nomeFeriadoNoCadastro: string;
  } | null>(null);
  const [atualizadoEm, setAtualizadoEm] = useState("");
  const [carregando, setCarregando] = useState(() => !nav.resumo);
  const [salvando, setSalvando] = useState(false);
  const [sujo, setSujo] = useState(false);
  const [erro, setErro] = useState("");
  const [erroVariante, setErroVariante] = useState<VarianteEstado>("indisponivel");
  const [conflito, setConflito] = useState(false);
  const [faseDaRevisao, setFaseDaRevisao] = useState<FaseDaRevisao>("fechada");
  const [listaRevisada, setListaRevisada] = useState<string[] | null>(null);
  const [erroVerificacao, setErroVerificacao] = useState("");
  const [descartarAberto, setDescartarAberto] = useState(false);
  const [desbloqueio, setDesbloqueio] = useState<"chamada" | "sabado" | null>(null);
  const [filtro, setFiltro] = useState<Filtro>("todos");
  const justificativasAntecipadasRef = useRef<RevisaoJustificativaAntecipada[]>([]);
  const [recarregar, setRecarregar] = useState(0);
  const chaveCarregada = useRef("");
  const falhaRascunho = useRef("");
  const [motivoHistorico, setMotivoHistorico] = useState("");
  const [erroHistorico, setErroHistorico] = useState("");
  const semMovimento = !useAnimacoesDaInterface().animacoesAtivas;
  const painelLateral = useMediaQuery((tema: Theme) => tema.breakpoints.up("lg"));

  const restaurarFocoDaBarra = useCallback((acao: string | null | undefined) => {
    if (acao !== "salvar" && acao !== "descartar") return;
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      barraSalvamentoRef.current
        ?.querySelector<HTMLButtonElement>(`button[data-acao-barra="${acao}"]:not(:disabled)`)
        ?.focus({ preventScroll: true });
    });
  }, []);

  const registrarBarraSalvamento = useCallback(
    (barra: HTMLElement | null) => {
      if (!barra) {
        const foco = document.activeElement;
        focoDaBarraRef.current =
          foco instanceof HTMLButtonElement && barraSalvamentoRef.current?.contains(foco)
            ? (foco.dataset.acaoBarra ?? null)
            : null;
      }
      barraSalvamentoRef.current = barra;
      if (barra) {
        restaurarFocoDaBarra(focoDaBarraRef.current);
        focoDaBarraRef.current = null;
      }
    },
    [restaurarFocoDaBarra],
  );

  function restaurarGatilhoSeMoveu(gatilho: HTMLButtonElement | null) {
    // No mesmo layout, o diálogo do MUI já devolve o foco ao botão original.
    if (gatilho && !gatilho.isConnected) restaurarFocoDaBarra(gatilho.dataset.acaoBarra);
  }

  useEffect(() => {
    if (!ativo || nav.resumo || !temTurmas) return;
    const grade = gradeDiariaRef.current;
    const coluna = colunaAlunosRef.current;
    const barra = barraSalvamentoRef.current;
    const rolagem = grade?.closest<HTMLElement>('[data-pager="principal"] > section');
    if (!grade || !coluna || !barra || !rolagem) return;

    let quadro = 0;
    let aviso: HTMLElement | null = null;
    const folga = 8;
    const reserva = "--reserva-aviso-chamada";
    const alturaVisivel = "--altura-visivel-chamada";
    const alturaBarra = "--altura-barra-chamada";
    const raiz = document.documentElement;
    const cruzaNaHorizontal = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right;

    const medir = () => {
      quadro = 0;
      if (!painelLateral) {
        rolagem.style.setProperty(alturaVisivel, `${rolagem.clientHeight}px`);
        // O aviso usa esta altura para ficar acima da barra; meça-o só depois.
        raiz.style.setProperty(alturaBarra, `${barra.offsetHeight}px`);
      }
      const limites = rolagem.getBoundingClientRect();
      const rodape = barra.getBoundingClientRect();
      const sobreposicao = aviso?.getBoundingClientRect();
      const caixaColuna = coluna.getBoundingClientRect();
      // A barra não se move: a lista ganha no fim o espaço que o aviso cobre.
      const fundo = painelLateral ? limites.bottom : rodape.top;
      const espaco =
        sobreposicao?.height && cruzaNaHorizontal(caixaColuna, sobreposicao)
          ? Math.min(sobreposicao.height + 2 * folga, Math.max(0, fundo - sobreposicao.top + folga))
          : 0;
      rolagem.style.setProperty(reserva, `${espaco}px`);

      const foco = document.activeElement;
      if (
        !(foco instanceof HTMLElement) ||
        !grade.contains(foco) ||
        barra.contains(foco) ||
        !foco.matches(":focus-visible")
      ) {
        return;
      }
      const controle = foco.matches("[data-marcar-falta]")
        ? (foco.closest("[data-faixa-toque]") ?? foco)
        : foco;
      const caixaBarra = barra.getBoundingClientRect();
      const limiteInferior = (caixa: DOMRect) => {
        const topo = cruzaNaHorizontal(caixa, caixaBarra) ? caixaBarra.top : limites.bottom;
        return sobreposicao?.height && cruzaNaHorizontal(caixa, sobreposicao)
          ? Math.min(topo, sobreposicao.top)
          : topo;
      };
      const linha = foco.closest("li");
      const caixaLinha =
        linha && listaAlunosRef.current?.contains(linha) ? linha.getBoundingClientRect() : null;
      // Quando cabe, preserve a linha inteira, inclusive justificativa e aulas.
      // Uma linha maior que a área livre não deve deslocar o foco para fora dela.
      const caixa =
        caixaLinha && caixaLinha.height + folga <= limiteInferior(caixaLinha) - limites.top
          ? caixaLinha
          : controle.getBoundingClientRect();
      const topo = limiteInferior(caixa);
      if (caixa.top < limites.bottom && caixa.top > limites.top && caixa.bottom + folga > topo) {
        // Mova só o necessário, sem trocar o elemento focado.
        rolagem.scrollTop += Math.min(caixa.bottom + folga - topo, caixa.top - limites.top);
      }
    };
    const agendar = () => {
      if (!quadro) quadro = requestAnimationFrame(medir);
    };
    const tamanhos = new ResizeObserver(agendar);
    const acompanharAviso = () => {
      // O aviso global vive na árvore do aplicativo; só a Chamada em uso reserva espaço para ele.
      const atual = document.querySelector<HTMLElement>(".Toastify__toast-container");
      if (aviso !== atual) {
        if (aviso) tamanhos.unobserve(aviso);
        aviso = atual;
        if (aviso) tamanhos.observe(aviso);
      }
      agendar();
    };
    const montagem = new MutationObserver(acompanharAviso);
    montagem.observe(document.body, { childList: true, subtree: true });
    tamanhos.observe(rolagem);
    tamanhos.observe(barra);
    tamanhos.observe(coluna);
    grade.addEventListener("focusin", agendar);
    window.addEventListener("resize", agendar);
    acompanharAviso();
    return () => {
      montagem.disconnect();
      tamanhos.disconnect();
      grade.removeEventListener("focusin", agendar);
      window.removeEventListener("resize", agendar);
      cancelAnimationFrame(quadro);
      rolagem.style.removeProperty(reserva);
      rolagem.style.removeProperty(alturaVisivel);
      raiz.style.removeProperty(alturaBarra);
    };
  }, [ativo, nav.resumo, temTurmas, painelLateral]);

  const atualizarTela = useCallback(() => {
    if (sujo) {
      publicarAviso({
        id: "chamada-atualizar-sujo",
        severidade: "info",
        titulo: "Salve ou descarte as alterações antes de atualizar.",
      });
      return;
    }
    setRecarregar((valor) => valor + 1);
  }, [sujo, publicarAviso]);
  const marcarChamadaAtualizada = useAtualizacaoTela("chamada", atualizarTela);

  // Sincroniza quando o histórico pede para abrir uma frequência específica.
  // A prop é comparada durante o render, como o React recomenda para estado
  // derivado, em vez de um efeito que marca o estado depois da pintura.
  const [alvoAnterior, setAlvoAnterior] = useState(alvo);
  if (alvo !== alvoAnterior) {
    setAlvoAnterior(alvo);
    if (alvo) {
      setTurmaId(alvo.turmaId);
      setCarregando(true);
      nav.escolherDia(ultimoDiaDeChamada(alvo.dia));
    }
  }

  // Seleciona a primeira turma quando nada foi escolhido ainda.
  const primeiraTurma = turmas[0];
  if (turmaId === "" && primeiraTurma !== undefined) setTurmaId(primeiraTurma.id);

  const turma = turmas.find((t) => t.id === turmaId);
  const turmasDoResumo = useMemo(() => (turma ? [turma] : []), [turma]);
  const chave = `${dia}|${turmaId}`;
  const chaveDoRascunho = chaveRascunho(usuario.id, referenciaSessao, dia, turmaId);
  // A decisão não pode sobreviver à troca da turma, do dia, da visão ou da sessão.
  const escopoRevisao = useMemo(
    () => ({
      chave,
      ativo,
      resumo: nav.resumo,
      usuarioId: usuario.id,
      referenciaSessao,
      recarregar,
      publicarAviso,
    }),
    [chave, ativo, nav.resumo, usuario.id, referenciaSessao, recarregar, publicarAviso],
  );
  const controleRevisao = useRef<{ cancelamento: AbortController; geracao: number } | null>(null);
  const { executar: executarRevisaoPorChave } = useAcoesPorChave();
  useLayoutEffect(() => {
    const cancelamento = new AbortController();
    const geracao = (controleRevisao.current?.geracao ?? 0) + 1;
    controleRevisao.current = { cancelamento, geracao };
    return () => {
      cancelamento.abort();
      // Activity desconecta o efeito sem remover o estado da Chamada.
      setSalvando(false);
      setFaseDaRevisao("fechada");
      setListaRevisada(null);
      setErroVerificacao("");
      setMotivoHistorico("");
      setErroHistorico("");
    };
  }, [escopoRevisao]);

  const ehSabado = diaDaSemanaIso(dia) === 6;
  const leituraConfirmada = frequenciasDoDia?.chave === chave;
  useLeituraDaVisao(
    ativo &&
      !nav.resumo &&
      dia !== "" &&
      turmaId !== "" &&
      temTurmas &&
      (carregando || (!leituraConfirmada && !erro)),
  );
  const feriadoCadastrado = feriadoNaData(configuracoes.feriados, dia);
  const nomeFeriadoNoCadastro = feriadoCadastrado?.nome ?? "";
  const feriado =
    leituraConfirmada &&
    frequenciasDoDia.nomeFeriadoNoCadastro === nomeFeriadoNoCadastro &&
    frequenciasDoDia.feriado !== undefined
      ? frequenciasDoDia.feriado
      : feriadoCadastrado;
  // Só a chamada ainda não salva é barrada; correções do histórico continuam.
  const motivoPeriodo =
    leituraConfirmada && revisaoSalva === 0
      ? bloqueioDoPeriodo(configuracoes.periodosLetivos, dia)
      : null;
  const temAulasAtivas = turma?.horarios.some((aula) => aula.ativo) ?? false;
  // Todo sábado começa bloqueado, mesmo com aula na grade: só o botão libera.
  // Uma chamada já salva ou um rascunho recuperado mantêm a liberação.
  const sabadoLiberado =
    ehSabado &&
    leituraConfirmada &&
    (sabadoDesbloqueado === chave ||
      frequenciasDoDia.frequencias.some((item) => item.turmaId === turmaId));

  // Carrega as chamadas do dia, seleciona a turma e recupera o rascunho local.
  // O reinício do estado e o aviso de carregando vêm antes da busca: nenhuma
  // marca do dia anterior pode aparecer enquanto a chamada nova não chega.
  const escopoLeitura = useMemo(
    () => ({
      chave,
      recarregar,
      chaveDoRascunho,
      dia,
      turmaId,
      turma,
      nomeFeriadoNoCadastro,
      resumo: nav.resumo,
      marcarChamadaAtualizada,
      publicarAviso,
    }),
    [
      chave,
      recarregar,
      chaveDoRascunho,
      dia,
      turmaId,
      turma,
      nomeFeriadoNoCadastro,
      nav.resumo,
      marcarChamadaAtualizada,
      publicarAviso,
    ],
  );
  const leituraAplicada = useRef<typeof escopoLeitura | null>(null);
  // A regra set-state-in-effect não distingue esse caso, registrado no ADR 047.
  /* eslint-disable react-hooks/set-state-in-effect -- reinício do estado antes da busca da chamada (ADR 047) */
  useEffect(() => {
    // Reconectar depois de ocultar a sessão não substitui a edição em memória.
    if (leituraAplicada.current === escopoLeitura) return;
    const {
      chave,
      chaveDoRascunho,
      dia,
      turmaId,
      turma,
      nomeFeriadoNoCadastro,
      resumo,
      marcarChamadaAtualizada,
      publicarAviso,
    } = escopoLeitura;
    if (resumo) return;
    if (!dia || !turmaId) {
      setCarregando(false);
      setErro("");
      setConflito(false);
      return;
    }
    let viva = true;
    setCarregando(true);
    setSabadoDesbloqueado(null);
    setFrequenciasDoDia(null);
    setErro("");
    setConflito(false);
    setSujo(false);
    setFiltro("todos");
    setAusencias(new Map());
    setJustificativas(new Map());
    setObservacoes(new Map());
    setAulasAbertas(null);
    setResumoAberto(false);
    setRevisaoSalva(0);
    setEdicaoLiberada(false);
    setListaGravada(null);
    setAtualizadoEm("");
    chaveCarregada.current = chave;

    pedir<{
      frequencias: Frequencia[];
      feriado?: Feriado | null;
      justificativasAntecipadas?: JustificativaAntecipada[];
    }>(`/api/frequencias?dia=${dia}`)
      .then((dados) => {
        if (!viva) return;
        const frequencias = dados.frequencias.filter((item) => item.dia === dia);
        const frequencia = frequencias.find((item) => item.turmaId === turmaId) ?? null;
        leituraAplicada.current = escopoLeitura;
        setFrequenciasDoDia({ chave, frequencias, feriado: dados.feriado, nomeFeriadoNoCadastro });
        marcarChamadaAtualizada();
        const agendadas = frequencia
          ? []
          : (dados.justificativasAntecipadas ?? []).filter((j) => j.turmaId === turmaId);
        justificativasAntecipadasRef.current = agendadas.map(({ id, revisao }) => ({
          id,
          revisao,
        }));
        const propostas = agendadas.map((j) => ({
          alunoId: j.alunoId,
          horarios: turma ? horariosDaChamada(turma.horarios, dia, true).map((h) => h.id) : [],
          justificativa: j.justificativa,
          observacao: j.observacao ?? undefined,
        }));
        const faltasIniciais = frequencia?.faltas ?? propostas;
        setAusencias(paraAusencias(faltasIniciais));
        setJustificativas(paraJustificativas(faltasIniciais));
        setObservacoes(paraObservacoes(faltasIniciais));
        setRevisaoSalva(frequencia?.revisao ?? 0);
        setListaGravada(frequencia?.alunos ?? null);
        setAtualizadoEm(frequencia?.atualizadoEm ?? "");

        if (!chaveDoRascunho) return;
        try {
          const bruto = sessionStorage.getItem(chaveDoRascunho);
          if (bruto) {
            let rascunho: Rascunho;
            try {
              rascunho = JSON.parse(bruto) as Rascunho;
            } catch {
              // Apenas conteúdo comprovadamente inválido pode ser descartado.
              sessionStorage.removeItem(chaveDoRascunho);
              publicarAviso({
                id: "chamada-rascunho-ilegivel",
                severidade: "error",
                titulo: "O rascunho local estava ilegível e não foi recuperado.",
              });
              return;
            }
            if (!rascunho || rascunho.versao !== 3 || !Array.isArray(rascunho.faltas)) {
              sessionStorage.removeItem(chaveDoRascunho);
            } else {
              setAusencias(paraAusencias(rascunho.faltas));
              setJustificativas(paraJustificativas(rascunho.faltas));
              setObservacoes(paraObservacoes(rascunho.faltas));
              if (rascunho.sabadoLetivo && diaDaSemanaIso(dia) === 6) setSabadoDesbloqueado(chave);
              const agendasIguais =
                frequencia ||
                mesmasJustificativasAntecipadas(
                  rascunho.justificativasAntecipadas ?? [],
                  justificativasAntecipadasRef.current,
                );
              justificativasAntecipadasRef.current = rascunho.justificativasAntecipadas ?? [];
              setSujo(true);
              if (rascunho.revisao === (frequencia?.revisao ?? 0) && agendasIguais) {
                publicarAviso({
                  id: "chamada-rascunho-recuperado",
                  severidade: "info",
                  titulo: frequencia
                    ? "Rascunho recuperado. Desbloqueie a chamada, confira e salve."
                    : "Rascunho recuperado. Confira as faltas e salve a frequência.",
                });
              } else {
                setConflito(true);
                setErro(
                  agendasIguais
                    ? "Há um rascunho neste dispositivo e uma versão mais nova salva. Confira antes de recarregar."
                    : "As justificativas antecipadas mudaram desde o rascunho. Recarregue a chamada e confira as marcações.",
                );
              }
            }
          }
        } catch {
          publicarAviso({
            id: "chamada-rascunho-leitura",
            severidade: "error",
            titulo:
              "Não foi possível ler ou remover o rascunho local. A chamada continua disponível; a cópia anterior não foi descartada automaticamente.",
          });
        }
      })
      .catch((excecao: unknown) => {
        if (!viva) return;
        setErro(
          excecao instanceof ErroApi ? excecao.message : "Não foi possível carregar a frequência.",
        );
        setErroVariante(estadoDeErro(excecao));
      })
      .finally(() => {
        if (viva) setCarregando(false);
      });

    return () => {
      viva = false;
    };
  }, [escopoLeitura]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Grava rascunho enquanto houver marcação não salva.
  useEffect(() => {
    if (!sujo || !dia || !turmaId || !chaveDoRascunho) return;
    try {
      const rascunho: Rascunho = {
        versao: 3,
        justificativasAntecipadas: justificativasAntecipadasRef.current,
        faltas: [...ausencias.entries()].map(([alunoId, horarios]) => ({
          alunoId,
          horarios: [...horarios],
          justificativa: justificativas.get(alunoId) ?? null,
          observacao: observacoes.get(alunoId) ?? null,
        })),
        revisao: revisaoSalva,
        ...(sabadoLiberado ? { sabadoLetivo: true } : {}),
      };
      sessionStorage.setItem(chaveDoRascunho, JSON.stringify(rascunho));
      falhaRascunho.current = "";
    } catch {
      if (falhaRascunho.current !== chaveDoRascunho) {
        falhaRascunho.current = chaveDoRascunho;
        publicarAviso({
          id: "chamada-rascunho-gravacao",
          severidade: "error",
          titulo:
            "As alterações mais recentes estão apenas nesta aba. Não foi possível atualizar o rascunho local; uma cópia anterior pode continuar disponível.",
        });
      }
    }
  }, [
    sujo,
    ausencias,
    justificativas,
    observacoes,
    revisaoSalva,
    chaveDoRascunho,
    dia,
    turmaId,
    sabadoLiberado,
    publicarAviso,
  ]);

  useEffect(() => {
    onPendencia(sujo ? ["chamada"] : []);
  }, [sujo, onPendencia]);

  // Dia novo: a relação atual da turma. Dia salvo: quem estava na chamada,
  // mesmo que tenha mudado de turma depois; hoje também recebe quem entrou.
  const ativosDaTurma = useMemo(() => {
    const daTurma = (aluno: Aluno) => aluno.ativo && aluno.turmaId === turmaId;
    const naLista = new Set(listaGravada ?? []);
    return alunos
      .filter((aluno) =>
        listaGravada === null
          ? daTurma(aluno)
          : naLista.has(aluno.id) || (dia === diaCorrente && daTurma(aluno)),
      )
      .sort((a, b) => a.ordem - b.ordem || a.nome.localeCompare(b.nome, "pt-BR"));
  }, [alunos, turmaId, listaGravada, dia, diaCorrente]);
  const desistentesDaTurma = useMemo(
    () =>
      new Set(
        ativosDaTurma.filter((aluno) => alunoDesistenteNoDia(aluno, dia)).map((aluno) => aluno.id),
      ),
    [ativosDaTurma, dia],
  );
  const participantes = useMemo(
    () => ativosDaTurma.filter((aluno) => !desistentesDaTurma.has(aluno.id)),
    [ativosDaTurma, desistentesDaTurma],
  );

  const mostrarOrigem = exibirOrigemNaChamada(configuracoes, turma);

  const aulasDoDia = useMemo(
    () => (turma ? horariosDaChamada(turma.horarios, dia, sabadoLiberado) : []),
    [turma, dia, sabadoLiberado],
  );
  // Retrato congelado da chamada salva: o denominador de aulas do dia e das
  // faltas parciais não muda quando a grade muda depois do registro.
  const aulasRegistradas = useMemo(() => {
    const frequencia = leituraConfirmada
      ? frequenciasDoDia?.frequencias.find((item) => item.turmaId === turmaId)
      : null;
    return frequencia?.aulas && frequencia.aulas.length > 0 ? frequencia.aulas : null;
  }, [leituraConfirmada, frequenciasDoDia, turmaId]);
  const totalAulasDoDia = aulasRegistradas?.length ?? aulasDoDia.length;
  const mesDaChamada = dia.slice(0, 7);
  const chaveResumo = `${mesDaChamada}|${versaoFrequencias}|${recarregar}`;
  const [cargaResumo, setCargaResumo] = useState<{
    chave: string;
    resumo: ResumoAcumulado | null;
  } | null>(null);
  const resumo = cargaResumo?.chave === chaveResumo ? cargaResumo.resumo : null;
  useEffect(() => {
    let atual = true;
    const dias = diasDoMes(mesDaChamada);
    const ate = dias[dias.length - 1];
    if (!ate) return;
    pedir<{ resumo: ResumoAcumulado }>(`/api/frequencias/resumo?de=${mesDaChamada}-01&ate=${ate}`)
      .then((dados) => {
        if (atual) setCargaResumo({ chave: chaveResumo, resumo: dados.resumo });
      })
      .catch(() => {
        if (atual) setCargaResumo({ chave: chaveResumo, resumo: null });
      });
    return () => {
      atual = false;
    };
  }, [mesDaChamada, chaveResumo]);

  // Alunos com faltas do mês acima do limite de algum benefício; falha na leitura apenas omite o aviso.
  const [cargaAlertas, setCargaAlertas] = useState<{
    chave: string;
    alertas: AlertaFrequenciaBeneficio[];
  } | null>(null);
  // A Gestão avisa quando as regras dos benefícios mudam, pois esta tela continua montada.
  const [versaoBeneficios, setVersaoBeneficios] = useState(0);
  useEffect(() => ouvirBeneficiosMudaram(() => setVersaoBeneficios((versao) => versao + 1)), []);
  // Feriados importados e manuais compõem a mesma base mensal. Alterar outra
  // data fora do mês ou apenas o nome do feriado não exige uma nova consulta.
  const calendarioDoMes = configuracoes.feriados
    .filter((feriado) => feriado.dia.startsWith(`${mesDaChamada}-`))
    .map((feriado) => feriado.dia)
    .sort()
    .join(",");
  const chaveAlertas = `${chaveResumo}|${versaoBeneficios}|${calendarioDoMes}`;
  useEffect(() => {
    let atual = true;
    pedir<{ alertas: AlertaFrequenciaBeneficio[] }>(
      `/api/frequencias/alertas-beneficios?mes=${mesDaChamada}`,
    )
      .then((dados) => {
        if (atual) setCargaAlertas({ chave: chaveAlertas, alertas: dados.alertas });
      })
      .catch(() => {
        if (atual) setCargaAlertas({ chave: chaveAlertas, alertas: [] });
      });
    return () => {
      atual = false;
    };
  }, [mesDaChamada, chaveAlertas]);
  const alertasDoAluno = useMemo(() => {
    const mapa = new Map<string, AlertaFrequenciaBeneficio[]>();
    for (const alerta of cargaAlertas?.chave === chaveAlertas ? cargaAlertas.alertas : []) {
      mapa.set(alerta.alunoId, [...(mapa.get(alerta.alunoId) ?? []), alerta]);
    }
    return (alunoId: string): AlertaFrequenciaBeneficio[] => mapa.get(alunoId) ?? [];
  }, [cargaAlertas, chaveAlertas]);

  const acumuladoDe = useMemo(() => {
    const mapa = new Map((resumo?.porAluno ?? []).map((item) => [item.alunoId, item]));
    return (alunoId: string): AcumuladoAluno | null => mapa.get(alunoId) ?? null;
  }, [resumo]);

  const rotuloOrigemDe = useMemo(() => {
    const mapa = new Map(turmas.map((turma) => [turma.id, turma.rotulo]));
    return (id: string) => mapa.get(id) ?? "";
  }, [turmas]);

  const opcoesJustificativa = useMemo(
    () => [
      { valor: "", rotulo: "Sem justificativa" },
      ...catalogoJustificativas
        .filter((item) => item.ativo)
        .map((item) => ({ valor: item.codigo, rotulo: item.rotulo })),
    ],
    [catalogoJustificativas],
  );

  const { contagemFaltas, contagemJustificadas, contagemParciais } = useMemo(() => {
    let contagemFaltas = 0;
    let contagemJustificadas = 0;
    let contagemParciais = 0;
    for (const aluno of participantes) {
      if (ausencias.has(aluno.id)) contagemFaltas += 1;
      if (justificativas.has(aluno.id)) contagemJustificadas += 1;
      const marcadas = ausencias.get(aluno.id)?.size ?? 0;
      if (marcadas > 0 && totalAulasDoDia > 0 && marcadas < totalAulasDoDia) contagemParciais += 1;
    }
    return { contagemFaltas, contagemJustificadas, contagemParciais };
  }, [participantes, ausencias, justificativas, totalAulasDoDia]);
  const contagemPresencas = participantes.length - contagemFaltas;

  const visiveis = useMemo(
    () =>
      ativosDaTurma.filter(
        (aluno) =>
          filtro === "todos" ||
          (!desistentesDaTurma.has(aluno.id) &&
            ((filtro === "faltas" && ausencias.has(aluno.id)) ||
              (filtro === "justificadas" && justificativas.has(aluno.id)) ||
              (filtro === "presentes" && !ausencias.has(aluno.id)))),
      ),
    [ativosDaTurma, filtro, ausencias, justificativas, desistentesDaTurma],
  );

  // Posição na lista completa: os filtros não renumeram, como na folha impressa.
  const numeroNaChamada = useMemo(
    () =>
      new Map(
        ativosDaTurma.map((aluno, indice) => [aluno.id, String(indice + 1).padStart(2, "0")]),
      ),
    [ativosDaTurma],
  );

  const chamadaBloqueada = revisaoSalva > 0 && !edicaoLiberada;
  const verificando = faseDaRevisao === "verificando";
  const ocupado = carregando || salvando || verificando || conflito;
  const bloqueado =
    ocupado ||
    !leituraConfirmada ||
    chamadaBloqueada ||
    Boolean(feriado) ||
    Boolean(motivoPeriodo) ||
    (ehSabado && !sabadoLiberado);
  const travado = ocupado || sujo;
  const podeSalvar = !bloqueado && (sujo || revisaoSalva === 0);
  const chamadaNaoIniciada = leituraConfirmada && revisaoSalva === 0 && !sujo;
  const mostrarSituacao =
    leituraConfirmada &&
    !carregando &&
    !erro &&
    !conflito &&
    !feriado &&
    !motivoPeriodo &&
    (!ehSabado || sabadoLiberado) &&
    participantes.length > 0;
  const tituloSituacao = chamadaNaoIniciada
    ? "Chamada não iniciada"
    : sujo
      ? revisaoSalva === 0
        ? "Em andamento"
        : "Alterações não salvas"
      : "Chamada salva";

  function iniciarChamada() {
    if (!mostrarSituacao || !chamadaNaoIniciada || bloqueado || chaveCarregada.current !== chave)
      return;
    setFiltro("todos");
    // Um rascunho sem faltas também preserva o início da conferência dos alunos.
    setSujo(true);
    requestAnimationFrame(() => {
      listaAlunosRef.current
        ?.querySelector<HTMLButtonElement>("button[data-marcar-falta]:not(:disabled)")
        ?.focus();
    });
  }

  const alternarFalta = useCallback(
    (alunoId: string) => {
      if (bloqueado || desistentesDaTurma.has(alunoId) || chaveCarregada.current !== chave) return;
      setAusencias((atuais) => {
        const proximas = new Map(atuais);
        if (proximas.has(alunoId)) {
          proximas.delete(alunoId);
        } else {
          proximas.set(alunoId, new Set(aulasDoDia.map((aula) => aula.id)));
        }
        return proximas;
      });
      if (ausencias.has(alunoId)) {
        setJustificativas((atuais) => {
          if (!atuais.has(alunoId)) return atuais;
          const proximas = new Map(atuais);
          proximas.delete(alunoId);
          return proximas;
        });
        setObservacoes((atuais) => {
          if (!atuais.has(alunoId)) return atuais;
          const proximas = new Map(atuais);
          proximas.delete(alunoId);
          return proximas;
        });
      }
      setSujo(true);
      setErro("");
    },
    [aulasDoDia, ausencias, bloqueado, chave, desistentesDaTurma],
  );

  /** Marca a falta, se preciso, e já abre as justificativas; fechar sem escolher mantém a F. */
  function marcarFaltaComOpcoes(alunoId: string) {
    if (!ausencias.has(alunoId)) alternarFalta(alunoId);
    // No filtro de presentes a linha sai da lista ao receber a falta, e o seletor com ela.
    if (filtro !== "presentes") setJustificativaAberta(alunoId);
  }

  function focarJustificativa(alunoId: string) {
    requestAnimationFrame(() => document.getElementById(`justificativa-${alunoId}`)?.focus());
  }

  const definirJustificativa = useCallback(
    (alunoId: string, codigo: string) => {
      if (bloqueado || desistentesDaTurma.has(alunoId) || chaveCarregada.current !== chave) return;
      setJustificativas((atuais) => {
        const proximas = new Map(atuais);
        if (codigo === "") proximas.delete(alunoId);
        else proximas.set(alunoId, codigo);
        return proximas;
      });
      if (codigo !== JUSTIFICATIVA_OUTROS) {
        setObservacoes((atuais) => {
          if (!atuais.has(alunoId)) return atuais;
          const proximas = new Map(atuais);
          proximas.delete(alunoId);
          return proximas;
        });
      }
      setSujo(true);
      setErro("");
    },
    [bloqueado, chave, desistentesDaTurma],
  );

  const definirObservacao = useCallback(
    (alunoId: string, texto: string) => {
      if (bloqueado || desistentesDaTurma.has(alunoId) || chaveCarregada.current !== chave) return;
      setObservacoes((atuais) => {
        const proximas = new Map(atuais);
        if (texto === "") proximas.delete(alunoId);
        else proximas.set(alunoId, texto);
        return proximas;
      });
      setSujo(true);
      setErro("");
    },
    [bloqueado, chave, desistentesDaTurma],
  );

  const alternarAula = useCallback(
    (alunoId: string, horarioId: string) => {
      if (bloqueado || desistentesDaTurma.has(alunoId) || chaveCarregada.current !== chave) return;
      setAusencias((atuais) => {
        const proximas = new Map(atuais);
        const aulas = new Set(proximas.get(alunoId) ?? []);
        if (aulas.has(horarioId)) aulas.delete(horarioId);
        else aulas.add(horarioId);
        if (aulas.size === 0) proximas.delete(alunoId);
        else proximas.set(alunoId, aulas);
        return proximas;
      });
      setSujo(true);
      setErro("");
    },
    [bloqueado, chave, desistentesDaTurma],
  );

  function definirAulas(alunoId: string, ids: string[]) {
    if (bloqueado || desistentesDaTurma.has(alunoId) || chaveCarregada.current !== chave) return;
    setAusencias((atuais) => {
      const proximas = new Map(atuais);
      if (ids.length === 0) proximas.delete(alunoId);
      else proximas.set(alunoId, new Set(ids));
      return proximas;
    });
    setSujo(true);
    setErro("");
  }

  function avisarListaAlterada(mensagem: string) {
    setFaseDaRevisao("fechada");
    setErro(mensagem);
    setErroVariante("conflito");
    publicarAviso({
      id: "chamada-lista-historica-alterada",
      severidade: "error",
      titulo: mensagem,
    });
  }

  function listaContinuaRevisada() {
    if (listaRevisada === null) return true;
    const revisada = new Set(listaRevisada);
    if (revisada.size === ativosDaTurma.length && ativosDaTurma.every(({ id }) => revisada.has(id)))
      return true;
    avisarListaAlterada(
      "A lista desta chamada histórica mudou. Confira as marcações antes de salvar de novo.",
    );
    return false;
  }

  async function salvar(sinal: AbortSignal, motivo?: string) {
    if (sinal.aborted) return;
    setSalvando(true);
    setErro("");
    try {
      const dados = await pedir<{ frequencia: Frequencia }>("/api/frequencias", {
        ...corpoJson({
          dia,
          turmaId,
          faltas: [...ausencias.entries()].map(([alunoId, horarios]) => ({
            alunoId,
            horarios: [...horarios],
            justificativa: justificativas.get(alunoId) ?? null,
            observacao:
              justificativas.get(alunoId) === JUSTIFICATIVA_OUTROS
                ? (observacoes.get(alunoId) ?? null)
                : null,
          })),
          revisao: revisaoSalva,
          justificativasAntecipadas: justificativasAntecipadasRef.current,
          ...(listaRevisada === null ? {} : { listaRevisada }),
          ...(sabadoLiberado ? { sabadoLetivo: true } : {}),
          ...(motivo !== undefined
            ? { confirmarHistorico: true, ...(motivo ? { motivo } : {}) }
            : {}),
        }),
        signal: sinal,
      });
      // Cancelar a espera não desfaz uma gravação que o servidor já concluiu.
      if (sinal.aborted) return;
      setFrequenciasDoDia((atual) => {
        if (atual?.chave !== chave) return atual;
        return {
          ...atual,
          frequencias: [
            ...atual.frequencias.filter((item) => item.turmaId !== dados.frequencia.turmaId),
            dados.frequencia,
          ],
        };
      });
      setAusencias(paraAusencias(dados.frequencia.faltas));
      setJustificativas(paraJustificativas(dados.frequencia.faltas));
      setObservacoes(paraObservacoes(dados.frequencia.faltas));
      setAulasAbertas(null);
      setRevisaoSalva(dados.frequencia.revisao);
      setEdicaoLiberada(false);
      setListaGravada(dados.frequencia.alunos ?? null);
      setAtualizadoEm(dados.frequencia.atualizadoEm);
      setSujo(false);
      setConflito(false);
      setMotivoHistorico("");
      setErroHistorico("");
      try {
        if (chaveDoRascunho) sessionStorage.removeItem(chaveDoRascunho);
      } catch {
        publicarAviso({
          id: "chamada-rascunho-salvo-remover",
          severidade: "error",
          titulo:
            "A frequência foi salva, mas não foi possível remover o rascunho deste navegador.",
        });
      }
      const total = dados.frequencia.faltas.length;
      const justificadas = dados.frequencia.faltas.filter((falta) => falta.justificativa).length;
      avisarSucesso(
        total === 0
          ? "Chamada salva. Todos presentes."
          : `Chamada salva com ${total} ${total === 1 ? "falta" : "faltas"}${
              justificadas > 0
                ? ` (${justificadas} ${justificadas === 1 ? "justificada" : "justificadas"})`
                : ""
            }.`,
        "Pode conferir no Histórico ou seguir para outra turma.",
      );
      await onFrequenciasMudaram(dia.slice(0, 7));
    } catch (excecao) {
      const falha = excecao instanceof ErroApi ? excecao : null;
      if (sinal.aborted) return;
      if (falha?.codigo === "LISTA_HISTORICA_ALTERADA") {
        avisarListaAlterada(falha.message);
        return;
      }
      const agendasMudaram = falha?.codigo === "JUSTIFICATIVAS_ALTERADAS";
      if (falha?.codigo === "CONFIRMACAO_HISTORICA_NECESSARIA" && motivo === undefined) {
        // A composição pode mudar depois do GET; esta recusa nunca repete o POST.
        setMotivoHistorico("");
        setErroHistorico("");
        setFaseDaRevisao("historica");
        return;
      }
      if (falha?.conflito || agendasMudaram) {
        const vigente = (falha?.corpo as { frequencia?: Frequencia } | undefined)?.frequencia;
        if (vigente) {
          setRevisaoSalva(vigente.revisao);
          setAtualizadoEm(vigente.atualizadoEm);
        }
        setConflito(true);
      }
      setErro(falha?.message ?? "Não foi possível salvar a chamada.");
      setErroVariante(falha?.conflito || agendasMudaram ? "conflito" : estadoDeErro(excecao));
      if (falha?.status !== 401) {
        publicarAviso({
          id: "chamada-salvar-erro",
          severidade: "error",
          titulo: falha?.message ?? "Não foi possível salvar a chamada.",
          descricao: falha?.conflito
            ? "A chamada foi salva por outra pessoa enquanto esta tela estava aberta. Revise as marcações."
            : undefined,
          duracao: falha?.conflito ? 8000 : undefined,
        });
      }
    } finally {
      if (!sinal.aborted) setSalvando(false);
    }
  }

  // Uma ação por geração da revisão, sem prender a próxima ao POST anterior.
  async function executarNaRevisao(acao: (sinal: AbortSignal) => Promise<void>) {
    const controle = controleRevisao.current;
    if (!controle || controle.cancelamento.signal.aborted) return;
    await executarRevisaoPorChave(String(controle.geracao), () =>
      acao(controle.cancelamento.signal),
    );
  }

  const prepararSalvamento = () =>
    executarNaRevisao(async (sinal) => {
      if (!ativo || !podeSalvar || faseDaRevisao !== "revisao") return;
      if (!listaContinuaRevisada()) return;
      if (revisaoSalva === 0 && dia < diaCorrente) {
        setFaseDaRevisao("verificando");
        setErroVerificacao("");
        const parametros = new URLSearchParams({ dia, turmaId, verificarHistorico: "true" });
        try {
          const decisao = await pedir<{ requerConfirmacaoHistorica: boolean }>(
            `/api/frequencias?${parametros}`,
            { signal: sinal },
          );
          if (sinal.aborted) return;
          if (typeof decisao?.requerConfirmacaoHistorica !== "boolean") {
            throw new Error("Resposta inesperada na verificação histórica.");
          }
          if (decisao.requerConfirmacaoHistorica) {
            setFaseDaRevisao("transicao");
            return;
          }
        } catch (excecao) {
          if (sinal.aborted) return;
          setFaseDaRevisao("revisao");
          setErroVerificacao(
            excecao instanceof ErroApi
              ? excecao.message
              : "Não foi possível verificar a chamada. Tente de novo.",
          );
          return;
        }
      }
      setFaseDaRevisao("fechada");
      await salvar(sinal);
    });

  const confirmarHistorico = () =>
    executarNaRevisao(async (sinal) => {
      if (!ativo || !podeSalvar || faseDaRevisao !== "historica") return;
      if (!listaContinuaRevisada()) return;
      const motivo = motivoHistorico.trim();
      if (motivo && (motivo.length < 3 || motivo.length > 200)) {
        setErroHistorico(
          motivo.length < 3
            ? "O motivo deve ter pelo menos 3 caracteres."
            : "O motivo deve ter no máximo 200 caracteres.",
        );
        return;
      }
      setFaseDaRevisao("fechada");
      setErroHistorico("");
      await salvar(sinal, motivo);
    });

  function descartar() {
    try {
      if (chaveDoRascunho) sessionStorage.removeItem(chaveDoRascunho);
    } catch {
      publicarAviso({
        id: "chamada-descartar-erro",
        severidade: "error",
        titulo: "Não foi possível remover o rascunho local. Ele pode reaparecer ao recarregar.",
      });
      return;
    }
    setRecarregar((valor) => valor + 1);
    publicarAviso({
      id: "chamada-descartado",
      severidade: "info",
      titulo: "Rascunho descartado.",
      descricao: "As marcações voltaram para a última versão salva.",
    });
  }

  function cancelarHistorico(): void {
    setFaseDaRevisao("fechada");
    setMotivoHistorico("");
    setErroHistorico("");
    restaurarFocoDaBarra("salvar");
  }

  function confirmarDesbloqueio(): void {
    if (desbloqueio === "sabado") {
      setSabadoDesbloqueado(chave);
    } else if (desbloqueio === "chamada") {
      setEdicaoLiberada(true);
      setAulasAbertas(null);
    }
  }

  const rotuloDia = dia ? dia.split("-").reverse().join("/") : "";
  const diaDaSemana = dia ? rotuloDiaSemana(dia).replace("-feira", "") : "";
  const tituloResumo = dia === diaCorrente ? "Resumo de hoje" : "Resumo do dia";
  const dataSalva = atualizadoEm ? dataNoFuso(atualizadoEm, fuso) : "";
  const horaSalva = atualizadoEm ? horaNoFuso(atualizadoEm, fuso) : "";
  const correcao = revisaoSalva > 0;
  const desbloqueioSabado = desbloqueio === "sabado";
  const tituloDesbloqueio = desbloqueioSabado
    ? "Desbloquear sábado letivo?"
    : "Desbloquear chamada?";
  const descricaoDesbloqueio = desbloqueioSabado
    ? `Deseja liberar a chamada de ${turma?.rotulo ?? "turma"} neste sábado letivo?`
    : `A chamada de ${turma?.rotulo ?? "turma"} em ${rotuloDia} está salva e bloqueada. Deseja liberar uma correção?`;

  const tituloEstado = carregando
    ? "Carregando..."
    : conflito
      ? "Conflito"
      : salvando
        ? "Salvando..."
        : erro
          ? sujo
            ? "Falha ao salvar"
            : "Falha ao carregar"
          : !leituraConfirmada
            ? "Carregando..."
            : sujo
              ? revisaoSalva === 0
                ? "Em andamento"
                : "Alterações não salvas"
              : atualizadoEm
                ? dataSalva && horaSalva
                  ? `Salva em ${dataSalva} às ${horaSalva}`
                  : "Chamada salva"
                : ehSabado && !sabadoLiberado
                  ? "Sábado bloqueado"
                  : participantes.length === 0
                    ? "Sem alunos"
                    : "Não iniciada";

  // Sem turmas cadastradas ou visíveis, o estado vazio explica o próximo passo.
  if (!temTurmas) {
    return (
      <LayoutConteudo largura="leitura">
        <Box component="section" aria-label="Fazer chamada">
          <Typography component="h1" tabIndex={-1} sx={VISUALMENTE_OCULTO}>
            Chamada
          </Typography>
          <TelaEstado
            incorporado
            variante="indisponivel"
            titulo="Nenhuma turma cadastrada"
            descricao={
              podeAdministrar
                ? "Cadastre séries, turmas e alunos na área de Gestão para começar."
                : "Peça à administração para cadastrar as turmas e os alunos da escola."
            }
            acao={
              podeAdministrar && onAbrirGestao
                ? { rotulo: "Ir para a Gestão", onClick: onAbrirGestao }
                : undefined
            }
          />
        </Box>
      </LayoutConteudo>
    );
  }

  const estadoMarca = (alunoId: string): "P" | "F" | "FJ" | "D" => {
    if (desistentesDaTurma.has(alunoId)) return "D";
    if (!ausencias.has(alunoId)) return "P";
    return justificativas.get(alunoId) ? "FJ" : "F";
  };

  // Bloquear fica no rodapé do Resumo da turma no desktop e ao lado do Resumo no celular.
  const botaoBloquear =
    revisaoSalva > 0 ? (
      <Botao
        type="button"
        variante="contorno"
        aria-label={`${chamadaBloqueada ? "Desbloquear" : "Bloquear"} chamada de ${turma?.rotulo ?? ""} em ${rotuloDia}${chamadaBloqueada ? ", editar chamada" : ""}`}
        disabled={ocupado || (edicaoLiberada && sujo)}
        onClick={() => {
          if (ocupado || (edicaoLiberada && sujo)) return;
          if (chamadaBloqueada) {
            setDesbloqueio("chamada");
          } else {
            setEdicaoLiberada(false);
            setAulasAbertas(null);
          }
        }}
        icone={
          chamadaBloqueada ? (
            <Simbolo nome="edit" tamanho={18} />
          ) : (
            <Simbolo nome="lock" tamanho={18} />
          )
        }
        sx={{ flexBasis: { lg: "100%" }, order: { lg: 4 }, minHeight: TOKENS_LAYOUT.alvoToque }}
      >
        {chamadaBloqueada ? "Editar" : "Bloquear"}
      </Botao>
    ) : null;

  const barraSalvamento = nav.resumo ? null : (
    <BarraSalvamento ref={registrarBarraSalvamento}>
      <Typography
        component="p"
        aria-live="polite"
        variant="caption"
        title={
          feriado?.nome ??
          motivoPeriodo ??
          (typeof tituloEstado === "string" ? tituloEstado : undefined)
        }
        sx={{
          minWidth: 0,
          flex: 1,
          color: "text.secondary",
          fontWeight: 500,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {feriado ? (
          "Feriado"
        ) : motivoPeriodo ? (
          "Fora do período letivo"
        ) : tituloEstado === "Carregando..." ? (
          <TextoDeCarregamento>{tituloEstado}</TextoDeCarregamento>
        ) : (
          tituloEstado
        )}
      </Typography>
      {sujo && (
        <BotaoIcone
          rotulo="Descartar"
          title="Descartar alterações"
          variante="texto"
          icone={<Simbolo nome="restart_alt" tamanho={18} />}
          disabled={salvando}
          data-acao-barra="descartar"
          onClick={(evento) => {
            gatilhoDoDescarteRef.current = evento.currentTarget;
            setDescartarAberto(true);
          }}
          sx={{
            flexShrink: 0,
            width: TOKENS_LAYOUT.alvoToque,
            height: TOKENS_LAYOUT.alvoToque,
          }}
        />
      )}
      <Botao
        variante="principal"
        tamanho="pequeno"
        data-acao-barra="salvar"
        onClick={(evento) => {
          gatilhoDaRevisaoRef.current = evento.currentTarget;
          setErroVerificacao("");
          setListaRevisada(
            revisaoSalva === 0 && dia < diaCorrente ? ativosDaTurma.map(({ id }) => id) : null,
          );
          setFaseDaRevisao("revisao");
        }}
        disabled={!podeSalvar}
        carregando={salvando}
        icone={
          atualizadoEm && !sujo ? (
            <Simbolo nome="cloud_done" tamanho={18} />
          ) : (
            <Simbolo nome="cloud_upload" tamanho={18} />
          )
        }
        sx={{
          flexShrink: 0,
          minWidth: 96,
          minHeight: 44,
          ...tipo.rotuloMedio,
          fontSize: "13px",
          borderRadius: raio.md,
          // No desktop, o Salvar ocupa a largura do cartão, como na referência.
          flexBasis: { lg: "100%" },
          order: { lg: 3 },
        }}
      >
        {salvando ? "Salvando..." : "Salvar"}
      </Botao>
      {painelLateral ? botaoBloquear : null}
    </BarraSalvamento>
  );

  return (
    <Box>
      {!nav.resumo && mostrarSituacao && !chamadaNaoIniciada && (
        <SeloDoCabecalho visao="chamada" compacto={null}>
          <PilulaCabecalho
            tom={sujo ? "aviso" : "presente"}
            titulo={tituloEstado}
            icone={<Simbolo nome={sujo ? "edit" : "cloud_done"} tamanho={14} />}
          >
            {salvando ? "Salvando..." : sujo ? "Rascunho" : "Salva"}
          </PilulaCabecalho>
        </SeloDoCabecalho>
      )}
      <Box
        component="section"
        aria-label="Fazer chamada"
        sx={{
          display: "flex",
          flexDirection: "column",
          gap: 1,
          minWidth: 0,
          ...(nav.resumo
            ? { pb: 2 }
            : {
                // Ocupa a área visível e anula o respiro inferior da página, para a barra de
                // salvar encostar na navegação com qualquer tamanho de lista e no fim da rolagem.
                minHeight: {
                  xs: `calc(var(--altura-visivel-chamada, 0px) - ${TOKENS_LAYOUT.barra.inferior}px - 16px)`,
                  sm: `calc(var(--altura-visivel-chamada, 0px) - ${TOKENS_LAYOUT.barra.inferior}px - 24px)`,
                  lg: 0,
                },
                mb: {
                  xs: -ESPACAMENTO_LATERAL_CONTEUDO.xs,
                  sm: -ESPACAMENTO_LATERAL_CONTEUDO.sm,
                  lg: 0,
                },
              }),
        }}
      >
        <Typography component="h1" tabIndex={-1} sx={VISUALMENTE_OCULTO}>
          Chamada
        </Typography>

        <Grid
          ref={gradeDiariaRef}
          container
          columns={{ xs: 4, sm: 8, md: 12 }}
          columnSpacing={{ xs: 2, sm: 3 }}
          rowSpacing={nav.resumo ? 2 : 1.5}
          sx={{ alignItems: "flex-start", paddingBottom: "var(--reserva-aviso-chamada, 0px)" }}
        >
          <Grid
            // Entre 1024 e 1279 px, a coluna lateral ganha 5/12 para a data e o resumo
            // caberem inteiros; a partir de 1280 px volta à proporção 8/4 da referência.
            size={{ xs: 4, sm: 8, md: 12, lg: 5, xl: 4 }}
            data-coluna="painel"
            sx={{
              display: "flex",
              flexDirection: "column",
              gap: nav.resumo ? 2 : 1,
              minWidth: 0,
              order: { xs: 1, lg: 2 },
              position: { lg: "sticky" },
              top: { lg: 16 },
            }}
          >
            <Paper
              variant="outlined"
              elevation={0}
              sx={{
                p: { xs: espaco.md, lg: espaco.xl },
                borderRadius: raio.lg,
                bgcolor: cor.fundoCartao,
                borderColor: cor.contornoVariante,
                ...sombraSoNoClaro,
              }}
            >
              <Stack spacing={{ xs: espaco.sm, lg: espaco.lg }}>
                {turmas.length > 1 && (
                  <SeletorTurmaChamada
                    turmas={turmas}
                    alunos={alunos}
                    turmaId={turmaId}
                    dia={dia}
                    feriado={feriado?.nome}
                    foraDoPeriodo={Boolean(bloqueioDoPeriodo(configuracoes.periodosLetivos, dia))}
                    frequencias={
                      frequenciasDoDia?.chave === chave ? frequenciasDoDia.frequencias : []
                    }
                    coberturaDisponivel={frequenciasDoDia?.chave === chave}
                    carregando={carregando}
                    temAlteracoes={sujo || conflito}
                    travado={travado}
                    semCobertura={nav.resumo}
                    onEscolher={setTurmaId}
                  />
                )}

                <Stack
                  direction="row"
                  spacing={espaco.xs}
                  sx={{ alignItems: "center", minWidth: 0 }}
                >
                  <BotaoIcone
                    rotulo="Dia anterior"
                    variante="contorno"
                    icone={<Simbolo nome="chevron_left" />}
                    disabled={travado || !dia}
                    onClick={() => nav.anterior()}
                    sx={{ width: TAMANHO_SETA_DATA, height: TAMANHO_SETA_DATA }}
                  />
                  <Box sx={{ minWidth: 0, flex: 1 }}>
                    <SeletorPeriodo
                      id="dia-frequencia"
                      alturaDesktop={36}
                      modo="dia"
                      valor={nav.resumo ? (nav.domingo ?? "") : dia}
                      max={diaCorrente}
                      calendarioSemanal
                      mostrarSelo={!nav.resumo}
                      disabled={travado}
                      rotuloAcessivel={nav.resumo ? "Resumo da semana" : "Data da chamada"}
                      rotulo={nav.resumo ? (nav.rotuloResumo ?? "") : rotuloDia}
                      detalhe={nav.resumo ? "semana" : diaDaSemana}
                      aoHoje={() => {
                        setCarregando(false);
                        nav.voltarParaHoje();
                      }}
                      hojeAtivo={nav.hojeAtivo}
                      onAbertoChange={setCalendarioAberto}
                      onValor={(proximo) => nav.escolherDia(proximo)}
                    />
                  </Box>
                  <BotaoIcone
                    rotulo="Dia seguinte"
                    variante="contorno"
                    icone={<Simbolo nome="chevron_right" />}
                    disabled={travado || !dia || nav.seguinteDesabilitado}
                    onClick={() => nav.seguinte()}
                    sx={{ width: TAMANHO_SETA_DATA, height: TAMANHO_SETA_DATA }}
                  />
                </Stack>

                {nav.mostrarVoltar && (
                  <Botao
                    variante="texto"
                    tamanho="pequeno"
                    disabled={travado}
                    onClick={() => {
                      setCarregando(false);
                      nav.voltarParaHoje();
                    }}
                    sx={{ alignSelf: "flex-start", px: 0 }}
                  >
                    Voltar para hoje
                  </Botao>
                )}
                {!nav.resumo && (
                  <Stack
                    direction="row"
                    spacing={1}
                    useFlexGap
                    sx={{
                      flexWrap: "wrap",
                      "& > button": {
                        // No sábado, Resumo e o desbloqueio dividem a linha quando cabem,
                        // como Resumo e Bloquear; na coluna estreita, cada um ocupa uma linha.
                        flex: ehSabado ? "1 1 150px" : "1 1 0",
                        minWidth: 0,
                        minHeight: TOKENS_LAYOUT.alvoToque,
                      },
                    }}
                  >
                    <Botao
                      type="button"
                      variante="contorno"
                      aria-label={tituloResumo}
                      aria-expanded={resumoAberto}
                      aria-controls={idResumo}
                      onClick={() => setResumoAberto((atual) => !atual)}
                      icone={<Simbolo nome="monitoring" tamanho={18} />}
                    >
                      Resumo
                      <Simbolo
                        nome="keyboard_arrow_down"
                        tamanho={18}
                        sx={{
                          ml: 1,
                          transform: resumoAberto ? "rotate(180deg)" : "rotate(0deg)",
                          transition: semMovimento ? "none" : "transform 150ms ease",
                        }}
                      />
                    </Botao>
                    {ehSabado && !feriado && !motivoPeriodo && (
                      <Botao
                        type="button"
                        variante="contorno"
                        aria-pressed={sabadoLiberado}
                        disabled={
                          ocupado || !leituraConfirmada || sabadoLiberado || !temAulasAtivas
                        }
                        title={
                          !temAulasAtivas
                            ? "Cadastre aulas ativas na Gestão."
                            : !leituraConfirmada
                              ? "Aguarde a leitura da chamada. Em caso de falha, tente novamente."
                              : "Libera a chamada somente para esta turma e este sábado."
                        }
                        onClick={() => {
                          if (ocupado || !leituraConfirmada || sabadoLiberado || !temAulasAtivas)
                            return;
                          setDesbloqueio("sabado");
                        }}
                        icone={
                          sabadoLiberado ? (
                            <Simbolo nome="check_circle" tamanho={18} />
                          ) : (
                            <Simbolo nome="lock_open" tamanho={18} />
                          )
                        }
                        sx={{ whiteSpace: "normal", px: 2 }}
                      >
                        {sabadoLiberado ? "Sábado letivo" : "Desbloquear sábado letivo"}
                      </Botao>
                    )}
                    {!painelLateral ? botaoBloquear : null}
                  </Stack>
                )}
              </Stack>
            </Paper>

            {!nav.resumo && feriado && (
              <Paper
                role="status"
                variant="outlined"
                elevation={0}
                sx={{
                  display: "flex",
                  alignItems: "center",
                  gap: 1,
                  px: 2,
                  py: 1.5,
                  color: "text.secondary",
                }}
              >
                <Simbolo nome="event_busy" tamanho={18} />
                <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: "anywhere" }}>
                  Feriado · {feriado.nome}
                </Typography>
              </Paper>
            )}

            {!nav.resumo && !feriado && motivoPeriodo && (
              <Paper
                role="status"
                variant="outlined"
                elevation={0}
                sx={{
                  display: "flex",
                  alignItems: "center",
                  gap: 1,
                  px: 2,
                  py: 1.5,
                  color: "text.secondary",
                }}
              >
                <Simbolo nome="event_busy" tamanho={18} />
                <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: "anywhere" }}>
                  {motivoPeriodo}
                </Typography>
              </Paper>
            )}

            {!nav.resumo && (
              <>
                {sujo && (
                  <Typography variant="caption" sx={{ color: "text.secondary" }}>
                    Salve ou descarte as alterações para mudar a data ou a turma.
                  </Typography>
                )}

                {configuracoes.frequenciaPorAula && aulasDoDia.length > 1 && (
                  <Stack
                    direction="row"
                    spacing={0.75}
                    useFlexGap
                    sx={{ alignItems: "center", flexWrap: "wrap" }}
                  >
                    <Typography variant="caption" sx={{ color: "text.secondary" }}>
                      Aulas do dia:
                    </Typography>
                    {aulasDoDia.map((aula) => (
                      <Selo
                        key={aula.id}
                        rotulo={`${aula.ordem}ª ${aula.inicio}`}
                        tom="neutro"
                        tamanho="pequeno"
                      />
                    ))}
                  </Stack>
                )}
                {revisaoSalva > 0 && !aulasRegistradas && !carregando && (
                  <Typography variant="caption" sx={{ color: "text.secondary" }}>
                    Aulas estimadas pela grade atual; esta chamada não guardou o retrato das aulas.
                  </Typography>
                )}
                {!carregando && contagemParciais > 0 && (
                  <Typography variant="caption" sx={{ color: "text.secondary" }}>
                    {contagemParciais === 1
                      ? "1 aluno saiu em parte das aulas."
                      : `${contagemParciais} alunos saíram em parte das aulas.`}
                  </Typography>
                )}

                {painelLateral && !nav.resumo && (
                  // Cartão de ação da referência: resumo ao vivo, Salvar e Bloquear no rodapé.
                  <Paper
                    component="section"
                    aria-label="Resumo da turma"
                    variant="outlined"
                    elevation={0}
                    sx={{
                      display: "flex",
                      flexDirection: "column",
                      gap: espaco.lg,
                      p: espaco.xl,
                      borderRadius: raio.lg,
                      bgcolor: cor.fundoCartao,
                      borderColor: cor.contornoVariante,
                      ...sombraSoNoClaro,
                    }}
                  >
                    <Stack
                      direction="row"
                      sx={{ gap: espaco.sm, alignItems: "center", justifyContent: "space-between" }}
                    >
                      <Typography
                        component="h2"
                        sx={{ ...tipo.tituloMedio, color: cor.naSuperficie }}
                      >
                        Resumo da turma
                      </Typography>
                      <AtualizadoDaVisao fuso={fuso} compacto />
                    </Stack>
                    <Box
                      sx={{
                        display: "grid",
                        gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                        gap: espaco.sm,
                        textAlign: "center",
                      }}
                    >
                      {(
                        [
                          [
                            "Presentes",
                            "Presentes",
                            contagemPresencas,
                            cor.presente,
                            cor.naPresente,
                          ],
                          ["Faltas", "Faltas", contagemFaltas, cor.falta, cor.naFalta],
                          [
                            "Justificadas",
                            "Justif.",
                            contagemJustificadas,
                            cor.justificada,
                            cor.naJustificada,
                          ],
                        ] as const
                      ).map(([rotulo, curto, valor, fundo, texto]) => (
                        <Box
                          key={rotulo}
                          sx={{
                            minWidth: 0,
                            borderRadius: raio.md,
                            p: espaco.md,
                            bgcolor: fundo,
                            color: texto,
                            "@media (forced-colors: active)": { border: "1px solid CanvasText" },
                          }}
                        >
                          <Typography
                            component="p"
                            sx={{
                              ...tipo.mancheteMedia,
                              fontVariantNumeric: "tabular-nums",
                              color: "inherit",
                            }}
                          >
                            {valor}
                          </Typography>
                          <Typography
                            component="p"
                            sx={{ ...tipo.rotuloPequeno, color: "inherit", position: "relative" }}
                          >
                            {/* Rótulo curto da referência; o leitor de tela ouve a palavra inteira. */}
                            <span aria-hidden="true">{curto}</span>
                            <Box component="span" sx={VISUALMENTE_OCULTO}>
                              {rotulo}
                            </Box>
                          </Typography>
                        </Box>
                      ))}
                    </Box>
                    {contagemJustificadas > 0 && (
                      <Typography variant="caption" color="text.secondary">
                        O total de faltas inclui as justificadas.
                      </Typography>
                    )}
                    {barraSalvamento}
                  </Paper>
                )}

                {erro || conflito ? (
                  <Fade in appear={!semMovimento} timeout={semMovimento ? 0 : 180}>
                    <Box>
                      {conflito ? (
                        <AlertaCompacto
                          variante="conflito"
                          titulo="A chamada foi salva em outro aparelho"
                          descricao={erro || undefined}
                          tamanho="linha"
                          acao={{ rotulo: "Recarregar versão salva", onClick: descartar }}
                        />
                      ) : (
                        <AlertaCompacto
                          variante={erroVariante}
                          descricao={erro}
                          tamanho="linha"
                          acao={
                            !sujo
                              ? {
                                  rotulo: "Tentar novamente",
                                  onClick: () => setRecarregar((valor) => valor + 1),
                                }
                              : undefined
                          }
                        />
                      )}
                    </Box>
                  </Fade>
                ) : null}
              </>
            )}
          </Grid>

          <Grid
            ref={colunaAlunosRef}
            size={{ xs: 4, sm: 8, md: 12, lg: 7, xl: 8 }}
            data-coluna="lista"
            sx={{
              display: "flex",
              flexDirection: "column",
              gap: nav.resumo ? 2 : 1,
              minWidth: 0,
              order: { xs: 2, lg: 1 },
            }}
          >
            {nav.resumo && nav.semana ? (
              <VistaResumoSemana
                turmas={turmasDoResumo}
                alunos={alunos}
                dias={nav.semana}
                domingo={nav.domingo}
                feriados={configuracoes.feriados}
                periodosLetivos={configuracoes.periodosLetivos}
                configuracoes={configuracoes}
                mostrarSaidas={configuracoes.saidaAntecipada}
                versao={versaoFrequencias + recarregar}
                contexto="chamada"
                ativo={ativo}
                pausado={calendarioAberto}
                viewId="chamada"
                fuso={fuso}
                onAbrirDia={(proximo) => nav.escolherDia(proximo)}
              />
            ) : (
              <>
                <Collapse in={resumoAberto} timeout={semMovimento ? 0 : "auto"} unmountOnExit>
                  <Paper
                    id={idResumo}
                    component="section"
                    role="region"
                    aria-label={tituloResumo}
                    variant="outlined"
                    elevation={0}
                    sx={{ overflow: "hidden" }}
                  >
                    <Box
                      sx={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 1,
                        borderBottom: 1,
                        borderColor: "divider",
                        backgroundColor: "action.hover",
                        px: 2,
                        py: 1,
                      }}
                    >
                      <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 600 }}>
                        {tituloResumo}
                      </Typography>
                      <Typography
                        variant="caption"
                        sx={{ color: "text.secondary", fontVariantNumeric: "tabular-nums" }}
                      >
                        {leituraConfirmada && revisaoSalva === 0 && !erro ? "Prévia · " : ""}
                        {rotuloDia}
                      </Typography>
                    </Box>
                    <Box sx={{ borderBottom: 1, borderColor: "divider", p: 1.5 }}>
                      <Stack direction="row" spacing={1} aria-label="Resumo da chamada">
                        {(
                          [
                            ["faltas", "Faltas", contagemFaltas],
                            ["justificadas", "Justificadas", contagemJustificadas],
                            ["presentes", "Presentes", contagemPresencas],
                          ] as const
                        ).map(([valorFiltro, rotulo, quantidade]) => {
                          const selecionado = filtro === valorFiltro;
                          return (
                            <ButtonBase
                              key={valorFiltro}
                              type="button"
                              aria-pressed={selecionado}
                              onClick={() =>
                                setFiltro((atual) =>
                                  atual === valorFiltro ? "todos" : valorFiltro,
                                )
                              }
                              sx={(tema) => ({
                                display: "flex",
                                flex: "1 1 0",
                                minWidth: 0,
                                minHeight: 64,
                                flexDirection: "column",
                                alignItems: "center",
                                justifyContent: "center",
                                gap: 0.25,
                                px: 1,
                                py: 1,
                                border: `1px solid ${selecionado ? tema.vars.palette.primary.main : tema.vars.palette.divider}`,
                                borderRadius: 2,
                                backgroundColor:
                                  selecionado && valorFiltro === "faltas"
                                    ? tema.vars.palette.falta.fraco
                                    : selecionado && valorFiltro === "justificadas"
                                      ? tema.vars.palette.justificada.fraco
                                      : selecionado
                                        ? tema.vars.palette.action.selected
                                        : tema.vars.palette.background.paper,
                              })}
                            >
                              <Typography
                                component="span"
                                variant="h5"
                                sx={{
                                  fontWeight: 600,
                                  fontVariantNumeric: "tabular-nums",
                                  color:
                                    valorFiltro === "faltas"
                                      ? "falta.texto"
                                      : valorFiltro === "justificadas"
                                        ? "justificada.texto"
                                        : "primary.main",
                                }}
                              >
                                {carregando ? "" : quantidade}
                              </Typography>
                              <Typography
                                component="span"
                                variant="caption"
                                sx={{
                                  color: "text.secondary",
                                  fontWeight: 500,
                                  overflowWrap: "anywhere",
                                }}
                              >
                                {rotulo}
                              </Typography>
                            </ButtonBase>
                          );
                        })}
                      </Stack>
                    </Box>
                    {(() => {
                      const ausentes = ativosDaTurma.filter((aluno) => ausencias.has(aluno.id));
                      if (ausentes.length === 0) {
                        return (
                          <Typography
                            variant="body2"
                            sx={{ px: 2, py: 1.5, color: "text.secondary" }}
                          >
                            Nenhuma falta nesta chamada.
                          </Typography>
                        );
                      }
                      return (
                        <List disablePadding>
                          {ausentes.map((aluno) => {
                            const acumulado = acumuladoDe(aluno.id);
                            const codigo = justificativas.get(aluno.id);
                            return (
                              <ListItem
                                key={aluno.id}
                                divider
                                sx={{
                                  display: "flex",
                                  alignItems: "flex-start",
                                  gap: 1.5,
                                  px: 2,
                                  py: 1.25,
                                }}
                              >
                                <Box sx={{ minWidth: 0, flex: 1 }}>
                                  <Typography variant="body2" noWrap sx={{ fontWeight: 500 }}>
                                    {nomeNaChamada(
                                      aluno.nome,
                                      mostrarOrigem,
                                      aluno.turmaOriginalId !== turmaId,
                                    )}
                                    {codigo ? (
                                      <Box
                                        component="span"
                                        sx={{ ml: 1, color: "primary.main", fontWeight: 600 }}
                                      >
                                        {codigo}
                                      </Box>
                                    ) : null}
                                  </Typography>
                                  {(mostrarOrigem || codigo) && (
                                    <Typography
                                      variant="caption"
                                      noWrap
                                      sx={{ display: "block", color: "text.secondary" }}
                                    >
                                      {mostrarOrigem
                                        ? `Origem ${rotuloOrigemDe(aluno.turmaOriginalId)}`
                                        : ""}
                                      {codigo
                                        ? `${mostrarOrigem ? " · " : ""}${rotuloJustificativa(codigo, catalogoJustificativas)}`
                                        : ""}
                                    </Typography>
                                  )}
                                </Box>
                                <Stack spacing={0.5} sx={{ flexShrink: 0, alignItems: "flex-end" }}>
                                  {acumulado ? (
                                    <>
                                      <CirculosAcumulado
                                        faltas={acumulado.faltas}
                                        justificadas={acumulado.faltasJustificadas}
                                      />
                                      <Typography
                                        variant="caption"
                                        sx={{ color: "text.secondary" }}
                                      >
                                        no mês
                                      </Typography>
                                    </>
                                  ) : (
                                    <Typography variant="caption" sx={{ color: "text.secondary" }}>
                                      {resumo ? "sem faltas no mês" : "-"}
                                    </Typography>
                                  )}
                                </Stack>
                              </ListItem>
                            );
                          })}
                        </List>
                      );
                    })()}
                  </Paper>
                </Collapse>

                <Box sx={{ minWidth: 0 }}>
                  <Box
                    sx={{
                      display: "flex",
                      // Título e filtros dividem a mesma faixa; o subtítulo desce para uma
                      // linha inteira, para o título não quebrar ao lado dos filtros.
                      alignItems: "center",
                      justifyContent: "space-between",
                      columnGap: { xs: espaco.md, lg: 2 },
                      rowGap: espaco.xs,
                      flexWrap: "wrap",
                      pb: espaco.md,
                    }}
                  >
                    <Typography
                      component="h2"
                      sx={{
                        ...tipo.mancheteGrande,
                        fontSize: { xs: "18px", lg: "28px" },
                        lineHeight: { xs: "24px", lg: "34px" },
                        flex: "1 1 0",
                        minWidth: 0,
                      }}
                    >
                      {turma?.rotulo} · Dia inteiro
                    </Typography>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      // Na ordem do DOM fica junto ao título; na tela, abaixo dos filtros.
                      sx={{ order: 1, flexBasis: "100%" }}
                    >
                      {visiveis.length}{" "}
                      {visiveis.length === 1 ? "aluno exibido" : "alunos exibidos"}
                      {contagemFaltas === 0 ? " · Todos começam presentes" : ""}
                    </Typography>
                    <Box
                      sx={(tema) => ({
                        display: "flex",
                        gap: 0.5,
                        p: 0.5,
                        borderRadius: 999,
                        backgroundColor: "#EBEFE9",
                        flexShrink: 0,
                        ...tema.applyStyles("dark", { backgroundColor: "#272B28" }),
                      })}
                    >
                      <ButtonBase
                        type="button"
                        aria-pressed={filtro === "todos"}
                        aria-label="Todos os alunos"
                        onClick={() => setFiltro("todos")}
                        sx={{
                          ...ALVO_FILTRO,
                          minHeight: 32,
                          px: 1.5,
                          borderRadius: 999,
                          fontWeight: 600,
                          fontSize: 13,
                          backgroundColor: filtro === "todos" ? "primary.main" : "transparent",
                          color: filtro === "todos" ? "primary.contrastText" : "text.secondary",
                        }}
                      >
                        Todos ({participantes.length})
                      </ButtonBase>
                      <ButtonBase
                        type="button"
                        aria-pressed={filtro === "faltas"}
                        aria-label="Somente faltas"
                        onClick={() => setFiltro("faltas")}
                        sx={{
                          ...ALVO_FILTRO,
                          minHeight: 32,
                          px: 1.5,
                          borderRadius: 999,
                          fontWeight: 600,
                          fontSize: 13,
                          backgroundColor: filtro === "faltas" ? "primary.main" : "transparent",
                          color: filtro === "faltas" ? "primary.contrastText" : "text.secondary",
                        }}
                      >
                        Faltas ({contagemFaltas})
                      </ButtonBase>
                    </Box>
                  </Box>
                  <Paper
                    variant="outlined"
                    elevation={0}
                    sx={{
                      overflow: "hidden",
                      borderRadius: raio.lg,
                      borderColor: cor.contornoVariante,
                      ...sombraSoNoClaro,
                    }}
                  >
                    {mostrarSituacao && (
                      <Box
                        role="region"
                        aria-label="Situação da chamada"
                        sx={{
                          display: "flex",
                          alignItems: "center",
                          gap: 1,
                          borderBottom: 1,
                          borderColor: "divider",
                          px: 2,
                          py: 0.5,
                          ...(chamadaNaoIniciada && { "@media (width < 360px)": { px: 1 } }),
                        }}
                      >
                        {chamadaNaoIniciada ? (
                          <Simbolo
                            nome="assignment"
                            tamanho={18}
                            sx={{
                              color: "text.secondary",
                              flexShrink: 0,
                              "@media (width < 360px)": { display: "none" },
                            }}
                          />
                        ) : sujo ? (
                          <Simbolo
                            nome="edit"
                            tamanho={18}
                            sx={{ color: "alerta.texto", flexShrink: 0 }}
                          />
                        ) : (
                          <Simbolo
                            nome="cloud_done"
                            tamanho={18}
                            sx={{ color: "primary.main", flexShrink: 0 }}
                          />
                        )}
                        <Stack spacing={0.5} useFlexGap sx={{ minWidth: 0, flex: 1 }}>
                          <Typography component="h2" variant="subtitle2" sx={{ fontWeight: 600 }}>
                            {salvando ? "Salvando..." : tituloSituacao}
                          </Typography>
                          {(chamadaNaoIniciada || sujo) && (
                            <Typography variant="caption" sx={{ color: "text.secondary" }}>
                              {chamadaNaoIniciada
                                ? "Confira os alunos e salve."
                                : "Salve para confirmar."}
                            </Typography>
                          )}
                        </Stack>
                        {chamadaNaoIniciada && (
                          <Botao
                            variante="texto"
                            tamanho="pequeno"
                            disabled={bloqueado}
                            onClick={iniciarChamada}
                            icone={<Simbolo nome="play_arrow" tamanho={18} />}
                            sx={{ minHeight: TOKENS_LAYOUT.alvoToque, flexShrink: 0 }}
                          >
                            Iniciar
                          </Botao>
                        )}
                      </Box>
                    )}

                    {filtro !== "todos" && (
                      <Box sx={{ display: "flex", justifyContent: "flex-end", px: 2, py: 0.5 }}>
                        <Botao
                          variante="texto"
                          tamanho="pequeno"
                          onClick={() => setFiltro("todos")}
                          sx={{ px: 0 }}
                        >
                          Ver todos
                        </Botao>
                      </Box>
                    )}

                    {carregando ? (
                      <Stack role="status" spacing={1} sx={{ minHeight: 160, p: 2 }}>
                        <TextoDeCarregamento>Carregando chamada...</TextoDeCarregamento>
                        {[0, 1, 2].map((linha) => (
                          <Skeleton
                            key={linha}
                            variant="rounded"
                            height={TOKENS_LAYOUT.tabela.linha}
                          />
                        ))}
                      </Stack>
                    ) : ativosDaTurma.length === 0 ? (
                      <EstadoVazio
                        icone={<Simbolo nome="school" />}
                        titulo="Nenhum aluno ativo nesta turma"
                        descricao={
                          podeAdministrar
                            ? "Cadastre alunos na área de Gestão."
                            : "Peça ao administrador para cadastrar os alunos desta turma."
                        }
                      />
                    ) : visiveis.length === 0 ? (
                      <EstadoVazio
                        icone={<Simbolo nome="assignment" />}
                        titulo={
                          filtro === "faltas"
                            ? "Nenhuma falta nesta chamada."
                            : "Nenhum aluno neste filtro."
                        }
                        descricao="O filtro atual não tem alunos para mostrar."
                        acao={
                          <Botao variante="texto" onClick={() => setFiltro("todos")}>
                            Mostrar todos
                          </Botao>
                        }
                      />
                    ) : (
                      <List
                        ref={listaAlunosRef}
                        aria-label="Alunos da chamada"
                        disablePadding
                        sx={{ py: 0 }}
                      >
                        {visiveis.map((aluno) => {
                          const nomeExibido = nomeNaChamada(
                            aluno.nome,
                            mostrarOrigem,
                            aluno.turmaOriginalId !== turmaId,
                          );
                          const partesNome = nomeExibido.trim().split(/\s+/);
                          const iniciais = (
                            (partesNome[0]?.charAt(0) ?? "") +
                            (partesNome.length > 1
                              ? (partesNome[partesNome.length - 1]?.charAt(0) ?? "")
                              : "")
                          ).toUpperCase();
                          const desistente = desistentesDaTurma.has(aluno.id);
                          const faltando = !desistente && ausencias.has(aluno.id);
                          const marcadas = ausencias.get(aluno.id)?.size ?? 0;
                          const parcial =
                            faltando && totalAulasDoDia > 0 && marcadas < totalAulasDoDia;
                          const codigo = justificativas.get(aluno.id) ?? "";
                          const mostrarJustificativa = faltando && !chamadaBloqueada;
                          const justificativaSalva =
                            faltando && chamadaBloqueada && Boolean(codigo);
                          const mostrarAulas =
                            faltando &&
                            configuracoes.frequenciaPorAula &&
                            aulasAbertas === aluno.id &&
                            aulasDoDia.length > 1;
                          const acumulado = acumuladoDe(aluno.id);
                          const temAcumulado = Boolean(
                            acumulado && (acumulado.faltas > 0 || acumulado.faltasJustificadas > 0),
                          );
                          const alertasBeneficios = alertasDoAluno(aluno.id);
                          const esmaecida = desistente || (bloqueado && !chamadaBloqueada);
                          const estado = estadoMarca(aluno.id);
                          return (
                            <ListItem
                              key={aluno.id}
                              disablePadding
                              divider
                              sx={{
                                display: "block",
                                // Status sobre o cartão: 20% no celular e 25% no desktop, como na referência.
                                bgcolor:
                                  estado === "FJ"
                                    ? { xs: TOM_LINHA.FJ.celular, lg: TOM_LINHA.FJ.desktop }
                                    : estado === "F"
                                      ? { xs: TOM_LINHA.F.celular, lg: TOM_LINHA.F.desktop }
                                      : cor.fundoCartao,
                                [noEscuro]: {
                                  bgcolor:
                                    estado === "FJ"
                                      ? cor.container
                                      : estado === "F"
                                        ? TOM_LINHA.F.escuro
                                        : cor.fundoCartao,
                                },
                                ...transicaoCores,
                                "&:last-of-type": { borderBottom: 0 },
                              }}
                            >
                              <Box
                                sx={{
                                  display: "flex",
                                  alignItems: "stretch",
                                }}
                              >
                                <Box
                                  data-faixa-toque
                                  data-aluno={aluno.id}
                                  sx={{
                                    display: "flex",
                                    minHeight: TOKENS_LAYOUT.tabela.linha,
                                    minWidth: 0,
                                    flex: 1,
                                    alignItems: "center",
                                    gap: { xs: espaco.sm, lg: espaco.md },
                                    px: { xs: espaco.md, lg: espaco.lg },
                                    py: { xs: espaco.md, lg: espaco.lg },
                                    position: "relative",
                                    borderRadius: 1,
                                    // O anel de foco do nome contorna a faixa inteira, com o avatar,
                                    // em vez de cruzar o avatar centrado na linha.
                                    "&:has([data-marcar-falta]:focus-visible)": {
                                      outline: `${TOKENS_LAYOUT.campo.foco}px solid ${cor.primaria}`,
                                      outlineOffset: -TOKENS_LAYOUT.campo.foco,
                                    },
                                    ...(bloqueado || desistente
                                      ? {}
                                      : { "&:hover": { backgroundColor: "action.hover" } }),
                                  }}
                                >
                                  <Typography
                                    component="span"
                                    data-numero
                                    sx={{
                                      width: COLUNA_NUMERO.largura,
                                      flexShrink: 0,
                                      textAlign: "right",
                                      ...tipo.monoMedio,
                                      fontVariantNumeric: "tabular-nums",
                                      color: cor.naSuperficieVariante,
                                      opacity: esmaecida ? 0.6 : 1,
                                    }}
                                  >
                                    {numeroNaChamada.get(aluno.id)}
                                  </Typography>
                                  <Box sx={{ minWidth: 0, flex: 1 }}>
                                    <Box
                                      sx={{
                                        display: "flex",
                                        minWidth: 0,
                                        alignItems: "center",
                                        gap: espaco.md,
                                        opacity: esmaecida ? 0.6 : 1,
                                      }}
                                    >
                                      <ButtonBase
                                        type="button"
                                        data-marcar-falta
                                        aria-pressed={faltando}
                                        disabled={bloqueado || desistente}
                                        aria-label={`${nomeExibido}${
                                          mostrarOrigem
                                            ? `, turma original ${rotuloOrigemDe(aluno.turmaOriginalId)}`
                                            : ""
                                        }: ${
                                          desistente
                                            ? "desistente. Marcação bloqueada."
                                            : faltando
                                              ? codigo
                                                ? `falta justificada, ${rotuloJustificativa(codigo, catalogoJustificativas)} em ${marcadas} de ${totalAulasDoDia} aulas. Toque para conferir a justificativa.`
                                                : `falta em ${marcadas} de ${totalAulasDoDia} aulas. Toque para voltar a presente.`
                                              : chamadaNaoIniciada
                                                ? "presença inicial, chamada não iniciada. Toque para marcar falta."
                                                : "presente. Toque para marcar falta."
                                        }${
                                          temAcumulado && acumulado
                                            ? ` No mês. ${fraseAcumulado(acumulado.faltas, acumulado.faltasJustificadas)}`
                                            : ""
                                        }`}
                                        onClick={() => {
                                          if (estado === "FJ") focarJustificativa(aluno.id);
                                          else alternarFalta(aluno.id);
                                        }}
                                        sx={(tema) => ({
                                          position: "static",
                                          display: "flex",
                                          minWidth: 0,
                                          alignItems: "center",
                                          justifyContent: "flex-start",
                                          gap: espaco.md,
                                          // O avatar fica fora do fluxo; o nome começa no mesmo recuo do subtítulo.
                                          pl: { sm: RECUO_SUBTITULO },
                                          borderRadius: 1,
                                          color: "text.primary",
                                          textAlign: "left",
                                          // Amplia o alvo sem cobrir os segmentos nem o aviso de benefício.
                                          ...(!bloqueado && !desistente && estado !== "FJ"
                                            ? {
                                                "&::after": {
                                                  content: '""',
                                                  position: "absolute",
                                                  inset: 0,
                                                },
                                              }
                                            : {}),
                                          "&:focus-visible": {
                                            outline: `${TOKENS_LAYOUT.campo.foco}px solid ${tema.vars.palette.primary.main}`,
                                            outlineOffset: -TOKENS_LAYOUT.campo.foco,
                                          },
                                          // Com :has(), a faixa desenha o anel; sem suporte, fica no nome.
                                          "@supports selector(:has(*))": {
                                            "&:focus-visible": { outline: "none" },
                                          },
                                          "&.Mui-disabled": {
                                            color: "text.primary",
                                            cursor: "not-allowed",
                                          },
                                        })}
                                      >
                                        <Box
                                          aria-hidden="true"
                                          sx={{
                                            // Como na referência, o avatar fica centrado na altura da
                                            // linha, ao lado do nome e do subtítulo.
                                            position: "absolute",
                                            left: {
                                              sm: `calc(${espaco.md} + ${COLUNA_NUMERO.avatarSm})`,
                                              lg: `calc(${espaco.lg} + ${COLUNA_NUMERO.avatarLg})`,
                                            },
                                            top: "50%",
                                            transform: "translateY(-50%)",
                                            width: 36,
                                            height: 36,
                                            borderRadius: "50%",
                                            display: { xs: "none", sm: "grid" },
                                            placeItems: "center",
                                            flexShrink: 0,
                                            ...tipo.rotuloMedio,
                                            // Como na referência, o avatar acompanha a marcação.
                                            bgcolor:
                                              estado === "F"
                                                ? cor.falta
                                                : estado === "FJ"
                                                  ? cor.justificada
                                                  : cor.container,
                                            color:
                                              estado === "F"
                                                ? cor.naFalta
                                                : estado === "FJ"
                                                  ? cor.naJustificada
                                                  : cor.naSuperficieVariante,
                                            ...(estado === "F" || estado === "FJ"
                                              ? {}
                                              : { [noEscuro]: { bgcolor: cor.containerAlto } }),
                                          }}
                                        >
                                          {iniciais}
                                        </Box>
                                        <Typography
                                          component="span"
                                          variant="body2"
                                          sx={{
                                            minWidth: 0,
                                            overflowWrap: "anywhere",
                                            ...tipo.tituloMedio,
                                            fontWeight: 600,
                                          }}
                                        >
                                          {nomeExibido}
                                        </Typography>
                                        {desistente && (
                                          <Selo component="span" rotulo="DESISTENTE" tom="neutro" />
                                        )}
                                      </ButtonBase>
                                    </Box>
                                    {justificativaSalva && (
                                      <Typography
                                        variant="caption"
                                        sx={{
                                          mt: 0.5,
                                          // Alinha com o nome, depois do avatar de 36 px.
                                          pl: { sm: RECUO_SUBTITULO },
                                          display: "block",
                                          color: "justificada.texto",
                                          fontWeight: 500,
                                        }}
                                      >
                                        {rotuloJustificativa(codigo, catalogoJustificativas)}
                                      </Typography>
                                    )}
                                    {parcial ||
                                    acumulado ||
                                    resumo ||
                                    alertasBeneficios.length > 0 ? (
                                      <Stack
                                        direction="row"
                                        spacing={0.75}
                                        useFlexGap
                                        sx={{
                                          mt: "2px",
                                          pl: { sm: RECUO_SUBTITULO },
                                          flexWrap: "wrap",
                                          alignItems: "center",
                                        }}
                                      >
                                        {parcial ? (
                                          <Typography
                                            variant="caption"
                                            sx={{
                                              color: "falta.texto",
                                              opacity: esmaecida ? 0.6 : 1,
                                            }}
                                          >
                                            saiu em parte das aulas
                                          </Typography>
                                        ) : acumulado || resumo ? (
                                          // Subtítulo da referência: "No mês:" com as pílulas ou "Sem faltas no mês".
                                          <Stack
                                            direction="row"
                                            spacing={espaco.xs}
                                            sx={{
                                              alignItems: "center",
                                              opacity: esmaecida ? 0.6 : 1,
                                            }}
                                          >
                                            <Typography
                                              component="span"
                                              sx={{
                                                ...tipo.corpoPequeno,
                                                color: cor.naSuperficieVariante,
                                              }}
                                            >
                                              {temAcumulado ? "No mês:" : "Sem faltas no mês"}
                                            </Typography>
                                            {temAcumulado && acumulado ? (
                                              <>
                                                <PilulaMes valor={acumulado.faltas} falta="F" />
                                                <PilulaMes
                                                  valor={acumulado.faltasJustificadas}
                                                  falta="FJ"
                                                />
                                              </>
                                            ) : null}
                                          </Stack>
                                        ) : null}
                                        {alertasBeneficios.length > 0 && (
                                          <AvisoBeneficioFrequencia
                                            nome={nomeExibido}
                                            alertas={alertasBeneficios}
                                          />
                                        )}
                                      </Stack>
                                    ) : null}
                                  </Box>
                                  {desistente ? (
                                    <Box
                                      component="span"
                                      aria-hidden="true"
                                      data-estado="D"
                                      sx={(tema) => estilosMarca(tema, "D")}
                                    >
                                      D
                                    </Box>
                                  ) : (
                                    <Box
                                      data-estado={estado}
                                      sx={{
                                        display: "flex",
                                        gap: "2px",
                                        p: "2px",
                                        borderRadius: raio.md,
                                        bgcolor: cor.fundoNeutro,
                                        alignSelf: "center",
                                        flexShrink: 0,
                                      }}
                                    >
                                      {(
                                        [
                                          {
                                            letra: "P",
                                            nome: "Presente",
                                            pressionado: !faltando,
                                            fundoClaro: "#DCFCE7",
                                            textoClaro: "#14532D",
                                            fundoEscuro: cor.presente,
                                            textoEscuro: cor.naPresente,
                                          },
                                          {
                                            letra: "F",
                                            pressionado: faltando,
                                            // Com justificativa, a mesma F fica azul e diz isso no nome.
                                            ...(estado === "FJ"
                                              ? {
                                                  nome: "Falta justificada",
                                                  fundoClaro: "justificada.main",
                                                  textoClaro: "justificada.contrastText",
                                                  fundoEscuro: cor.justificada,
                                                  textoEscuro: cor.naJustificada,
                                                }
                                              : {
                                                  nome: "Falta",
                                                  fundoClaro: "#B91C1C",
                                                  textoClaro: "#FFFFFF",
                                                  fundoEscuro: "#F87171",
                                                  textoEscuro: "#450A0A",
                                                }),
                                          },
                                        ] as const
                                      ).map((opcao) => (
                                        <ButtonBase
                                          key={opcao.letra}
                                          type="button"
                                          aria-pressed={opcao.pressionado}
                                          aria-label={`${opcao.nome}: ${nomeExibido}`}
                                          disabled={bloqueado}
                                          onClick={() => {
                                            if (opcao.letra === "P") {
                                              if (faltando) alternarFalta(aluno.id);
                                            } else {
                                              marcarFaltaComOpcoes(aluno.id);
                                            }
                                          }}
                                          sx={(tema) => ({
                                            zIndex: 1,
                                            minWidth: 32,
                                            minHeight: 32,
                                            px: "6px",
                                            borderRadius: raio.padrao,
                                            ...tipo.rotuloMedio,
                                            ...transicaoCores,
                                            fontVariantNumeric: "tabular-nums",
                                            "&:focus-visible": {
                                              outline: `2px solid ${cor.primaria}`,
                                              outlineOffset: "-2px",
                                            },
                                            // O fundo suave de P no claro não distingue a seleção sozinho.
                                            border: "1px solid transparent",
                                            ...(opcao.letra === "P" &&
                                              opcao.pressionado &&
                                              tema.applyStyles("light", {
                                                "@media (forced-colors: none)": {
                                                  borderColor: verde[700],
                                                },
                                              })),
                                            "@media (forced-colors: active)": {
                                              borderColor: opcao.pressionado
                                                ? "Highlight"
                                                : "ButtonText",
                                            },
                                            backgroundColor: opcao.pressionado
                                              ? opcao.fundoClaro
                                              : "transparent",
                                            color: opcao.pressionado
                                              ? opcao.textoClaro
                                              : tema.vars.palette.text.secondary,
                                            ...tema.applyStyles("dark", {
                                              backgroundColor: opcao.pressionado
                                                ? opcao.fundoEscuro
                                                : "transparent",
                                              color: opcao.pressionado
                                                ? opcao.textoEscuro
                                                : tema.vars.palette.text.secondary,
                                            }),
                                          })}
                                        >
                                          {opcao.letra}
                                        </ButtonBase>
                                      ))}
                                    </Box>
                                  )}
                                </Box>
                                {faltando &&
                                  configuracoes.frequenciaPorAula &&
                                  aulasDoDia.length > 1 && (
                                    <Botao
                                      type="button"
                                      variante="contorno"
                                      tamanho="pequeno"
                                      aria-expanded={aulasAbertas === aluno.id}
                                      aria-label={`Aulas em que ${nomeExibido} faltou`}
                                      disabled={bloqueado}
                                      onClick={() =>
                                        setAulasAbertas((atual) =>
                                          atual === aluno.id ? null : aluno.id,
                                        )
                                      }
                                      sx={{ alignSelf: "center", mr: 2, my: 1, flexShrink: 0 }}
                                    >
                                      Aulas
                                    </Botao>
                                  )}
                              </Box>
                              {(mostrarJustificativa || mostrarAulas) && (
                                <Box sx={{ borderTop: 1, borderColor: "divider", px: 2, py: 1.5 }}>
                                  {mostrarJustificativa && (
                                    <Stack
                                      direction="row"
                                      spacing={1}
                                      useFlexGap
                                      sx={{ flexWrap: "wrap", alignItems: "center" }}
                                    >
                                      <Box sx={{ width: "100%" }}>
                                        <Selecionar
                                          id={`justificativa-${aluno.id}`}
                                          valor={codigo}
                                          onValor={(valor) => definirJustificativa(aluno.id, valor)}
                                          disabled={bloqueado}
                                          ariaLabel={`Justificativa da falta de ${nomeExibido}`}
                                          opcoes={opcoesJustificativa}
                                          aberto={justificativaAberta === aluno.id}
                                          onAberto={(aberto) =>
                                            setJustificativaAberta(aberto ? aluno.id : null)
                                          }
                                        />
                                      </Box>
                                      {codigo === JUSTIFICATIVA_OUTROS && (
                                        <Box sx={{ width: "100%" }}>
                                          <CampoTexto
                                            id={`observacao-${aluno.id}`}
                                            valor={observacoes.get(aluno.id) ?? ""}
                                            onValor={(texto) => definirObservacao(aluno.id, texto)}
                                            maxLength={200}
                                            disabled={bloqueado}
                                            placeholder="Observação"
                                            ariaLabel={`Observação da falta de ${nomeExibido}`}
                                            tamanho="pequeno"
                                          />
                                        </Box>
                                      )}
                                    </Stack>
                                  )}
                                  {mostrarAulas && (
                                    <Box sx={{ mt: 1.5 }}>
                                      <Stack
                                        direction="row"
                                        spacing={0.75}
                                        useFlexGap
                                        sx={{ flexWrap: "wrap" }}
                                      >
                                        {aulasDoDia.map((aula) => {
                                          const marcada =
                                            ausencias.get(aluno.id)?.has(aula.id) ?? false;
                                          return (
                                            <ButtonBase
                                              key={aula.id}
                                              type="button"
                                              aria-pressed={marcada}
                                              disabled={bloqueado}
                                              onClick={() => alternarAula(aluno.id, aula.id)}
                                              sx={(tema) => ({
                                                minHeight: 48,
                                                borderRadius: 2,
                                                px: 1.5,
                                                fontVariantNumeric: "tabular-nums",
                                                fontSize: "0.75rem",
                                                fontWeight: 500,
                                                border: `1px solid ${
                                                  marcada
                                                    ? tema.vars.palette.falta.main
                                                    : "transparent"
                                                }`,
                                                backgroundColor: marcada
                                                  ? tema.vars.palette.falta.fraco
                                                  : tema.vars.palette.action.hover,
                                                color: marcada
                                                  ? tema.vars.palette.falta.texto
                                                  : tema.vars.palette.text.primary,
                                                "&.Mui-disabled": {
                                                  backgroundColor:
                                                    tema.vars.palette.action.disabledBackground,
                                                  color: tema.vars.palette.text.disabled,
                                                },
                                              })}
                                            >
                                              {aula.ordem}ª {aula.inicio}
                                            </ButtonBase>
                                          );
                                        })}
                                      </Stack>
                                      <Stack
                                        direction="row"
                                        spacing={1.5}
                                        sx={{ mt: 1, alignItems: "center", flexWrap: "wrap" }}
                                      >
                                        <Botao
                                          variante="texto"
                                          tamanho="pequeno"
                                          disabled={bloqueado}
                                          onClick={() =>
                                            definirAulas(
                                              aluno.id,
                                              aulasDoDia.map((aula) => aula.id),
                                            )
                                          }
                                          sx={{ px: 0 }}
                                        >
                                          Todas
                                        </Botao>
                                        <Botao
                                          variante="texto"
                                          tamanho="pequeno"
                                          disabled={bloqueado}
                                          onClick={() => definirAulas(aluno.id, [])}
                                          sx={{ px: 0 }}
                                        >
                                          Nenhuma
                                        </Botao>
                                      </Stack>
                                    </Box>
                                  )}
                                </Box>
                              )}
                            </ListItem>
                          );
                        })}
                      </List>
                    )}
                  </Paper>
                </Box>
              </>
            )}
          </Grid>
        </Grid>

        {!painelLateral && barraSalvamento}
      </Box>

      <DialogoConfirmacao
        aberto={faseDaRevisao === "revisao" || verificando}
        titulo={correcao ? "Salvar correção da chamada?" : "Salvar chamada?"}
        descricao={
          <Stack spacing={1.5}>
            {erroVerificacao && (
              <Typography role="alert" color="error" variant="body2">
                {erroVerificacao}
              </Typography>
            )}
            <Typography variant="body2">
              {correcao
                ? `A versão salva de ${turma?.rotulo ?? "turma"} em ${rotuloDia} será substituída pelas marcações atuais e a chamada voltará a ficar bloqueada.`
                : `Confira as marcações de ${turma?.rotulo ?? "turma"} em ${rotuloDia}. A chamada será bloqueada para edição depois do salvamento.`}
            </Typography>
            <Stack
              direction="row"
              sx={{
                border: 1,
                borderColor: "divider",
                borderRadius: 2,
                backgroundColor: "background.paper",
              }}
            >
              {(
                [
                  ["Faltas", contagemFaltas, "falta.texto"],
                  ["Justificadas", contagemJustificadas, "justificada.texto"],
                  ["Presentes", contagemPresencas, "primary.main"],
                ] as const
              ).map(([rotulo, valor, cor], indice) => (
                <Box
                  key={rotulo}
                  sx={{
                    display: "flex",
                    flex: "1 1 0",
                    minWidth: 0,
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 0.25,
                    px: 1,
                    py: 1.5,
                    ...(indice > 0 ? { borderLeft: 1, borderColor: "divider" } : {}),
                  }}
                >
                  <Typography
                    variant="caption"
                    sx={{
                      color: "text.secondary",
                      fontWeight: 500,
                      overflowWrap: "anywhere",
                      textAlign: "center",
                    }}
                  >
                    {rotulo}
                  </Typography>
                  <Typography
                    variant="h6"
                    sx={{ fontWeight: 600, fontVariantNumeric: "tabular-nums", color: cor }}
                  >
                    {valor}
                  </Typography>
                </Box>
              ))}
            </Stack>
            {contagemJustificadas > 0 && (
              <Typography variant="caption" color="text.secondary">
                O total de faltas inclui as justificadas.
              </Typography>
            )}
            {sabadoLiberado && (
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                Sábado letivo liberado para esta turma e data.
              </Typography>
            )}
          </Stack>
        }
        onConfirmar={() => void prepararSalvamento()}
        onCancelar={() => setFaseDaRevisao("fechada")}
        aposFechar={() => {
          restaurarGatilhoSeMoveu(gatilhoDaRevisaoRef.current);
          gatilhoDaRevisaoRef.current = null;
          setFaseDaRevisao((fase) => (fase === "transicao" ? "historica" : fase));
        }}
        rotuloConfirmar={verificando ? "Verificando chamada..." : "Salvar"}
        rotuloCancelar="Continuar revisando"
        acoesEmUmaLinhaQuandoCouberem
        operacaoEmAndamento={verificando || salvando}
      />

      <DialogoConfirmacao
        aberto={descartarAberto}
        titulo="Descartar alterações?"
        descricao="As marcações não salvas serão descartadas e a última versão salva será recarregada."
        onConfirmar={() => {
          setDescartarAberto(false);
          descartar();
        }}
        onCancelar={() => setDescartarAberto(false)}
        aposFechar={() => {
          restaurarGatilhoSeMoveu(gatilhoDoDescarteRef.current);
          gatilhoDoDescarteRef.current = null;
        }}
        rotuloConfirmar="Descartar"
        rotuloCancelar="Continuar marcando"
        destrutivo
      />

      <DialogoConfirmacao
        aberto={desbloqueio !== null}
        titulo={tituloDesbloqueio}
        descricao={descricaoDesbloqueio}
        onConfirmar={() => {
          setDesbloqueio(null);
          confirmarDesbloqueio();
        }}
        onCancelar={() => setDesbloqueio(null)}
        rotuloConfirmar="Desbloquear"
        rotuloCancelar="Cancelar"
      />

      <Dialogo
        aberto={faseDaRevisao === "historica"}
        onFechar={cancelarHistorico}
        titulo="Confirmar chamada histórica?"
        descricao={`Não foi possível comprovar a composição desta turma em ${rotuloDia}. A confirmação fica registrada na auditoria. Se selecionar Cancelar, a chamada não será salva.`}
        acoes={
          <>
            <Botao variante="texto" onClick={cancelarHistorico}>
              Cancelar
            </Botao>
            <Botao variante="secundario" onClick={() => void confirmarHistorico()}>
              Confirmar e salvar
            </Botao>
          </>
        }
      >
        <Campo id="motivo-historico" rotulo="Motivo (opcional)" erro={erroHistorico || undefined}>
          <CampoTexto
            id="motivo-historico"
            valor={motivoHistorico}
            onValor={setMotivoHistorico}
            maxLength={200}
            placeholder="Ex.: chamada do diário de papel"
            erro={erroHistorico || undefined}
          />
        </Campo>
      </Dialogo>
    </Box>
  );
}
