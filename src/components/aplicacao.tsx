"use client";

// Shell autenticado: AppBar, gaveta permanente ou modal, visões montadas e
// navegação local preservando rascunhos, rolagem, URL e foco.
import { ProvedorVisibilidadeGraficos } from "@/components/graficos/visibilidade-graficos";
import {
  Fragment,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import dynamic from "next/dynamic";
import { useTheme } from "@mui/material/styles";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Slide from "@mui/material/Slide";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useAvisosDaSessao } from "@/lib/avisos";
import { useReferenciaDaSessao, useSaidaSessao } from "@/components/entrada/transicao-sessao";
import type {
  Aluno,
  Configuracoes,
  Frequencia,
  JustificativaConfigurada,
  LiberadorConfigurado,
  ResumoAcumulado,
  SaidaAntecipada,
  Serie,
  Turma,
} from "@/domain/frequencia";
import { horarioVigente } from "@/domain/frequencia";
import { useSaidasMensais } from "@/components/movimentacoes/use-historico-movimentacoes";
import {
  botoesAtivosDaBarra,
  METADADOS_DESTINO_BARRA,
  type DestinoBarraInferior,
} from "@/domain/barra-inferior";
import {
  ehSomenteConsulta,
  podePlanejarHorarios,
  temCapacidade,
  type Identidade,
} from "@/domain/usuarios";
import { pedir } from "@/lib/api-cliente";
import { temRascunhoChamada } from "@/lib/rascunho-chamada";
import { MenuConta, type AcaoConta } from "@/components/conta/menu-conta";
import { ProvedorAtualizacao } from "@/components/atualizacao/contexto-atualizacao";
import { BotaoAtualizar } from "@/components/ui/mui/botao-atualizar";
import { BotaoIcone } from "@/components/ui/mui/botao";
import { SeletorTema } from "@/components/ui/mui/seletor-tema";
import { LayoutConteudo, type LarguraConteudo } from "@/components/layout/layout-conteudo";
import {
  LugarSeloCabecalho,
  medirCabecalhoParaAvisos,
  PilulaCabecalho,
  ProvedorCabecalho,
  SeloAtualizado,
} from "@/components/layout/cabecalho";
import { MarcaCompacta, MarcaTrilho } from "@/components/layout/marca";
import { BarraInferiorMobile, type ItemBarraInferior } from "@/components/layout/barra-inferior";
import { estiloZoomDaTela, useZoomDaTela } from "@/components/layout/preferencia-zoom";
import { CATALOGO_BI, CATALOGO_VISOES } from "@/components/layout/catalogo-destinos";
import { FolhaMais } from "@/components/layout/folha-mais";
import {
  construirContextoFolhaMais,
  manterLeituraDoMesCorrente,
  type DestinoFolhaMais,
  type LeituraMensalDeFrequencias,
} from "@/components/layout/contexto-folha-mais";
import VistaFrequencia from "@/components/chamada/vista-frequencia";
import VistaChamadaParcial from "@/components/chamada-parcial/vista-frequencia-parcial";
import VistaHorarios from "@/components/horarios/vista-horarios";
import VistaPainel from "@/components/painel/vista-painel";
import VistaMovimentacoes from "@/components/movimentacoes/vista-movimentacoes";
import VistaRelatorios from "@/components/relatorios/vista-relatorios";
import {
  DESTINOS_DA_CONSULTA,
  OpcoesRelatorios,
  type DestinoRelatorios,
} from "@/components/relatorios/navegacao-relatorios";
import VistaAlunos from "@/components/alunos/vista-alunos";
import VistaProvas from "@/components/provas/vista-provas";
import VistaGestao from "@/components/gestao/vista-gestao";
import {
  categoriaDe,
  type CadastroGestao,
  type DestinoConfiguracoes,
} from "@/components/gestao/destinos-gestao";
import {
  GrupoGaveta,
  ItemGaveta,
  NavegacaoConfiguracoesMovel,
  OpcaoGaveta,
  OpcoesConfiguracoes,
  OpcoesGestao,
} from "@/components/gestao/navegacao-gestao";
import { DialogoConfirmacao } from "@/components/ui/mui/dialogo-confirmacao";
import DialogoSenha from "@/components/conta/dialogo-senha";
import DialogoNotificacoes from "@/components/conta/dialogo-notificacoes";
import DialogoSobre from "@/components/dialogo-sobre";
import RegistroPwa from "@/components/pwa/registro-pwa";
import { useAnimacoesDaInterface } from "@/theme/animacoes-da-interface";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, familia, tipo, truncar } from "@/theme/sistema";
import {
  criarNiveisGaveta,
  NiveisGaveta,
  type PassoGaveta,
} from "@/components/layout/niveis-gaveta";
import { IndicadorDeCarregamento } from "@/components/ui/mui/texto-de-carregamento";
import { LimiteLeituraDaVisao, QuadroDasVisoes } from "@/components/layout/quadro-das-visoes";
import { Simbolo, iconeSimbolo } from "./ui/mui/simbolo";

const VistaGeradorHorarios = dynamic(
  () => import("@/components/gerador-horarios/vista-gerador-horarios"),
);

export type Visao = DestinoBarraInferior;

interface Props {
  usuario: Identidade;
  carregadoEm: string;
  diaCorrente: string;
  fuso: string;
  visaoInicial?: string;
  abaGestaoInicial?: "configuracoes";
  planilhaInicial?: "FREQUENCIA" | "SAIDAS" | "PARCIAL";
  abaMovimentacaoInicial?: "saidas" | "entradas";
  seriesIniciais: Serie[];
  turmasIniciais: Turma[];
  alunosIniciais: Aluno[];
  frequenciasIniciais: Frequencia[];
  saidasIniciais: SaidaAntecipada[];
  justificativasIniciais: JustificativaConfigurada[];
  liberadoresIniciais: LiberadorConfigurado[];
  configuracoesIniciais: Configuracoes;
  resumoInicial: ResumoAcumulado | null;
}

/** Indicador de subnível dos itens Relatórios e Gestão no trilho. */
const INDICADOR_SUBNIVEL = iconeSimbolo("chevron_right", { peso: 600 });

const MEDIA_CONFIG_ESTREITA = "@media (max-width:359.95px)";
const MEDIA_CONFIG_COMPACTA = "@media (max-width:415.95px)";
const MEDIA_CONFIG_MENOR = "@media (max-width:383.95px)";

/** Ícones do cabeçalho sem contêiner, como na referência; no celular o alvo chega a 48 px. */
const ESTILO_ICONE_CABECALHO = {
  bgcolor: "transparent",
  borderColor: "transparent",
  color: cor.naSuperficieVariante,
  "@media (hover: hover)": {
    "&:hover:not(:disabled)": { bgcolor: cor.fundoRealce, color: cor.naSuperficie },
  },
  [`@media (max-width:${TOKENS_LAYOUT.breakpoints.lg - 0.05}px)`]: {
    width: TOKENS_LAYOUT.alvoToque,
    height: TOKENS_LAYOUT.alvoToque,
  },
} as const;
const VISOES: Visao[] = [
  "painel",
  "chamada",
  "horarios",
  "gerador-horarios",
  "chamada-parcial",
  "saidas",
  "relatorios",
  "provas",
  "alunos",
  "gestao",
];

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

function visaoValida(valor: string | undefined): Visao | null {
  // Valores antigos do manifest e de links continuam abrindo a área certa.
  if (valor === "frequencia") return "chamada";
  if (valor === "historico" || valor === "grade") return "relatorios";
  return VISOES.find((visao) => visao === valor) ?? null;
}

function destinoRelatoriosDe(valor: string | undefined): DestinoRelatorios {
  return valor === "historico" || valor === "grade" ? valor : "resumo";
}

/** Destino inicial dos Relatórios; quem só consulta abre a Grade quando o pedido está fora da sua lista. */
function destinoInicialDeRelatorios(
  valor: string | undefined,
  permitidos: readonly DestinoRelatorios[] | undefined,
): DestinoRelatorios {
  const pedido = destinoRelatoriosDe(valor);
  return !permitidos || permitidos.includes(pedido) ? pedido : "grade";
}

function larguraDaVisao(visao: Visao, emConfiguracoes: boolean): LarguraConteudo {
  // Relatórios largos e a Grade usam a largura excepcional. As visões do diário
  // precisam acomodar os indicadores ou os filtros sem comprimir a lista.
  if (visao === "relatorios" || visao === "gerador-horarios") return "larga";
  if (visao === "gestao") return emConfiguracoes ? "leitura" : "gestao";
  if (visao === "painel" || visao === "chamada" || visao === "chamada-parcial") return "gestao";
  return "leitura";
}

