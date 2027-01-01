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
  useSyncExternalStore,
} from "react";
import dynamic from "next/dynamic";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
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
import { alvoDoRascunho, localizarRascunho } from "@/lib/rascunho-chamada";
import { MenuConta, type AcaoConta } from "@/components/conta/menu-conta";
import { ProvedorAtualizacao } from "@/components/atualizacao/contexto-atualizacao";
import { BotaoAtualizar } from "@/components/ui/mui/botao-atualizar";
import { BotaoIcone } from "@/components/ui/mui/botao";
import {
  COLUNA_DA_TELA,
  LayoutConteudo,
  type LarguraConteudo,
} from "@/components/layout/layout-conteudo";
import { BarraTopo } from "@/components/layout/barra-topo";
import { MenuLateral } from "@/components/layout/menu-lateral";
import { BarraInferiorMobile, type ItemBarraInferior } from "@/components/layout/barra-inferior";
import { BotaoDoMenu, MenuDoCelular } from "@/components/layout/menu-do-celular";
import { estiloZoomDaTela, useZoomDaTela } from "@/components/layout/preferencia-zoom";
import {
  CATALOGO_CADASTROS,
  CATALOGO_RELATORIOS,
  CATALOGO_VISOES,
  DESTINOS_DA_CONSULTA,
  type DestinoNavegacao,
  type DestinoRelatorios,
} from "@/components/layout/catalogo-destinos";
import { FolhaMais } from "@/components/layout/folha-mais";
import {
  construirContextoFolhaMais,
  type DestinoFolhaMais,
} from "@/components/layout/contexto-folha-mais";
import VistaFrequencia from "@/components/chamada/vista-frequencia";
import VistaChamadaParcial from "@/components/chamada-parcial/vista-frequencia-parcial";
import VistaHorarios from "@/components/horarios/vista-horarios";
import VistaPainel from "@/components/painel/vista-painel";
import VistaMovimentacoes from "@/components/movimentacoes/vista-movimentacoes";
import VistaRelatorios from "@/components/relatorios/vista-relatorios";
import VistaAlunos from "@/components/alunos/vista-alunos";
import VistaProvas from "@/components/provas/vista-provas";
import VistaGestao from "@/components/gestao/vista-gestao";
import {
  type CadastroGestao,
  type DestinoConfiguracoes,
} from "@/components/gestao/destinos-gestao";
import { NavegacaoConfiguracoesMovel } from "@/components/gestao/navegacao-configuracoes";
import { DialogoConfirmacao } from "@/components/ui/mui/dialogo-confirmacao";
import DialogoSenha from "@/components/conta/dialogo-senha";
import DialogoNotificacoes from "@/components/conta/dialogo-notificacoes";
import DialogoSobre from "@/components/dialogo-sobre";
import RegistroPwa from "@/components/pwa/registro-pwa";
import { ESPACO_DA_BARRA_INFERIOR, TOKENS_LAYOUT } from "@/theme/layout";
import { COM_MENU_LATERAL } from "@/theme/preferencia-navegacao";
import { IndicadorDeCarregamento } from "@/components/ui/mui/texto-de-carregamento";
import { LimiteLeituraDaVisao, QuadroDasVisoes } from "@/components/layout/quadro-das-visoes";
import { Simbolo } from "./ui/mui/simbolo";
import { somenteLeitor } from "@/theme/sistema";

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

const VISOES: Visao[] = [
  "painel",
  "chamada",
  "chamada-parcial",
  "horarios",
  "gerador-horarios",
  "saidas",
  "relatorios",
  "provas",
  "alunos",
  "gestao",
];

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

const painelDaVisao = (raiz: HTMLElement | null, visao: Visao) =>
  raiz?.querySelector<HTMLElement>(
    `section[role="group"][aria-label="${CATALOGO_VISOES[visao].titulo}"]`,
  );

const semInscricao = () => () => undefined;

/** Leva o foco ao nome da tela; em Configurações, ao da seção aberta. */
function focarTituloAtivo(conteudo: HTMLElement | null) {
  const painel = conteudo?.querySelector<HTMLElement>("section:not([hidden])[role=group]");
  const alvo =
    painel?.querySelector<HTMLElement>("[data-titulo-configuracoes]:not([hidden] *)") ??
    painel?.querySelector<HTMLElement>("h1") ??
    conteudo;
  alvo?.focus({ preventScroll: true });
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
  // Cada mês guarda a própria leitura: nenhuma tela mostra as chamadas de um mês no lugar de outro.
  const [frequenciasPorMes, setFrequenciasPorMes] = useState<
    Record<string, Frequencia[] | undefined>
  >({
    [mesCorrente]: frequenciasIniciais,
  });
  const [carregandoFrequencias, setCarregandoFrequencias] = useState(false);
  const [erroFrequencias, setErroFrequencias] = useState("");
  const pedidoFrequencias = useRef(0);
  const ultimoPedidoDoMes = useRef<Record<string, number>>({});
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
  const frequencias = frequenciasPorMes[mes] ?? null;
  const [alvo, setAlvo] = useState<DestinoNavegacao["alvoChamada"]>();
  const [alvoParcial, setAlvoParcial] = useState<DestinoNavegacao["alvoParcial"]>();
  const [pendencias, setPendencias] = useState<Visao[]>([]);
  const [configuracaoPendente, setConfiguracaoPendente] = useState(false);
  // Depois de recarregar, a cópia guardada na aba diz que há rascunho antes de a Chamada montar, e
  // em que dia e turma ela abre. Dispensa inscrição: salvar e descartar também mudam `pendencias`,
  // e cada desenho relê o valor.
  const chaveGuardada = useSyncExternalStore(
    semInscricao,
    () => localizarRascunho(usuario.id, referenciaSessao),
    () => null,
  );
  const alvoGuardado = useMemo(() => {
    const guardado = chaveGuardada && alvoDoRascunho(chaveGuardada);
    // Sem a turma no cadastro, não há tela que recupere a cópia.
    return guardado && turmas.some((turma) => turma.id === guardado.turmaId) ? guardado : null;
  }, [chaveGuardada, turmas]);
  const rascunhoChamada = pendencias.includes("chamada") || alvoGuardado !== null;
  const comPendencia = pendencias.length > 0 || configuracaoPendente || rascunhoChamada;
  const [saidaComPendencia, setSaidaComPendencia] = useState(false);
  const [navegacaoPendente, setNavegacaoPendente] = useState<DestinoNavegacao | null>(null);
  // Navegação aberta por cima da tela do celular: a folha Mais ou o menu lateral.
  const [menuAberto, setMenuAberto] = useState<"mais" | "lateral" | null>(null);
  const [senhaAberta, setSenhaAberta] = useState(false);
  const [notificacoesAbertas, setNotificacoesAbertas] = useState(false);
  const [sobreAberto, setSobreAberto] = useState(false);
  const gatilhoMaisRef = useRef<HTMLButtonElement | null>(null);
  const origemMenuRef = useRef<HTMLButtonElement | null>(null);
  const origemDialogoRef = useRef<HTMLElement | null>(null);
  const destinoConfirmadoRef = useRef<DestinoNavegacao | null>(null);
  const destinoAguardadoRef = useRef<DestinoNavegacao | null>(null);
  const destinoEmTrocaRef = useRef<DestinoNavegacao | null>(null);
  const conteudoRef = useRef<HTMLElement | null>(null);
  const raizRef = useRef<HTMLDivElement | null>(null);
  const [offline, setOffline] = useState(false);
  const pagerRef = useRef<HTMLDivElement | null>(null);
  // Posição de rolagem de cada painel, que o navegador zera ao esconder a tela.
  const posicoes = useRef(new Map<Visao, number>());

  useLayoutEffect(() => {
    if (relatorioAnterior.current === destinoRelatorios) return;
    relatorioAnterior.current = destinoRelatorios;
    posicoes.current.delete("relatorios");
    painelDaVisao(pagerRef.current, "relatorios")?.scrollTo({ top: 0 });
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
  const visoes = useMemo(() => {
    const oferecidas: Partial<Record<Visao, boolean>> = {
      chamada: !somenteConsulta,
      "chamada-parcial": podeOperar,
      horarios: !somenteConsulta,
      "gerador-horarios": podePlanejar,
      saidas: !somenteConsulta && configuracoes.saidaAntecipada,
      provas: (podeOperar || somenteConsulta) && configuracoes.provasNaNavegacao,
      // A administração cadastra e consulta alunos dentro da Gestão.
      alunos: !somenteConsulta && !ehAdmin,
      gestao: ehAdmin,
    };
    return VISOES.filter((opcao) => oferecidas[opcao] ?? true);
  }, [
    configuracoes.provasNaNavegacao,
    configuracoes.saidaAntecipada,
    ehAdmin,
    podeOperar,
    podePlanejar,
    somenteConsulta,
  ]);
  const emConfigAtiva = visao === "gestao" && emConfiguracoes;
  function tituloDaVisao(alvoVisao: Visao): string {
    if (alvoVisao === "relatorios") return CATALOGO_RELATORIOS[destinoRelatorios].titulo;
    if (alvoVisao !== "gestao") return CATALOGO_VISOES[alvoVisao].titulo;
    return emConfiguracoes ? "Configurações" : CATALOGO_CADASTROS[cadastro].titulo;
  }

  const itensBarra = useMemo<ItemBarraInferior[]>(() => {
    return botoesAtivosDaBarra(usuario.papel, configuracoes.barraInferior, visoes).flatMap(
      (alvo) => {
        if (!visoes.includes(alvo)) return [];
        const meta = METADADOS_DESTINO_BARRA[alvo];
        return [
          {
            visao: alvo,
            rotulo: CATALOGO_VISOES[alvo].titulo,
            rotuloCurto: meta.rotuloCurto,
            icone: meta.icone,
          },
        ];
      },
    );
  }, [configuracoes.barraInferior, visoes, usuario.papel]);

  const frequenciasDaFolha = frequenciasPorMes[mesCorrente] ?? null;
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
        rascunhoChamada,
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
      rascunhoChamada,
      itensBarra,
    ],
  );

  function abrirMenu(qual: "mais" | "lateral", gatilho: HTMLButtonElement | null) {
    origemMenuRef.current = gatilho;
    if (!destinoEmTrocaRef.current) destinoAguardadoRef.current = null;
    raizRef.current?.setAttribute("data-gaveta-aberta", "");
    setMenuAberto(qual);
  }

  function escolherDaFolha(destino: DestinoFolhaMais) {
    if ("externa" in destino) return;
    // Cada acionamento reaplica o alvo, inclusive após mudar o dia dentro da Chamada.
    const pedido =
      "alvoChamada" in destino ? { ...destino, alvoChamada: { ...destino.alvoChamada } } : destino;
    escolherDestino(pedido, { focar: true, doMenu: true });
  }

  function aoFecharMenu(porPonteiro: boolean) {
    raizRef.current?.removeAttribute("data-gaveta-aberta");
    const gatilho = origemMenuRef.current;
    origemMenuRef.current = null;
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
    if (!menuAberto) return;
    const desktop = window.matchMedia(`(min-width: ${TOKENS_LAYOUT.breakpoints.lg}px)`);
    function aoMudarLargura() {
      if (desktop.matches) setMenuAberto(null);
    }
    desktop.addEventListener("change", aoMudarLargura);
    return () => desktop.removeEventListener("change", aoMudarLargura);
  }, [menuAberto]);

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

  /** Só a última leitura de cada mês vale. A que falha retira os números antigos dele. */
  const lerMes = useCallback(async (alvo: string) => {
    const pedido = (ultimoPedidoDoMes.current[alvo] ?? 0) + 1;
    ultimoPedidoDoMes.current[alvo] = pedido;
    const guardar = (lidas: Frequencia[] | undefined) => {
      if (pedido !== ultimoPedidoDoMes.current[alvo]) return;
      setFrequenciasPorMes((anteriores) => ({ ...anteriores, [alvo]: lidas }));
    };
    try {
      const dados = await pedir<{ frequencias: Frequencia[] }>(`/api/frequencias?mes=${alvo}`);
      guardar(dados.frequencias);
    } catch (excecao) {
      guardar(undefined);
      throw excecao;
    }
  }, []);

  const recarregarFrequencias = useCallback(
    async (novoMes: string) => {
      const pedido = ++pedidoFrequencias.current;
      setMes(novoMes);
      setCarregandoFrequencias(true);
      setErroFrequencias("");
      try {
        await lerMes(novoMes);
        if (pedido !== pedidoFrequencias.current) return;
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
        });
      } finally {
        if (pedido === pedidoFrequencias.current) setCarregandoFrequencias(false);
      }
    },
    [diaCorrente, avisarErro, lerMes],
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

  // Relê o mês dos Relatórios e, se for outro, também o corrente, que a folha Mais resume.
  const recarregarPeloPainel = useCallback(async () => {
    await Promise.allSettled([recarregarMes(mes), mes !== mesCorrente && lerMes(mesCorrente)]);
  }, [mes, mesCorrente, recarregarMes, lerMes]);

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
    const painel = painelDaVisao(pagerRef.current, visao);
    if (painel) posicoes.current.set(visao, painel.scrollTop);
  }, [visao]);

  const ativarVisao = useCallback(
    (proxima: Visao) => {
      if (!visoes.includes(proxima)) return;
      if (proxima !== visao) guardarRolagemAtual();
      setVisao(proxima);
    },
    [guardarRolagemAtual, visoes, visao],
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
    (destino: DestinoNavegacao, { focar = false, doMenu = false } = {}) => {
      if (!visoes.includes(destino.visao)) return;
      if (
        destino.relatorio !== undefined &&
        destinosDoPapel &&
        !destinosDoPapel.includes(destino.relatorio)
      )
        return;
      const { alvoChamada } = destino;
      const foraDoRascunho =
        alvoChamada &&
        (alvoChamada.dia !== alvoGuardado?.dia || alvoChamada.turmaId !== alvoGuardado.turmaId);
      if (rascunhoChamada && foraDoRascunho) {
        avisarInfo("Salve ou descarte o rascunho da Chamada antes de mudar de dia ou turma.");
        return;
      }
      if (doMenu) setMenuAberto(null);
      if (destino.visao !== visao && visaoComRascunho(visao)) {
        origemDialogoRef.current = doMenu
          ? origemMenuRef.current
          : document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        setNavegacaoPendente(destino);
        return;
      }
      iniciarTroca(destino, focar);
    },
    [
      avisarInfo,
      destinosDoPapel,
      iniciarTroca,
      visoes,
      alvoGuardado,
      rascunhoChamada,
      visao,
      visaoComRascunho,
    ],
  );

  function abrirPeloAtalho(proxima: Visao) {
    escolherDestino({ visao: proxima }, { focar: true });
  }

  const chaveDoDestino =
    visao === "relatorios"
      ? `relatorios:${destinoRelatorios}`
      : visao === "gestao"
        ? emConfiguracoes
          ? `configuracoes:${destinoConfiguracoes}`
          : `gestao:${cadastro}`
        : visao;

  useLayoutEffect(() => {
    const anterior = gestaoAnterior.current;
    gestaoAnterior.current = { cadastro, emConfiguracoes, destinoConfiguracoes };
    if (
      anterior.cadastro === cadastro &&
      anterior.emConfiguracoes === emConfiguracoes &&
      anterior.destinoConfiguracoes === destinoConfiguracoes
    )
      return;
    painelDaVisao(pagerRef.current, "gestao")?.scrollTo({ top: 0 });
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
    const salvo = posicoes.current.get(visao);
    if (salvo === undefined) return;
    const quadro = window.requestAnimationFrame(() => {
      const painel = painelDaVisao(pagerRef.current, visao);
      if (painel && painel.scrollTop !== salvo) painel.scrollTop = salvo;
    });
    return () => window.cancelAnimationFrame(quadro);
  }, [visao]);

  // A área aberta pode ser desligada em Configurações; o aplicativo volta ao Painel.
  useEffect(() => {
    if (visoes.includes(visao)) return;
    const quadro = window.requestAnimationFrame(() => escolherDestino({ visao: "painel" }));
    return () => window.cancelAnimationFrame(quadro);
  }, [visoes, visao, escolherDestino]);

  function abrirFrequencia(dia: string, turmaId: string) {
    escolherDestino({ visao: "chamada", alvoChamada: { dia, turmaId } }, { focar: true });
  }

  function abrirPendencias(dia: string) {
    escolherDestino({ visao: "chamada-parcial", alvoParcial: { dia } }, { focar: true });
  }

  function abrirAlunos() {
    escolherDestino(ehAdmin ? { visao: "gestao", cadastro: "alunos" } : { visao: "alunos" }, {
      focar: true,
    });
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
    document.title = `${CATALOGO_VISOES[visao].titulo} · FrequenciApp`;
  }, [visao]);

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
        localizarRascunho(usuario.id, referenciaSessao)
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
            configuracoes={configuracoes}
            podeOperar={podeOperar}
            onRecarregar={recarregarPeloPainel}
            onRecarregarConfiguracoes={recarregarConfiguracoes}
            onAbrirChamada={podeOperar ? abrirFrequencia : undefined}
            onAbrirPendencias={podeOperar ? abrirPendencias : undefined}
            onAbrirAlunos={podeOperar ? abrirAlunos : undefined}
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
            alvo={alvo ?? alvoGuardado}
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
              modo={somenteConsulta ? "consultar" : "operar"}
            />
          )}
        {alvoVisao === "alunos" && !ehAdmin && (
          <VistaAlunos
            alunos={alunos}
            turmas={turmas}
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
            usuarioId={usuario.id}
            series={series}
            turmas={turmasDeHoje}
            alunos={alunos}
            configuracoes={configuracoes}
            diaCorrente={diaCorrente}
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

  /** Sem gatilho, a ação veio da folha "Mais" ou do menu do celular, que fecha antes dela. */
  function abrirAcaoConta(acao: AcaoConta, gatilho?: HTMLElement | null) {
    if (gatilho === undefined) {
      origemDialogoRef.current = origemMenuRef.current;
      setMenuAberto(null);
    } else origemDialogoRef.current = gatilho;
    if (acao === "notificacoes") setNotificacoesAbertas(true);
    else if (acao === "senha") setSenhaAberta(true);
    else if (acao === "sobre") setSobreAberto(true);
    else if (
      pendencias.length > 0 ||
      configuracaoPendente ||
      localizarRascunho(usuario.id, referenciaSessao)
    )
      setSaidaComPendencia(true);
    else void executarSaida();
  }

  const destinosDoMenu = {
    visoes,
    relatorios: destinosDoPapel,
    comBi: podeOperar,
    atual: {
      visao,
      relatorio: visao === "relatorios" ? destinoRelatorios : undefined,
      cadastro: visao === "gestao" && !emConfiguracoes ? cadastro : undefined,
      configuracao: emConfigAtiva ? destinoConfiguracoes : undefined,
    },
    pendentes: visoes.filter(
      (opcao) =>
        pendencias.includes(opcao) ||
        visaoComRascunho(opcao) ||
        (opcao === "chamada" && rascunhoChamada),
    ),
  };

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
            paddingBottom: "var(--area-segura-inferior)",
            paddingLeft: "env(safe-area-inset-left, 0px)",
            paddingRight: "env(safe-area-inset-right, 0px)",
          }}
        >
          <Box
            component="a"
            href="#conteudo"
            sx={{
              ...somenteLeitor,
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
                clipPath: "none",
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

          <MenuLateral
            {...destinosDoMenu}
            onEscolher={(destino) => escolherDestino(destino)}
            conta={
              <MenuConta usuario={usuario} movel={false} saindo={saindo} onAcao={abrirAcaoConta} />
            }
          />

          <Box
            sx={{
              display: "flex",
              flexDirection: "column",
              flex: 1,
              minWidth: 0,
              minHeight: 0,
            }}
          >
            <BarraTopo
              titulo={tituloDaVisao(visao)}
              largura={larguraDaVisao(visao, emConfiguracoes)}
              zoom={zoom}
              voltar={
                <>
                  <BotaoDoMenu
                    aberto={menuAberto === "lateral"}
                    pendente={comPendencia}
                    onAbrir={(botao) => abrirMenu("lateral", botao)}
                  />
                  {emConfigAtiva ? (
                    <BotaoIcone
                      rotulo="Voltar para Mais"
                      icone={<Simbolo nome="arrow_back" />}
                      onClick={(evento) => abrirMenu("mais", evento.currentTarget)}
                      sx={{ display: { lg: "none" }, [COM_MENU_LATERAL]: { display: "none" } }}
                    />
                  ) : null}
                </>
              }
            >
              <BotaoAtualizar fuso={fuso} />
              {podeReceberAvisos ? (
                <BotaoIcone
                  rotulo="Configurar notificações"
                  icone={<Simbolo nome="notifications" />}
                  onClick={(evento) => {
                    origemDialogoRef.current = evento.currentTarget;
                    setNotificacoesAbertas(true);
                  }}
                />
              ) : null}
            </BarraTopo>

            {emConfigAtiva ? (
              <NavegacaoConfiguracoesMovel
                atual={destinoConfiguracoes}
                onEscolher={(configuracao) =>
                  escolherDestino({ visao: "gestao", configuracao }, { focar: true })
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
                {visoes
                  .filter((opcao) => visitadas.has(opcao))
                  .map((opcao) => {
                    const ativo = opcao === visao;
                    return (
                      <Box
                        key={opcao}
                        component="section"
                        role="group"
                        aria-label={CATALOGO_VISOES[opcao].titulo}
                        aria-hidden={!ativo}
                        inert={!ativo}
                        hidden={!ativo}
                        sx={{
                          ...COLUNA_DA_TELA,
                          height: "100%",
                          overflowY: "auto",
                          "&[hidden]": { display: "none" },
                          overscrollBehavior: "contain",
                          // O foco nunca para atrás das faixas presas nem do aviso flutuante.
                          scrollPaddingTop:
                            "calc(var(--altura-topo-preso, 0px) / var(--zoom-tela, 1))",
                          scrollPaddingBottom: `calc((${ESPACO_DA_BARRA_INFERIOR} + var(--altura-barra-salvar, 0px) + var(--altura-avisos, 0px) + 8px) / var(--zoom-tela, 1))`,
                          "@media (min-width:1024px)": {
                            scrollbarGutter: "stable",
                          },
                          ...estiloZoomDaTela(zoom),
                        }}
                      >
                        <Box component="h1" tabIndex={-1} sx={somenteLeitor}>
                          {tituloDaVisao(opcao)}
                        </Box>
                        <LimiteLeituraDaVisao ativo={ativo}>
                          <ProvedorVisibilidadeGraficos visivel={ativo}>
                            {opcao === "chamada" || opcao === "gestao" ? (
                              // A barra de salvar vai de borda a borda; a tela cuida das margens.
                              renderizarVisao(opcao, ativo)
                            ) : (
                              <LayoutConteudo
                                largura={larguraDaVisao(opcao, emConfiguracoes)}
                                sobBarra
                              >
                                {renderizarVisao(opcao, ativo)}
                              </LayoutConteudo>
                            )}
                          </ProvedorVisibilidadeGraficos>
                        </LimiteLeituraDaVisao>
                        <Box
                          aria-hidden="true"
                          sx={{
                            // A área segura já fica na raiz ou nesta altura, conforme a navegação.
                            display: { xs: "block", lg: "none" },
                            flexShrink: 0,
                            height: `calc(${ESPACO_DA_BARRA_INFERIOR} / var(--zoom-tela, 1))`,
                          }}
                        />
                      </Box>
                    );
                  })}
              </QuadroDasVisoes>
            </Box>
          </Box>
        </Box>

        <BarraInferiorMobile
          itens={itensBarra}
          visaoAtual={visao}
          aoEscolher={(alvo) => {
            escolherDestino({ visao: alvo }, { focar: true });
            if (alvo === visao) focarTituloAtivo(conteudoRef.current);
          }}
          maisAberto={menuAberto === "mais"}
          maisPendente={comPendencia}
          aoAbrirMais={() => abrirMenu("mais", gatilhoMaisRef.current)}
          gatilhoMaisRef={gatilhoMaisRef}
        />
        <FolhaMais
          aberto={menuAberto === "mais"}
          onFechar={() => setMenuAberto(null)}
          onEscolher={escolherDaFolha}
          usuario={usuario}
          online={!offline}
          contexto={contextoFolha}
          saindo={saindo}
          onAcaoConta={(acao) => abrirAcaoConta(acao)}
          onFechado={aoFecharMenu}
        />
        <MenuDoCelular
          {...destinosDoMenu}
          aberto={menuAberto === "lateral"}
          onFechar={() => setMenuAberto(null)}
          onFechado={aoFecharMenu}
          onEscolher={(destino) => escolherDestino(destino, { focar: true, doMenu: true })}
          conta={
            <MenuConta
              usuario={usuario}
              movel
              saindo={saindo}
              onAcao={(acao) => abrirAcaoConta(acao)}
            />
          }
        />

        <DialogoConfirmacao
          rotuloCancelar="Continuar aqui"
          devolverFoco={false}
          aberto={saidaComPendencia}
          titulo="Há alterações não salvas"
          descricao="As alterações não salvas serão perdidas."
          rotuloConfirmar="Sair mesmo assim"
          destrutivo
          ocupado={saindo}
          onCancelar={() => setSaidaComPendencia(false)}
          onConfirmar={confirmarSaida}
          onFechado={devolverFocoDoDialogo}
        />

        <DialogoConfirmacao
          rotuloCancelar="Continuar aqui"
          devolverFoco={false}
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