interface ItemNav {
  visao: Visao;
  rotulo: string;
  /** Glifo do item no trilho, preenchido quando o destino está ativo. */
  simbolo: string;
}

const itemNav = (visao: Visao): ItemNav => ({
  visao,
  rotulo: CATALOGO_VISOES[visao].titulo,
  simbolo: CATALOGO_VISOES[visao].icone,
});

const ITEM_PAINEL = itemNav("painel");
const ITENS_INICIAIS: ItemNav[] = [ITEM_PAINEL, itemNav("chamada"), itemNav("horarios")];
const ITEM_SAIDAS = itemNav("saidas");
const ITEM_RELATORIOS = itemNav("relatorios");
const ITEM_PROVAS = itemNav("provas");
const ITEM_CHAMADA_PARCIAL = itemNav("chamada-parcial");
const ITEM_ALUNOS = itemNav("alunos");
const ITEM_GESTAO = itemNav("gestao");

function ListaGaveta({
  estado,
  movel,
  children,
}: {
  estado: PassoGaveta;
  movel: boolean;
  children: React.ReactNode;
}) {
  const opcoesRef = useRef<HTMLUListElement | null>(null);
  const limiteRef = useRef<HTMLSpanElement>(null);
  const nivelComFoco = useRef(estado.nivel);
  // Montagens novas (incluindo reabertura do modal) não repetem a última entrada.
  const [entrada, setEntrada] = useState<PassoGaveta>({ nivel: estado.nivel });
  if (entrada.nivel !== estado.nivel) setEntrada(estado);
  const { animacoesAtivas } = useAnimacoesDaInterface();
  const tema = useTheme();
  const desktop = useMediaQuery(tema.breakpoints.up("lg"));
  const visivel = movel !== desktop;
  const voltando = entrada.sentido === "voltar";

  useLayoutEffect(() => {
    if (nivelComFoco.current === estado.nivel) return;
    nivelComFoco.current = estado.nivel;
    const lista = opcoesRef.current;
    if (!visivel || !lista?.getClientRects().length || !estado.foco) return;
    lista.querySelector<HTMLElement>(`[data-foco-gaveta="${estado.foco}"]`)?.focus();
  }, [estado, visivel]);

  return (
    <Box component="nav" aria-label="Seções do aplicativo" sx={{ position: "relative" }}>
      <Box
        component="span"
        ref={limiteRef}
        aria-hidden="true"
        sx={{ position: "absolute", top: 0, left: voltando ? "calc(100% - 24px)" : 24 }}
      />
      <Slide
        key={estado.nivel}
        in
        appear={Boolean(entrada.sentido) && visivel && animacoesAtivas}
        direction={voltando ? "right" : "left"}
        container={(lista) => limiteRef.current ?? lista}
        timeout={tema.transitions.duration.shorter}
      >
        <Box
          component="ul"
          ref={opcoesRef}
          sx={{
            display: "flex",
            flexDirection: "column",
            gap: espaco.lg,
            listStyle: "none",
            m: 0,
            p: 0,
            // Cancela uma transição em curso sem remontar o item focado.
            ...((!visivel || !animacoesAtivas) && { transition: "none !important" }),
          }}
        >
          {children}
        </Box>
      </Slide>
    </Box>
  );
}

type AlvoChamada = { dia: string; turmaId: string };
type DestinoNavegacao = {
  visao: Visao;
  alvoChamada?: AlvoChamada;
  alvoParcial?: { dia: string };
  relatorio?: DestinoRelatorios;
  cadastro?: CadastroGestao;
  configuracao?: DestinoConfiguracoes;
};
type DestinoFocoMenu = "gatilho" | "dialogo" | "largura" | DestinoNavegacao;
type FecharMenu = (destino?: DestinoFocoMenu) => void;

function focarTituloAtivo(conteudo: HTMLElement | null) {
  const painel = conteudo?.querySelector<HTMLElement>("section:not([hidden])[role=group]");
  const tituloConfiguracoes = painel?.querySelector<HTMLElement>(
    "[data-titulo-configuracoes]:not([hidden] *)",
  );
  const tituloRelatorio = painel?.querySelector<HTMLElement>(
    'section[aria-label="Relatórios"] :is(h1, h2):not([hidden] *)',
  );
  const titulo =
    tituloConfiguracoes ??
    tituloRelatorio ??
    painel?.querySelector<HTMLElement>("h1:not([hidden] *)");
  const alvo = titulo ?? painel ?? conteudo;
  if (!alvo) return;
  alvo.tabIndex = -1;
  alvo.focus({ preventScroll: true });
}

interface DialogoPendenciaProps {
  aberto: boolean;
  titulo: string;
  descricao: string;
  rotuloConfirmar: string;
  destrutivo?: boolean;
  desabilitado?: boolean;
  onCancelar: () => void;
  onConfirmar: () => void;
  onFechado: () => void;
}

function DialogoPendencia({
  aberto,
  titulo,
  descricao,
  rotuloConfirmar,
  destrutivo = false,
  desabilitado = false,
  onCancelar,
  onConfirmar,
  onFechado,
}: DialogoPendenciaProps) {
  return (
    <DialogoConfirmacao
      aberto={aberto}
      titulo={titulo}
      descricao={descricao}
      rotuloConfirmar={rotuloConfirmar}
      rotuloCancelar="Continuar aqui"
      destrutivo={destrutivo}
      operacaoEmAndamento={desabilitado}
      fecharNoVeu
      devolverFoco={false}
      onCancelar={onCancelar}
      onConfirmar={onConfirmar}
      aposFechar={onFechado}
    />
  );
}

export default function Aplicacao({
  usuario,
  carregadoEm,
  diaCorrente,
  fuso,
  visaoInicial,
  abaGestaoInicial,
  planilhaInicial,
  abaMovimentacaoInicial,
  seriesIniciais,
  turmasIniciais,
  alunosIniciais,
  frequenciasIniciais,
  saidasIniciais,
  justificativasIniciais,
  liberadoresIniciais,
  configuracoesIniciais,
  resumoInicial,
}: Props) {
  const { avisarErro, avisarInfo } = useAvisosDaSessao();
  const { zoom } = useZoomDaTela();
  const referenciaSessao = useReferenciaDaSessao();
  const ehAdmin = temCapacidade(usuario.papel, "administrar");
  const podeOperar = temCapacidade(usuario.papel, "operar");
  // Papel que só consulta (Secretaria): Painel e Relatórios, e Provas em leitura quando a
  // área está ligada. O servidor recusa o resto pelas capacidades; aqui a interface apenas
  // não oferece o que não abriria.
  const somenteConsulta = ehSomenteConsulta(usuario.papel);
  const destinosDoPapel = somenteConsulta ? DESTINOS_DA_CONSULTA : undefined;
  const podeReceberAvisos = temCapacidade(usuario.papel, "receberNotificacoes");
  // Para a administração, um link antigo para Alunos abre o cadastro na Gestão.
  const visaoPedida = visaoValida(visaoInicial);
  const alunosPelaGestao = ehAdmin && visaoPedida === "alunos";
  const pedida = alunosPelaGestao ? "gestao" : visaoPedida;
  const inicial =
    pedida &&
    (!somenteConsulta || pedida === "painel" || pedida === "relatorios" || pedida === "provas") &&
    (pedida !== "gestao" || ehAdmin) &&
    (pedida !== "gerador-horarios" ||
      podePlanejarHorarios(usuario.papel, configuracoesIniciais.geradorParaCoordenacao)) &&
    (pedida !== "chamada-parcial" || podeOperar) &&
    (pedida !== "provas" ||
      ((podeOperar || somenteConsulta) && configuracoesIniciais.provasNaNavegacao)) &&
    (pedida !== "saidas" || configuracoesIniciais.saidaAntecipada)
      ? pedida
      : "painel";
  const [visao, setVisao] = useState<Visao>(inicial);
  const [cadastro, setCadastro] = useState<CadastroGestao>(alunosPelaGestao ? "alunos" : "series");
  const [emConfiguracoes, setEmConfiguracoes] = useState(
    Boolean(abaGestaoInicial || planilhaInicial),
  );
  const [destinoConfiguracoes, setDestinoConfiguracoes] = useState<DestinoConfiguracoes>(
    planilhaInicial ? "planilhas" : "geral",
  );
  const [niveis] = useState(() =>
    criarNiveisGaveta({
      nivel:
        inicial === "gestao" && emConfiguracoes
          ? "configuracoes"
          : inicial === "gestao" || inicial === "relatorios"
            ? inicial
            : "principal",
      categoria: planilhaInicial ? null : "escola",
    }),
  );
  const iniciarTrocaRef = useRef<((acao: () => void) => void) | null>(null);
  const [destinoRelatorios, setDestinoRelatorios] = useState(() =>
    destinoInicialDeRelatorios(visaoInicial, destinosDoPapel),
  );
  const relatorioAnterior = useRef(destinoRelatorios);
  const gestaoAnterior = useRef({ cadastro, emConfiguracoes, destinoConfiguracoes });
  const [visitadas, setVisitadas] = useState<Set<Visao>>(() => new Set([inicial]));
  // Uma renderização abandonada não transforma a intenção em visita.
  if (!visitadas.has(visao)) setVisitadas(new Set(visitadas).add(visao));
  const [series, setSeries] = useState<Serie[]>(seriesIniciais);
  const [turmas, setTurmas] = useState<Turma[]>(turmasIniciais);
  const turmasDeHoje = useMemo(
    () =>
      turmas.map((turma) => ({
        ...turma,
        horarios: turma.horarios.filter((aula) => horarioVigente(aula, diaCorrente)),
      })),
    [turmas, diaCorrente],
  );
  const [alunos, setAlunos] = useState<Aluno[]>(alunosIniciais);
  const mesCorrente = diaCorrente.slice(0, 7);
  const [frequencias, setFrequencias] = useState<Frequencia[]>(frequenciasIniciais);
  const [leituraDaFolha, setLeituraDaFolha] = useState<LeituraMensalDeFrequencias | null>(() => ({
    mes: mesCorrente,
    frequencias: frequenciasIniciais,
  }));
  const [carregandoFrequencias, setCarregandoFrequencias] = useState(false);
  const [erroFrequencias, setErroFrequencias] = useState("");
  const pedidoFrequencias = useRef(0);
  const pedidoDoMesCorrente = useRef(0);
  const {
    registros: saidas,
    leitura: leituraSaidasMensais,
    recarregar: recarregarSaidas,
  } = useSaidasMensais(diaCorrente.slice(0, 7), saidasIniciais);
  const [justificativas, setJustificativas] =
    useState<JustificativaConfigurada[]>(justificativasIniciais);
  const [liberadores, setLiberadores] = useState<LiberadorConfigurado[]>(liberadoresIniciais);
  const [configuracoes, setConfiguracoes] = useState<Configuracoes>(configuracoesIniciais);
  const [resumo, setResumo] = useState<ResumoAcumulado | null>(resumoInicial);
  const [versaoFrequencias, setVersaoFrequencias] = useState(0);
  const [mes, setMes] = useState(mesCorrente);
  const [alvo, setAlvo] = useState<AlvoChamada | null>(null);
  const [alvoParcial, setAlvoParcial] = useState<DestinoNavegacao["alvoParcial"]>();
  const [pendencias, setPendencias] = useState<Visao[]>([]);
  const [configuracaoPendente, setConfiguracaoPendente] = useState(false);
  const [alvoSalvarConfiguracoes, setAlvoSalvarConfiguracoes] = useState<HTMLElement | null>(null);
  const [saidaComPendencia, setSaidaComPendencia] = useState(false);
  const [navegacaoPendente, setNavegacaoPendente] = useState<DestinoNavegacao | null>(null);
  const [folhaMaisAberta, setFolhaMaisAberta] = useState(false);
  const [senhaAberta, setSenhaAberta] = useState(false);
  const [notificacoesAbertas, setNotificacoesAbertas] = useState(false);
  const [sobreAberto, setSobreAberto] = useState(false);
  const gatilhoMaisRef = useRef<HTMLButtonElement | null>(null);
  const origemFolhaMaisRef = useRef<HTMLButtonElement | null>(null);
  const origemDialogoRef = useRef<HTMLElement | null>(null);
  const destinoConfirmadoRef = useRef<DestinoNavegacao | null>(null);
  const destinoAguardadoRef = useRef<DestinoNavegacao | null>(null);
  const destinoEmTrocaRef = useRef<DestinoNavegacao | null>(null);
  const conteudoRef = useRef<HTMLElement | null>(null);
  const raizRef = useRef<HTMLDivElement | null>(null);
  const [offline, setOffline] = useState(false);
  const pagerRef = useRef<HTMLDivElement | null>(null);
  // Posição de rolagem de cada painel, para os painéis distantes não a perderem.
  const posicoes = useRef(new Map<Visao, number>());

  useLayoutEffect(() => {
    if (relatorioAnterior.current === destinoRelatorios) return;
    relatorioAnterior.current = destinoRelatorios;
    posicoes.current.delete("relatorios");
    pagerRef.current
      ?.querySelector<HTMLElement>('section[role="group"][aria-label="Relatórios"]')
      ?.scrollTo({ top: 0 });
  }, [destinoRelatorios]);

  const correspondeAoDestino = useCallback(
    (destino: DestinoNavegacao) =>
      visao === destino.visao &&
      (destino.alvoChamada === undefined || destino.alvoChamada === alvo) &&
      (destino.alvoParcial === undefined || destino.alvoParcial === alvoParcial) &&
      (destino.relatorio === undefined || destinoRelatorios === destino.relatorio) &&
      (destino.cadastro === undefined || (!emConfiguracoes && cadastro === destino.cadastro)) &&
      (destino.configuracao === undefined ||
        (emConfiguracoes && destinoConfiguracoes === destino.configuracao)),
    [visao, alvo, alvoParcial, destinoRelatorios, cadastro, emConfiguracoes, destinoConfiguracoes],
  );

  // O fechamento do modal e a prontidão do destino podem ocorrer em qualquer ordem.
  const tentarFocarVisaoAtiva = useCallback(() => {
    const tentar = () => {
      const destino = destinoAguardadoRef.current;
      if (!destino || !correspondeAoDestino(destino)) return;
      if (pagerRef.current?.inert) {
        requestAnimationFrame(tentar);
        return;
      }
      if (raizRef.current?.hasAttribute("data-gaveta-aberta")) return;
      destinoAguardadoRef.current = null;
      focarTituloAtivo(conteudoRef.current);
    };
    tentar();
  }, [correspondeAoDestino]);
  const aoFinalizarTroca = useCallback(() => {
    const emTroca = destinoEmTrocaRef.current;
    if (emTroca && correspondeAoDestino(emTroca)) destinoEmTrocaRef.current = null;
    tentarFocarVisaoAtiva();
  }, [correspondeAoDestino, tentarFocarVisaoAtiva]);

  function focarDepoisDoFechamento(destino: DestinoNavegacao) {
    destinoAguardadoRef.current = destino;
    tentarFocarVisaoAtiva();
  }

  const podePlanejar = podePlanejarHorarios(usuario.papel, configuracoes.geradorParaCoordenacao);
  const itens = useMemo<ItemNav[]>(() => {
    if (somenteConsulta) {
      return configuracoes.provasNaNavegacao
        ? [ITEM_PAINEL, ITEM_RELATORIOS, ITEM_PROVAS]
        : [ITEM_PAINEL, ITEM_RELATORIOS];
    }
    const lista = [...ITENS_INICIAIS];
    if (podeOperar) lista.splice(2, 0, ITEM_CHAMADA_PARCIAL);
    if (podePlanejar) lista.push(itemNav("gerador-horarios"));
    if (configuracoes.saidaAntecipada) lista.push(ITEM_SAIDAS);
    lista.push(ITEM_RELATORIOS);
    if (podeOperar && configuracoes.provasNaNavegacao) lista.push(ITEM_PROVAS);
    // A administração cadastra e consulta alunos dentro da Gestão; a consulta avulsa é da coordenação.
    lista.push(ehAdmin ? ITEM_GESTAO : ITEM_ALUNOS);
    return lista;
  }, [
    configuracoes.provasNaNavegacao,
    configuracoes.saidaAntecipada,
    ehAdmin,
    podeOperar,
    podePlanejar,
    somenteConsulta,
  ]);
  const indiceAtivo = itens.findIndex((item) => item.visao === visao);
  const emConfigAtiva = visao === "gestao" && emConfiguracoes;
  const categoriaAtiva = categoriaDe(destinoConfiguracoes);
  const secaoAtiva =
    "secoes" in categoriaAtiva
      ? categoriaAtiva.secoes.find(({ valor }) => valor === destinoConfiguracoes)
      : undefined;
  const tituloAtual = emConfigAtiva
    ? "Configurações"
    : (itens.find((item) => item.visao === visao)?.rotulo ?? "FrequenciApp");

  const itensBarra = useMemo<ItemBarraInferior[]>(() => {
    const disponiveis = itens.map((item) => item.visao);
    return botoesAtivosDaBarra(usuario.papel, configuracoes.barraInferior, disponiveis).flatMap(
      (alvo) => {
        const item = itens.find((atual) => atual.visao === alvo);
        if (!item) return [];
        const meta = METADADOS_DESTINO_BARRA[alvo];
        return [
          {
            visao: item.visao,
            rotulo: item.rotulo,
            rotuloCurto: meta.rotuloCurto,
            icone: meta.icone,
          },
        ];
      },
    );
  }, [configuracoes.barraInferior, itens, usuario.papel]);

  const frequenciasDaFolha =
    leituraDaFolha?.mes === mesCorrente ? leituraDaFolha.frequencias : null;
  const contextoFolha = useMemo(
    () =>
      construirContextoFolhaMais({
        usuario,
        diaCorrente,
        fuso,
        carregadoEm,
        online: !offline,
        visaoAtual: visao,
        emConfiguracoes,
        cadastroAtual: cadastro,
        destinoConfiguracoesAtual: destinoConfiguracoes,
        destinoRelatoriosAtual: destinoRelatorios,
        saidaAntecipada: configuracoes.saidaAntecipada,
        provasNaNavegacao: configuracoes.provasNaNavegacao,
        geradorParaCoordenacao: configuracoes.geradorParaCoordenacao,
        feriados: configuracoes.feriados,
        periodosLetivos: configuracoes.periodosLetivos,
        turmas,
        alunos,
        frequencias: frequenciasDaFolha,
        pendenteParcial: pendencias.includes("chamada-parcial"),
        pendenteHorarios: pendencias.includes("horarios"),
        pendenteGerador: pendencias.includes("gerador-horarios"),
        pendenteConfiguracao: configuracaoPendente,
        rascunhoChamada:
          pendencias.includes("chamada") || temRascunhoChamada(usuario.id, referenciaSessao),
        visoesNaBarra: itensBarra.map((item) => item.visao),
      }),
    [
      usuario,
      diaCorrente,
      fuso,
      carregadoEm,
      offline,
      visao,
      emConfiguracoes,
      cadastro,
      destinoConfiguracoes,
      destinoRelatorios,
      configuracoes.saidaAntecipada,
      configuracoes.provasNaNavegacao,
      configuracoes.geradorParaCoordenacao,
      configuracoes.feriados,
      configuracoes.periodosLetivos,
      turmas,
      alunos,
      frequenciasDaFolha,
      pendencias,
      configuracaoPendente,
      referenciaSessao,
      itensBarra,
    ],
  );

  function abrirFolhaMais(gatilho: HTMLButtonElement | null) {
    origemFolhaMaisRef.current = gatilho;
    if (!destinoEmTrocaRef.current) destinoAguardadoRef.current = null;
    raizRef.current?.setAttribute("data-gaveta-aberta", "");
    setFolhaMaisAberta(true);
  }

  function escolherDaFolha(destino: DestinoFolhaMais) {
    if ("externa" in destino) return;
    // Cada acionamento reaplica o alvo, inclusive após mudar o dia dentro da Chamada.
    const pedido =
      "alvoChamada" in destino ? { ...destino, alvoChamada: { ...destino.alvoChamada } } : destino;
    escolherDestino(pedido, () => setFolhaMaisAberta(false), true);
  }

  function aoFecharFolha(porPonteiro: boolean) {
    raizRef.current?.removeAttribute("data-gaveta-aberta");
    const gatilho = origemFolhaMaisRef.current;
    origemFolhaMaisRef.current = null;
    if (navegacaoPendente) return;
    const destino = destinoAguardadoRef.current;
    if (destino) {
      focarDepoisDoFechamento(destino);
      return;
    }
    if (gatilho?.isConnected && gatilho.getClientRects().length) {
      // close() pode restaurar o anel da abertura por teclado antes deste retorno.
      if (porPonteiro && document.activeElement === gatilho && gatilho.matches(":focus-visible")) {
        gatilho.blur();
      }
      gatilho.focus(
        porPonteiro ? { preventScroll: true, focusVisible: false } : { preventScroll: true },
      );
    } else {
      focarTituloAtivo(conteudoRef.current);
    }
  }

  useEffect(() => {
    if (!folhaMaisAberta) return;
    const desktop = window.matchMedia(`(min-width: ${TOKENS_LAYOUT.breakpoints.lg}px)`);
    function aoMudarLargura() {
      if (desktop.matches) setFolhaMaisAberta(false);
    }
    desktop.addEventListener("change", aoMudarLargura);
    return () => desktop.removeEventListener("change", aoMudarLargura);
  }, [folhaMaisAberta]);

  const rotuloTurma = useCallback(
    (id: string) => turmas.find((t) => t.id === id)?.rotulo ?? "",
    [turmas],
  );

  const recarregarAlunos = useCallback(async () => {
    const dados = await pedir<{ alunos: Aluno[] }>("/api/alunos");
    setAlunos(dados.alunos);
  }, []);

  const recarregarEscopo = useCallback(async () => {
    const dados = await pedir<{ turmas: Turma[] }>("/api/turmas");
    setTurmas(dados.turmas);
  }, []);

  const recarregarConfiguracoes = useCallback(async () => {
    const dados = await pedir<{ configuracoes: Configuracoes }>("/api/configuracoes");
    setConfiguracoes(dados.configuracoes);
  }, []);

  const recarregarFrequencias = useCallback(
    async (novoMes: string) => {
      const pedido = ++pedidoFrequencias.current;
      if (novoMes === mesCorrente) pedidoDoMesCorrente.current = pedido;
      setMes(novoMes);
      setCarregandoFrequencias(true);
      setErroFrequencias("");
      try {
        const dados = await pedir<{ frequencias: Frequencia[] }>(`/api/frequencias?mes=${novoMes}`);
        // Uma consulta a outro mês não invalida a última leitura de hoje, mesmo se chegar antes.
        if (pedido === pedidoFrequencias.current || pedido === pedidoDoMesCorrente.current) {
          setLeituraDaFolha((anterior) =>
            manterLeituraDoMesCorrente(anterior, mesCorrente, {
              mes: novoMes,
              frequencias: dados.frequencias,
            }),
          );
        }
        if (pedido !== pedidoFrequencias.current) return;
        setFrequencias(dados.frequencias);
        setVersaoFrequencias((valor) => valor + 1);
        try {
          const resumoDados = await pedir<{ resumo: ResumoAcumulado }>(
            `/api/frequencias/resumo?ate=${diaCorrente}`,
          );
          if (pedido === pedidoFrequencias.current) setResumo(resumoDados.resumo);
        } catch {
          // O acumulado é complementar: a chamada segue sem ele.
        }
      } catch (excecao) {
        if (pedido !== pedidoFrequencias.current) return;
        setErroFrequencias("Não foi possível carregar as frequências deste mês.");
        avisarErro(excecao, {
          contexto: "Não foi possível atualizar as frequências.",
          descricao: "As informações na tela podem estar desatualizadas.",
        });
      } finally {
        if (pedido === pedidoFrequencias.current) setCarregandoFrequencias(false);
      }
    },
    [diaCorrente, mesCorrente, avisarErro],
  );

  // Troca de mês nos relatórios recarrega frequências e saídas juntas.
  const recarregarMes = useCallback(
    async (novoMes: string) => {
      try {
        await Promise.all([recarregarFrequencias(novoMes), recarregarSaidas(novoMes)]);
      } catch (excecao) {
        avisarErro(excecao, { contexto: "Não foi possível carregar o mês." });
      }
    },
    [recarregarFrequencias, recarregarSaidas, avisarErro],
  );

  const recarregarJustificativas = useCallback(async () => {
    const dados = await pedir<{ justificativas: JustificativaConfigurada[] }>(
      "/api/justificativas",
    );
    setJustificativas(dados.justificativas);
  }, []);

  const recarregarLiberadores = useCallback(async () => {
    const dados = await pedir<{ liberadores: LiberadorConfigurado[] }>("/api/liberadores");
    setLiberadores(dados.liberadores);
  }, []);

  // Guarda a rolagem uma única vez, ao sair da visão. Ler em cada evento de
  // rolagem custa layout e aparece no perfil de quadros do celular.
  const guardarRolagemAtual = useCallback(() => {
    const item = itens.find((candidato) => candidato.visao === visao);
    if (!item) return;
    const painel = pagerRef.current?.querySelector<HTMLElement>(`[aria-label="${item.rotulo}"]`);
    if (painel) posicoes.current.set(visao, painel.scrollTop);
  }, [itens, visao]);

  const ativarVisao = useCallback(
    (proxima: Visao) => {
      if (!itens.some((item) => item.visao === proxima)) return;
      if (proxima !== visao) guardarRolagemAtual();
      setVisao(proxima);
    },
    [guardarRolagemAtual, itens, visao],
  );
  // A edição manual de horários fica na Gestão. O gerador mantém um rascunho próprio.
  const visaoComRascunho = useCallback(
    (alvo: Visao) =>
      (alvo === "chamada-parcial" && pendencias.includes("chamada-parcial")) ||
      (alvo === "gerador-horarios" && pendencias.includes(alvo)) ||
      (alvo === "gestao" && pendencias.includes("horarios")) ||
      (alvo === "gestao" && configuracaoPendente),
    [pendencias, configuracaoPendente],
  );
  const iniciarTroca = useCallback(
    (destino: DestinoNavegacao, focarAoConcluir = false) => {
      const emTroca = destinoEmTrocaRef.current;
      if (correspondeAoDestino(destino) && (!emTroca || correspondeAoDestino(emTroca))) return;
      destinoEmTrocaRef.current = destino;
      destinoAguardadoRef.current = focarAoConcluir ? destino : null;
      (iniciarTrocaRef.current ?? startTransition)(() => {
        ativarVisao(destino.visao);
        if (destino.alvoChamada) setAlvo(destino.alvoChamada);
        if (destino.alvoParcial) setAlvoParcial(destino.alvoParcial);
        if (destino.relatorio !== undefined) setDestinoRelatorios(destino.relatorio);
        if (destino.cadastro !== undefined) {
          setCadastro(destino.cadastro);
          setEmConfiguracoes(false);
        }
        if (destino.configuracao !== undefined) {
          setDestinoConfiguracoes(destino.configuracao);
          setEmConfiguracoes(true);
        }
      });
    },
    [ativarVisao, correspondeAoDestino],
  );

  const escolherDestino = useCallback(
    (destino: DestinoNavegacao, fecharMenu?: FecharMenu, focarAoConcluir = false) => {
      if (!itens.some((item) => item.visao === destino.visao)) return;
      if (
        destino.relatorio !== undefined &&
        destinosDoPapel &&
        !destinosDoPapel.includes(destino.relatorio)
      )
        return;
      if (destino.alvoChamada && pendencias.includes("chamada")) {
        avisarInfo("Salve ou descarte o rascunho da Chamada antes de mudar de dia ou turma.");
        return;
      }
      if (destino.visao !== visao && visaoComRascunho(visao)) {
        origemDialogoRef.current = fecharMenu
          ? origemFolhaMaisRef.current
          : document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        fecharMenu?.("dialogo");
        setNavegacaoPendente(destino);
        return;
      }
      fecharMenu?.(destino);
      iniciarTroca(destino, focarAoConcluir);
    },
    [avisarInfo, destinosDoPapel, iniciarTroca, itens, pendencias, visao, visaoComRascunho],
  );

  function abrirPeloAtalho(proxima: Visao) {
    escolherDestino({ visao: proxima }, undefined, true);
  }

  const chaveDoDestino =
    visao === "relatorios"
      ? `relatorios:${destinoRelatorios}`
      : visao === "gestao"
        ? emConfiguracoes
          ? `configuracoes:${destinoConfiguracoes}`
          : `gestao:${cadastro}`
        : visao;

  const nivelDaVisao =
    visao === "gestao"
      ? emConfiguracoes
        ? "configuracoes"
        : "gestao"
      : visao === "relatorios"
        ? "relatorios"
        : "principal";
  useLayoutEffect(() => {
    if (niveis.lerDesktop().nivel !== nivelDaVisao) niveis.definir({ nivel: nivelDaVisao });
  }, [nivelDaVisao, visao, niveis]);

  useLayoutEffect(() => {
    const anterior = gestaoAnterior.current;
    gestaoAnterior.current = { cadastro, emConfiguracoes, destinoConfiguracoes };
    if (
      anterior.cadastro === cadastro &&
      anterior.emConfiguracoes === emConfiguracoes &&
      anterior.destinoConfiguracoes === destinoConfiguracoes
    )
      return;
    pagerRef.current?.querySelector<HTMLElement>('[aria-label="Gestão"]')?.scrollTo({ top: 0 });
    posicoes.current.delete("gestao");
  }, [cadastro, emConfiguracoes, destinoConfiguracoes]);

  function devolverFocoDoDialogo() {
    const origem = origemDialogoRef.current;
    // A opção do menu pode ter sido desmontada ou escondida pela mudança de largura.
    if (origem?.isConnected && origem.getClientRects().length > 0) origem.focus();
    else conteudoRef.current?.focus();
  }
  const registrarPendenciasChamada = useCallback((novas: "chamada"[]) => {
    setPendencias((atuais) => [...atuais.filter((item) => item !== "chamada"), ...novas]);
  }, []);
  const registrarPendenciaParcial = useCallback((pendente: boolean) => {
    setPendencias((atuais) => {
      const restantes = atuais.filter((item) => item !== "chamada-parcial");
      return pendente ? [...restantes, "chamada-parcial"] : restantes;
    });
  }, []);
  const registrarPendenciaGerador = useCallback((pendente: boolean) => {
    setPendencias((atuais) => {
      if (atuais.includes("gerador-horarios") === pendente) return atuais;
      return pendente
        ? [...atuais, "gerador-horarios"]
        : atuais.filter((item) => item !== "gerador-horarios");
    });
  }, []);
  const registrarPendenciaHorarios = useCallback((pendente: boolean) => {
    setPendencias((atuais) => {
      const semHorarios = atuais.filter((item) => item !== "horarios");
      return pendente ? [...semHorarios, "horarios"] : semHorarios;
    });
  }, []);
  useEffect(() => {
    const indice = itens.findIndex((item) => item.visao === visao);
    if (indice < 0) return;
    const salvo = posicoes.current.get(visao);
    if (salvo === undefined) return;
    const rotulo = itens[indice]?.rotulo;
    if (!rotulo) return;
    const quadro = window.requestAnimationFrame(() => {
      const painel = pagerRef.current?.querySelector(`[aria-label="${rotulo}"]`);
      if (painel instanceof HTMLElement && painel.scrollTop !== salvo) painel.scrollTop = salvo;
    });
    return () => window.cancelAnimationFrame(quadro);
  }, [itens, visao]);

  // A lista de itens muda quando a área de saídas é ligada ou desligada. A
  // visão ativa volta para um item válido sem perder o estado da chamada.
  useEffect(() => {
    if (itens.length === 0) return;
    if (itens.some((item) => item.visao === visao)) return;
    const alvo = itens[Math.min(Math.max(indiceAtivo, 0), itens.length - 1)];
    if (!alvo || alvo.visao === visao) return;
    const quadro = window.requestAnimationFrame(() => escolherDestino({ visao: alvo.visao }));
    return () => window.cancelAnimationFrame(quadro);
  }, [itens, visao, escolherDestino, indiceAtivo]);

  function abrirFrequencia(dia: string, turmaId: string) {
    escolherDestino({ visao: "chamada", alvoChamada: { dia, turmaId } }, undefined, true);
  }

  function abrirPendencias(dia: string) {
    escolherDestino({ visao: "chamada-parcial", alvoParcial: { dia } }, undefined, true);
  }

  useLayoutEffect(() => {
    if (!alvo) return;
    const painel = pagerRef.current?.querySelector<HTMLElement>(
      'section[aria-label="Chamada"]:not([hidden])',
    );
    if (!painel) return;
    posicoes.current.delete("chamada");
    painel.scrollTo({ top: 0 });
  }, [alvo]);

  useEffect(() => {
    const item = itens.find((i) => i.visao === visao);
    document.title = item ? `${item.rotulo} · FrequenciApp` : "FrequenciApp";
  }, [itens, visao]);

  // O endereço acompanha a visão sem criar navegação de página por visão.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (visao === "painel") url.searchParams.delete("visao");
    else url.searchParams.set("visao", visao);
    window.history.replaceState(
      window.history.state,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
  }, [visao]);

  useEffect(() => {
    function avisarSaida(evento: BeforeUnloadEvent) {
      if (
        pendencias.length > 0 ||
        configuracaoPendente ||
        temRascunhoChamada(usuario.id, referenciaSessao)
      ) {
        evento.preventDefault();
        evento.returnValue = "";
      }
    }
    function aoFicarOffline() {
      setOffline(true);
    }
    function aoFicarOnline() {
      setOffline(false);
    }
    window.addEventListener("beforeunload", avisarSaida);
    window.addEventListener("offline", aoFicarOffline);
    window.addEventListener("online", aoFicarOnline);
    return () => {
      window.removeEventListener("beforeunload", avisarSaida);
      window.removeEventListener("offline", aoFicarOffline);
      window.removeEventListener("online", aoFicarOnline);
    };
  }, [pendencias, configuracaoPendente, usuario.id, referenciaSessao]);

  const { saindo, sair: executarSaida } = useSaidaSessao();

  function confirmarSaida() {
    setSaidaComPendencia(false);
    void executarSaida();
  }

  function renderizarVisao(alvoVisao: Visao, ativo: boolean) {
    return (
      <>
        {alvoVisao === "painel" && (
          <VistaPainel
            ativo={ativo}
            diaCorrente={diaCorrente}
            fuso={fuso}
            mes={mes}
            series={series}
            turmas={turmas}
            alunos={alunos}
            frequencias={frequencias}
            saidas={saidas}
            configuracoes={configuracoes}
            podeOperar={podeOperar}
            onRecarregar={recarregarMes}
            onRecarregarConfiguracoes={recarregarConfiguracoes}
            onAbrirPendencias={podeOperar ? abrirPendencias : undefined}
          />
        )}
        {alvoVisao === "chamada" && (
          <VistaFrequencia
            usuario={usuario}
            ativo={ativo}
            turmas={turmas}
            alunos={alunos}
            diaCorrente={diaCorrente}
            fuso={fuso}
            alvo={alvo}
            configuracoes={configuracoes}
            catalogoJustificativas={justificativas}
            versaoFrequencias={versaoFrequencias}
            onFrequenciasMudaram={recarregarFrequencias}
            onPendencia={registrarPendenciasChamada}
            onAbrirGestao={ehAdmin ? () => abrirPeloAtalho("gestao") : undefined}
          />
        )}
        {alvoVisao === "chamada-parcial" && podeOperar && (
          <VistaChamadaParcial
            series={series}
            turmas={turmas}
            alunos={alunos}
            diaInicial={diaCorrente}
            destinoDia={alvoParcial}
            ativa={ativo}
            fuso={fuso}
            feriados={configuracoes.feriados}
            periodosLetivos={configuracoes.periodosLetivos}
            mostrarSaidas={configuracoes.saidaAntecipada}
            justificativas={justificativas}
            onFrequenciasMudaram={() => recarregarFrequencias(mes)}
            onPendencia={registrarPendenciaParcial}
            onAbrirChamada={abrirFrequencia}
          />
        )}
        {alvoVisao === "gerador-horarios" && podePlanejar && (
          <VistaGeradorHorarios
            turmas={turmasDeHoje}
            diaCorrente={diaCorrente}
            fuso={fuso}
            ehAdmin={ehAdmin}
            ativo={ativo}
            onMudanca={recarregarEscopo}
            onPendencia={registrarPendenciaGerador}
            onRecarregarPermissao={recarregarConfiguracoes}
          />
        )}
        {alvoVisao === "horarios" && (
          <VistaHorarios
            turmas={turmasDeHoje}
            diaCorrente={diaCorrente}
            fuso={fuso}
            editavel={false}
            onMudanca={recarregarEscopo}
          />
        )}
        {alvoVisao === "saidas" && configuracoes.saidaAntecipada && (
          <VistaMovimentacoes
            abaInicial={abaMovimentacaoInicial}
            diaCorrente={diaCorrente}
            fuso={fuso}
            mes={mes}
            turmas={turmas}
            alunos={alunos}
            catalogoJustificativas={justificativas}
            liberadores={liberadores}
            saidas={saidas}
            leituraMensal={leituraSaidasMensais}
            onSaidasMudaram={recarregarSaidas}
            ativo={ativo}
            onAbrirGestao={ehAdmin ? () => abrirPeloAtalho("gestao") : undefined}
          />
        )}
        {alvoVisao === "relatorios" && (
          <VistaRelatorios
            ativo={ativo}
            carregando={carregandoFrequencias}
            erro={erroFrequencias}
            destino={destinoRelatorios}
            destinosPermitidos={destinosDoPapel}
            podeEnviarParaPlanilha={podeOperar}
            mes={mes}
            mesCorrente={diaCorrente.slice(0, 7)}
            diaCorrente={diaCorrente}
            fuso={fuso}
            series={series}
            turmas={turmas}
            alunos={alunos}
            frequencias={frequencias}
            feriados={configuracoes.feriados}
            periodosLetivos={configuracoes.periodosLetivos}
            saidas={saidas}
            resumo={resumo}
            justificativas={justificativas}
            versao={versaoFrequencias}
            bloqueado={pendencias.includes("chamada")}
            rotuloTurma={rotuloTurma}
            onMes={recarregarMes}
            onAbrir={abrirFrequencia}
            onRecarregar={recarregarFrequencias}
          />
        )}
        {alvoVisao === "provas" &&
          configuracoes.provasNaNavegacao &&
          (podeOperar || somenteConsulta) && (
            <VistaProvas
              alunos={alunos}
              turmas={turmas}
              diaCorrente={diaCorrente}
              fuso={fuso}
              modo={somenteConsulta ? "consultar" : "operar"}
            />
          )}
        {alvoVisao === "alunos" && !ehAdmin && (
          <VistaAlunos
            alunos={alunos}
            turmas={turmas}
            fuso={fuso}
            onAtualizar={async () => {
              await Promise.all([recarregarAlunos(), recarregarEscopo()]);
            }}
          />
        )}
        {alvoVisao === "gestao" && ehAdmin && (
          <VistaGestao
            planilhaInicial={planilhaInicial}
            destino={emConfiguracoes ? "configuracoes" : cadastro}
            destinoConfiguracoes={destinoConfiguracoes}
            alvoSalvarConfiguracoes={emConfigAtiva ? alvoSalvarConfiguracoes : null}
            usuarioId={usuario.id}
            series={series}
            turmas={turmasDeHoje}
            alunos={alunos}
            configuracoes={configuracoes}
            diaCorrente={diaCorrente}
            fuso={fuso}
            justificativas={justificativas}
            liberadores={liberadores}
            onSeriesMudaram={async () => {
              const dados = await pedir<{ series: Serie[] }>("/api/series");
              setSeries(dados.series);
            }}
            onTurmasMudaram={async () => {
              await recarregarEscopo();
              const dados = await pedir<{ series: Serie[] }>("/api/series");
              setSeries(dados.series);
            }}
            onAlunosMudaram={recarregarAlunos}
            onConfiguracoesMudaram={setConfiguracoes}
            onJustificativasMudaram={recarregarJustificativas}
            onLiberadoresMudaram={recarregarLiberadores}
            onHorariosMudaram={recarregarEscopo}
            onPendenciaHorarios={registrarPendenciaHorarios}
            onPendenciaConfiguracoes={setConfiguracaoPendente}
            onAbrirSaidas={() => abrirPeloAtalho("saidas")}
            onAbrirParcial={() => abrirPeloAtalho("chamada-parcial")}
          />
        )}
      </>
    );
  }

  function abrirAcaoConta(acao: AcaoConta, gatilho: HTMLElement | null, fecharMenu?: FecharMenu) {
    origemDialogoRef.current = fecharMenu ? origemFolhaMaisRef.current : gatilho;
    if (acao === "sair") {
      const pedeConfirmacao =
        pendencias.length > 0 ||
        configuracaoPendente ||
        temRascunhoChamada(usuario.id, referenciaSessao);
      fecharMenu?.(pedeConfirmacao ? "dialogo" : "gatilho");
      if (pedeConfirmacao) setSaidaComPendencia(true);
      else void executarSaida();
      return;
    }
    fecharMenu?.("dialogo");
    if (acao === "notificacoes") setNotificacoesAbertas(true);
    else if (acao === "senha") setSenhaAberta(true);
    else setSobreAberto(true);
  }

  function renderizarMenu(movel: boolean, fecharMenu?: FecharMenu) {
    function mudarNivel(passo: PassoGaveta, explorar = false) {
      niveis.definir(passo, movel && (explorar || niveis.temExploracaoMovel()));
    }
    const gruposRail = (
      [
        { rotulo: "Diário", visoes: ["painel", "chamada", "chamada-parcial", "saidas"] },
        { rotulo: "Acadêmico", visoes: ["horarios", "gerador-horarios", "provas", "alunos"] },
        { rotulo: "Análise", visoes: ["relatorios"] },
        { rotulo: "Gestão", visoes: ["gestao"] },
      ] as { rotulo: string; visoes: Visao[] }[]
    )
      .map((grupo) => ({
        ...grupo,
        itens: grupo.visoes.flatMap((alvo) => {
          const item = itens.find((atual) => atual.visao === alvo);
          return item ? [item] : [];
        }),
      }))
      .filter((grupo) => grupo.itens.length > 0);
    const podeBi = usuario.papel === "ADMIN" || usuario.papel === "COORDENACAO";
    return (
      <Box
        sx={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          minHeight: 0,
          flex: 1,
        }}
      >
        <NiveisGaveta niveis={niveis} movel={movel}>
          {(estado) => (
            <Box
              sx={{
                display: "flex",
                flexDirection: "column",
                // No nível principal a marca fica a 24 px do menu; nos níveis
                // internos, o botão de retorno entra com 16 px entre os blocos.
                gap: estado.nivel === "principal" ? espaco.xl : espaco.lg,
                p: espaco.lg,
                minHeight: 0,
                flex: 1,
                overflowY: "auto",
                overflowX: "hidden",
                overscrollBehavior: "contain",
              }}
            >
              <MarcaTrilho />
              <ListaGaveta estado={estado} movel={movel}>
                {estado.nivel === "relatorios" ? (
                  <OpcoesRelatorios
                    atual={visao === "relatorios" ? destinoRelatorios : null}
                    destinos={destinosDoPapel}
                    onEscolher={(relatorio) =>
                      escolherDestino({ visao: "relatorios", relatorio }, fecharMenu)
                    }
                    onVoltar={() =>
                      mudarNivel({ nivel: "principal", foco: "relatorios", sentido: "voltar" })
                    }
                  />
                ) : ehAdmin && estado.nivel === "gestao" ? (
                  <OpcoesGestao
                    atual={visao !== "gestao" ? null : emConfiguracoes ? "configuracoes" : cadastro}
                    pendente={visaoComRascunho("gestao")}
                    onCadastro={(cadastro) =>
                      escolherDestino({ visao: "gestao", cadastro }, fecharMenu)
                    }
                    onConfiguracoes={() => {
                      mudarNivel(
                        { nivel: "configuracoes", foco: "voltar", sentido: "entrar" },
                        visao !== "gestao" || !emConfiguracoes,
                      );
                      niveis.expandir(categoriaDe(destinoConfiguracoes).valor, movel);
                    }}
                    onVoltar={() =>
                      mudarNivel({ nivel: "principal", foco: "gestao", sentido: "voltar" })
                    }
                  />
                ) : ehAdmin && estado.nivel === "configuracoes" ? (
                  <OpcoesConfiguracoes
                    atual={visao === "gestao" && emConfiguracoes ? destinoConfiguracoes : null}
                    onEscolher={(configuracao) =>
                      escolherDestino({ visao: "gestao", configuracao }, fecharMenu)
                    }
                    onVoltar={() =>
                      mudarNivel({ nivel: "gestao", foco: "configuracoes", sentido: "voltar" })
                    }
                  />
                ) : (
                  gruposRail.map((grupo) => (
                    <GrupoGaveta key={grupo.rotulo} rotulo={grupo.rotulo}>
                      {grupo.itens.map((item) => (
                        <ItemGaveta key={item.visao}>
                          <OpcaoGaveta
                            rotulo={item.rotulo}
                            simbolo={item.simbolo}
                            atual={visao === item.visao}
                            foco={
                              item.visao === "gestao" || item.visao === "relatorios"
                                ? item.visao
                                : undefined
                            }
                            indicador={
                              item.visao === "gestao" || item.visao === "relatorios"
                                ? INDICADOR_SUBNIVEL
                                : undefined
                            }
                            pendente={
                              pendencias.includes(item.visao) ||
                              (item.visao === "gestao" && visaoComRascunho("gestao"))
                            }
                            onEscolher={() => {
                              if (item.visao === "gestao" || item.visao === "relatorios") {
                                mudarNivel(
                                  { nivel: item.visao, foco: "voltar", sentido: "entrar" },
                                  visao !== item.visao,
                                );
                              } else escolherDestino({ visao: item.visao }, fecharMenu);
                            }}
                          />
                        </ItemGaveta>
                      ))}
                      {grupo.rotulo === "Análise" && podeBi ? (
                        <ItemGaveta>
                          <OpcaoGaveta
                            rotulo={CATALOGO_BI.titulo}
                            simbolo={CATALOGO_BI.icone}
                            novaAba={{ href: "/bi", rotulo: "FrequenciBI, nova aba" }}
                          />
                        </ItemGaveta>
                      ) : null}
                    </GrupoGaveta>
                  ))
                )}
              </ListaGaveta>
            </Box>
          )}
        </NiveisGaveta>
        <Box
          sx={{
            flexShrink: 0,
            p: espaco.lg,
            borderTop: `1px solid ${cor.contornoVariante}`,
          }}
        >
          <MenuConta
            usuario={usuario}
            movel={movel}
            saindo={saindo}
            onAcao={(acao, gatilho) => abrirAcaoConta(acao, gatilho, fecharMenu)}
          />
        </Box>
      </Box>
    );
  }

  return (
    <ProvedorAtualizacao ativo={visao} atualizadoEmInicial={carregadoEm}>
      <>
        <Box
          ref={raizRef}
          data-raiz="aplicacao"
          sx={{
            display: "flex",
            width: "100%",
            height: "100dvh",
            overflow: "hidden",
            bgcolor: "background.default",
            boxSizing: "border-box",
            paddingTop: "env(safe-area-inset-top, 0px)",
            paddingBottom: "env(safe-area-inset-bottom, 0px)",
            paddingLeft: "env(safe-area-inset-left, 0px)",
            paddingRight: "env(safe-area-inset-right, 0px)",
          }}
        >
          <Box
            component="a"
            href="#conteudo"
            sx={{
              ...VISUALMENTE_OCULTO,
              "&:focus": {
                position: "fixed",
                top: 8,
                left: 8,
                zIndex: 1500,
                width: "auto",
                height: "auto",
                padding: 1.5,
                margin: 0,
                overflow: "visible",
                clip: "auto",
                whiteSpace: "normal",
                bgcolor: "background.paper",
                color: "text.primary",
                borderRadius: 1,
                boxShadow: 3,
              },
            }}
          >
            Pular para o conteúdo
          </Box>

          <Box
            component="aside"
            aria-label="Navegação do aplicativo"
            sx={{
              display: { xs: "none", lg: "flex" },
              flexDirection: "column",
              width: TOKENS_LAYOUT.gaveta,
              flexShrink: 0,
              height: "100%",
              boxSizing: "border-box",
              bgcolor: cor.fundoCartao,
              borderRight: `1px solid ${cor.contornoVariante}`,
            }}
          >
            {renderizarMenu(false)}
          </Box>

          <ProvedorCabecalho visaoAtiva={visao}>
            <Box
              sx={{
                display: "flex",
                flexDirection: "column",
                flex: 1,
                minWidth: 0,
                minHeight: 0,
              }}
            >
              <Box
                ref={medirCabecalhoParaAvisos}
                component="header"
                data-imprimir-ocultar
                sx={{
                  position: "relative",
                  zIndex: 20,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: espaco.sm,
                  flexShrink: 0,
                  height: { xs: TOKENS_LAYOUT.barra.celular, lg: TOKENS_LAYOUT.barra.desktop },
                  px: { xs: espaco.lg, lg: espaco.xl },
                  boxSizing: "border-box",
                  bgcolor: cor.fundoCartao,
                  borderBottom: `1px solid ${cor.contornoVariante}`,
                  ...(emConfigAtiva && {
                    // Ajusta o espaçamento sem reduzir os alvos de toque.
                    [MEDIA_CONFIG_COMPACTA]: { px: espaco.sm, gap: espaco.xs },
                    [MEDIA_CONFIG_MENOR]: { px: espaco.xs },
                  }),
                }}
              >
                <Box sx={{ display: { xs: "flex", lg: "none" }, minWidth: 0 }}>
                  {emConfigAtiva ? (
                    // Configurações no celular: voltar para Mais e título, como na referência.
                    <Box
                      sx={{
                        display: "flex",
                        alignItems: "center",
                        gap: espaco.sm,
                        minWidth: 0,
                        [MEDIA_CONFIG_COMPACTA]: { gap: espaco.xs },
                      }}
                    >
                      <BotaoIcone
                        rotulo="Voltar para Mais"
                        icone={<Simbolo nome="arrow_back" tamanho={22} />}
                        variante="neutro"
                        tamanho="pequeno"
                        onClick={(evento) => abrirFolhaMais(evento.currentTarget)}
                        sx={{
                          ...ESTILO_ICONE_CABECALHO,
                          ml: `-${espaco.sm}`,
                          [MEDIA_CONFIG_MENOR]: { ml: `-${espaco.xs}` },
                        }}
                      />
                      <Box
                        component="p"
                        sx={{
                          ...tipo.tituloGrande,
                          fontFamily: familia.display,
                          color: cor.naSuperficie,
                          ...truncar,
                          [MEDIA_CONFIG_MENOR]: { fontSize: tipo.tituloMedio.fontSize },
                        }}
                      >
                        {tituloAtual}
                      </Box>
                    </Box>
                  ) : (
                    <MarcaCompacta />
                  )}
                </Box>
                <Box
                  sx={{
                    display: { xs: "none", lg: "flex" },
                    alignItems: "center",
                    gap: espaco.md,
                    minWidth: 0,
                  }}
                >
                  <Box
                    component="p"
                    sx={{
                      ...tipo.tituloGrande,
                      fontFamily: familia.display,
                      color: cor.naSuperficie,
                      flexShrink: 0,
                    }}
                  >
                    {tituloAtual}
                  </Box>
                  <LugarSeloCabecalho
                    variante="amplo"
                    padrao={
                      emConfigAtiva ? (
                        <PilulaCabecalho>
                          {secaoAtiva
                            ? `${categoriaAtiva.rotulo} · ${secaoAtiva.rotulo}`
                            : categoriaAtiva.rotulo}
                        </PilulaCabecalho>
                      ) : (
                        <SeloAtualizado fuso={fuso} />
                      )
                    }
                  />
                </Box>
                <Box
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    gap: { xs: 0, lg: espaco.sm },
                    flexShrink: 0,
                  }}
                >
                  <Box sx={{ display: { xs: "contents", lg: "none" } }}>
                    <LugarSeloCabecalho variante="compacto" />
                  </Box>
                  <BotaoAtualizar variante="neutro" tamanho="pequeno" sx={ESTILO_ICONE_CABECALHO} />
                  <Box sx={{ display: { xs: "none", lg: "inline-flex" } }}>
                    <SeletorTema sx={ESTILO_ICONE_CABECALHO} />
                  </Box>
                  {podeReceberAvisos ? (
                    <BotaoIcone
                      rotulo="Configurar notificações"
                      icone={<Simbolo nome="notifications" tamanho={18} peso={600} />}
                      variante="neutro"
                      tamanho="pequeno"
                      onClick={(evento) => {
                        origemDialogoRef.current = evento.currentTarget;
                        setNotificacoesAbertas(true);
                      }}
                      sx={
                        emConfigAtiva
                          ? {
                              ...ESTILO_ICONE_CABECALHO,
                              // Em telas estreitas, as notificações continuam no menu da conta.
                              [MEDIA_CONFIG_ESTREITA]: { display: "none" },
                            }
                          : ESTILO_ICONE_CABECALHO
                      }
                    />
                  ) : null}
                  {ehAdmin && emConfigAtiva ? (
                    <Box
                      component="span"
                      ref={setAlvoSalvarConfiguracoes}
                      sx={{ display: "contents" }}
                    />
                  ) : null}
                </Box>
              </Box>

              {emConfigAtiva ? (
                <NavegacaoConfiguracoesMovel
                  atual={destinoConfiguracoes}
                  onEscolher={(configuracao) =>
                    escolherDestino({ visao: "gestao", configuracao }, undefined, true)
                  }
                />
              ) : null}

              <Box
                ref={conteudoRef}
                component="main"
                id="conteudo"
                tabIndex={-1}
                data-visao={visao}
                sx={{
                  display: "flex",
                  flexDirection: "column",
                  flex: 1,
                  boxSizing: "border-box",
                  minWidth: 0,
                  minHeight: 0,
                  overflow: "hidden",
                  outline: "none",
                }}
              >
                {saindo ? (
                  <Box sx={{ px: 2 }}>
                    <IndicadorDeCarregamento texto="Saindo..." />
                  </Box>
                ) : null}
                {offline ? (
                  <Alert
                    severity="warning"
                    role="status"
                    icon={<Simbolo nome="wifi_off" tamanho={18} />}
                    sx={{ borderRadius: 0, flexShrink: 0, py: 0.5 }}
                  >
                    Sem conexão. As marcações continuam na tela e precisam de internet para salvar.
                  </Alert>
                ) : null}
                <QuadroDasVisoes
                  pagerRef={pagerRef}
                  iniciarTrocaRef={iniciarTrocaRef}
                  destino={chaveDoDestino}
                  onPronto={aoFinalizarTroca}
                >
                  {itens.map((item, indice) => {
                    const ativo = item.visao === visao;
                    const distante = Math.abs(indice - indiceAtivo) > 1;
                    if (!visitadas.has(item.visao)) return null;
                    return (
                      <Box
                        key={item.visao}
                        component="section"
                        role="group"
                        aria-label={item.rotulo}
                        aria-hidden={!ativo}
                        inert={!ativo}
                        data-distante={distante ? "true" : undefined}
                        hidden={!ativo}
                        sx={{
                          height: "100%",
                          width: "100%",
                          overflowY: "auto",
                          overscrollBehavior: "contain",
                          "@media (min-width:1024px)": { scrollbarGutter: "stable both-edges" },
                          ...estiloZoomDaTela(zoom),
                          ...(distante
                            ? {
                                contentVisibility: "auto",
                                contain: "layout paint style",
                                containIntrinsicSize: "auto 800px",
                              }
                            : {}),
                        }}
                      >
                        <LimiteLeituraDaVisao ativo={ativo}>
                          <ProvedorVisibilidadeGraficos visivel={ativo}>
                            <LayoutConteudo largura={larguraDaVisao(item.visao, emConfiguracoes)}>
                              {renderizarVisao(item.visao, ativo)}
                            </LayoutConteudo>
                          </ProvedorVisibilidadeGraficos>
                        </LimiteLeituraDaVisao>
                        <Box
                          aria-hidden="true"
                          sx={{
                            // A raiz já desconta a área segura; aqui fica só a navegação.
                            display: { xs: "block", lg: "none" },
                            height: `calc(${TOKENS_LAYOUT.barra.inferior}px / var(--zoom-tela, 1))`,
                          }}
                        />
                      </Box>
                    );
                  })}
                </QuadroDasVisoes>
              </Box>
            </Box>
          </ProvedorCabecalho>
        </Box>

        <BarraInferiorMobile
          itens={itensBarra}
          visaoAtual={visao}
          aoEscolher={(alvo) => {
            escolherDestino({ visao: alvo }, undefined, true);
            if (alvo === visao) focarTituloAtivo(conteudoRef.current);
          }}
          maisAberto={folhaMaisAberta}
          maisPendente={pendencias.length > 0 || configuracaoPendente}
          aoAbrirMais={() => abrirFolhaMais(gatilhoMaisRef.current)}
          gatilhoMaisRef={gatilhoMaisRef}
        />
        <FolhaMais
          aberto={folhaMaisAberta}
          onFechar={() => setFolhaMaisAberta(false)}
          onEscolher={escolherDaFolha}
          usuario={usuario}
          online={!offline}
          contexto={contextoFolha}
          saindo={saindo}
          onAcaoConta={(acao, gatilho) =>
            abrirAcaoConta(acao, gatilho, () => setFolhaMaisAberta(false))
          }
          onFechado={aoFecharFolha}
        />

        <DialogoPendencia
          aberto={saidaComPendencia}
          titulo="Há alterações não salvas"
          descricao="As alterações não salvas serão perdidas."
          rotuloConfirmar="Sair mesmo assim"
          destrutivo
          desabilitado={saindo}
          onCancelar={() => setSaidaComPendencia(false)}
          onConfirmar={confirmarSaida}
          onFechado={devolverFocoDoDialogo}
        />

        <DialogoPendencia
          aberto={navegacaoPendente !== null}
          titulo={
            visao === "gestao"
              ? configuracaoPendente
                ? "Há configurações não salvas"
                : "Há alterações não salvas nos Horários"
              : visao === "gerador-horarios"
                ? "Há alterações não salvas no Gerador de horários"
                : "Há alterações não salvas na Chamada Parcial"
          }
          descricao="As alterações continuam pendentes. Ao voltar, será possível salvá-las."
          rotuloConfirmar="Mudar de tela"
          onCancelar={() => setNavegacaoPendente(null)}
          onConfirmar={() => {
            const proxima = navegacaoPendente;
            setNavegacaoPendente(null);
            if (!proxima) return;
            destinoConfirmadoRef.current = proxima;
            iniciarTroca(proxima);
          }}
          onFechado={() => {
            const destino = destinoConfirmadoRef.current;
            destinoConfirmadoRef.current = null;
            if (destino) focarDepoisDoFechamento(destino);
            else devolverFocoDoDialogo();
          }}
        />

        <DialogoSenha
          aberto={senhaAberta}
          onAbrir={setSenhaAberta}
          onDevolverFoco={devolverFocoDoDialogo}
        />
        <DialogoNotificacoes
          aberto={notificacoesAbertas}
          onAbrir={setNotificacoesAbertas}
          onDevolverFoco={devolverFocoDoDialogo}
        />
        <DialogoSobre
          aberto={sobreAberto}
          onAbrir={setSobreAberto}
          onDevolverFoco={devolverFocoDoDialogo}
        />
        <RegistroPwa />
      </>
    </ProvedorAtualizacao>
  );
}
