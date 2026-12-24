"use client";

// Painel do dia: infrequência por série e por turma, cobertura das chamadas
// e destaque para a infrequência do dia.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Grid from "@mui/material/Grid";
import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { useLeituraDaVisao } from "@/components/layout/quadro-das-visoes";
import { bloqueioDoPeriodo, feriadoNaData, type Feriado } from "@/domain/calendario-letivo";
import type {
  Aluno,
  Configuracoes,
  Frequencia,
  SaidaAntecipada,
  Serie,
  Turma,
} from "@/domain/frequencia";
import { alunoDesistenteNoDia, exibirOrigemNaChamada, rotuloDiaSemana } from "@/domain/frequencia";
import {
  coberturaDoDia,
  desistenciasNoDia,
  distribuicaoDoDia,
  distribuicaoPorOrigem,
  limiaresDoPainel,
  marcasDoDia,
  nivelInfrequencia,
  resumoDoDia,
} from "@/domain/relatorios";
import { ErroApi, pedir } from "@/lib/api-cliente";
import { estadoDeErro } from "@/lib/estado-http";
import { Alerta } from "@/components/ui/mui/alerta";
import { AtualizadoDaVisao } from "@/components/ui/mui/atualizado-em";
import { BarraProgresso } from "@/components/ui/mui/barra-progresso";
import { Botao, BotaoIcone } from "@/components/ui/mui/botao";
import { Cartao, CartaoCabecalho, CartaoConteudo, CartaoTitulo } from "@/components/ui/mui/cartao";
import type { VarianteEstado } from "@/components/ui/mui/tela-estado";
import { Selo } from "@/components/ui/mui/selo";
import {
  exigeConferenciaSeduc,
  type RegistroPersonalizado,
} from "@/domain/frequencia-personalizada";
import { FAMILIA_DISPLAY } from "@/theme/tipografia";
import { VistaResumoSemana } from "@/components/chamada/resumo-semana";
import { SeletorPeriodo } from "@/components/ui/seletor-periodo";
import { useNavegacaoDoDia } from "@/lib/navegacao-do-dia";
import { GraficoRosca } from "@/components/graficos/graficos-sob-demanda";
import { categoriasDaSerie } from "@/components/painel/categorias-do-painel";
import VistaPeriodo from "@/components/painel/vista-periodo";
import FaixaGraficos from "@/components/painel/faixa-graficos";
import { IndicadorCobertura } from "@/components/painel/indicador-cobertura";
import { IndicadorFeriado } from "@/components/painel/indicador-feriado";
import {
  useContextoAtualizacao,
  useAtualizacaoTela,
} from "@/components/atualizacao/contexto-atualizacao";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, raio, sombraSoNoClaro, tipo } from "@/theme/sistema";
import { Simbolo, iconeSimbolo } from "../ui/mui/simbolo";

interface Props {
  ativo: boolean;
  diaCorrente: string;
  fuso: string;
  mes: string;
  series: Serie[];
  turmas: Turma[];
  alunos: Aluno[];
  frequencias: Frequencia[];
  saidas: SaidaAntecipada[];
  configuracoes: Configuracoes;
  podeOperar: boolean;
  onRecarregar: (mes: string) => Promise<void>;
  onRecarregarConfiguracoes: () => Promise<void>;
  onAbrirPendencias?: (dia: string) => void;
}

const percentual = new Intl.NumberFormat("pt-BR", {
  style: "percent",
  maximumFractionDigits: 1,
});

const NIVEIS = {
  baixa: {
    rotulo: "Dentro do esperado",
    // No celular, o selo usa o texto curto da referência para não ser cortado.
    rotuloCurto: "Esperado",
    tom: "sucesso",
    cor: "primary.main",
    Icone: iconeSimbolo("check_circle"),
  },
  atencao: {
    rotulo: "Atenção",
    rotuloCurto: "Atenção",
    tom: "alerta",
    cor: "alerta.texto",
    Icone: iconeSimbolo("warning"),
  },
  critica: {
    rotulo: "Acima do limite",
    rotuloCurto: "Acima do limite",
    tom: "falta",
    cor: "falta.texto",
    Icone: iconeSimbolo("error"),
  },
} as const;

const TEXTO_OCULTO = {
  position: "absolute",
  width: "1px",
  height: "1px",
  padding: 0,
  margin: "-1px",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
} as const;

/** Setas da data: 40 px no desktop, como na referência, e o alvo de toque no celular. */
const TAMANHO_NAVEGACAO = { xs: TOKENS_LAYOUT.alvoToque, lg: 40 } as const;

function severidadeDoErro(variante: VarianteEstado): "warning" | "error" {
  return variante === "offline" || variante === "indisponivel" ? "warning" : "error";
}

function EsqueletoRosca() {
  return (
    <Stack
      role="status"
      aria-live="polite"
      direction={{ xs: "column", sm: "row" }}
      spacing={2.5}
      sx={{ alignItems: "center", width: "100%" }}
    >
      <Typography sx={TEXTO_OCULTO}>Carregando indicadores...</Typography>
      <Skeleton variant="circular" width={176} height={176} sx={{ flexShrink: 0 }} />
      <Stack spacing={1} sx={{ width: "100%", minWidth: 0 }}>
        <Skeleton variant="rounded" height={44} />
        <Skeleton variant="rounded" height={44} />
        <Skeleton variant="rounded" height={44} />
      </Stack>
    </Stack>
  );
}

export default function VistaPainel({
  ativo,
  diaCorrente,
  fuso,
  mes,
  series,
  turmas,
  alunos,
  frequencias,
  saidas,
  configuracoes,
  podeOperar,
  onRecarregar,
  onRecarregarConfiguracoes,
  onAbrirPendencias,
}: Props) {
  // No domingo, o painel abre no resumo da semana encerrada.
  const nav = useNavegacaoDoDia({
    diaCorrente,
    max: diaCorrente,
    domingoComoResumo: true,
  });
  const [calendarioAberto, setCalendarioAberto] = useState(false);
  const dia = nav.dia;
  const [doDia, setDoDia] = useState<{
    dia: string;
    frequencias: Frequencia[];
    saidas: SaidaAntecipada[];
    feriado?: Feriado | null;
    nomeFeriadoNoCadastro: string;
  } | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [falha, setFalha] = useState<{
    dia: string;
    mensagem: string;
    variante: VarianteEstado;
  } | null>(null);
  const falhaDoDia = falha?.dia === dia ? falha : null;
  const [recarregar, setRecarregar] = useState(0);
  const marcarPainelAtualizado = useContextoAtualizacao()?.marcarAtualizado;

  const compartilhado = dia.startsWith(mes);
  const feriadoCadastrado = feriadoNaData(configuracoes.feriados, dia);
  const nomeFeriadoNoCadastro = feriadoCadastrado?.nome ?? "";
  const feriado =
    doDia?.dia === dia &&
    doDia.nomeFeriadoNoCadastro === nomeFeriadoNoCadastro &&
    doDia.feriado !== undefined
      ? doDia.feriado
      : feriadoCadastrado;

  useEffect(() => {
    if (!ativo || nav.resumo) return;
    const controlador = new AbortController();
    let viva = true;
    async function buscar() {
      setCarregando(true);
      try {
        const [respostaFrequencias, respostaSaidas] = await Promise.all([
          pedir<{ frequencias: Frequencia[]; feriado?: Feriado | null }>(
            `/api/frequencias?dia=${dia}`,
            { signal: controlador.signal },
          ),
          compartilhado
            ? Promise.resolve({ saidas: [] as SaidaAntecipada[] })
            : pedir<{ saidas: SaidaAntecipada[] }>(`/api/saidas?dia=${dia}`, {
                signal: controlador.signal,
              }),
        ]);
        if (!viva) return;
        setFalha(null);
        setDoDia({
          dia,
          frequencias: respostaFrequencias.frequencias,
          saidas: respostaSaidas.saidas,
          feriado: respostaFrequencias.feriado,
          nomeFeriadoNoCadastro,
        });
        marcarPainelAtualizado?.("painel");
      } catch (excecao) {
        if (viva) {
          setFalha({
            dia,
            mensagem:
              excecao instanceof ErroApi ? excecao.message : "Não foi possível carregar o dia.",
            variante: estadoDeErro(excecao),
          });
        }
      } finally {
        if (viva) setCarregando(false);
      }
    }
    void buscar();
    return () => {
      viva = false;
      controlador.abort();
    };
  }, [
    ativo,
    compartilhado,
    dia,
    recarregar,
    nomeFeriadoNoCadastro,
    nav.resumo,
    marcarPainelAtualizado,
  ]);

  const frequenciasDoDia = useMemo(
    () =>
      doDia?.dia === dia
        ? doDia.frequencias
        : compartilhado
          ? frequencias.filter((frequencia) => frequencia.dia === dia)
          : [],
    [compartilhado, dia, frequencias, doDia],
  );
  const saidasDoDia = useMemo(
    () =>
      compartilhado
        ? saidas.filter((saida) => saida.dia === dia)
        : doDia?.dia === dia
          ? doDia.saidas
          : [],
    [compartilhado, dia, saidas, doDia],
  );

  const ativos = useMemo(
    () => alunos.filter((aluno) => aluno.ativo && !alunoDesistenteNoDia(aluno, dia)),
    [alunos, dia],
  );
  const desistencias = useMemo(
    () => desistenciasNoDia(series, turmas, alunos, dia),
    [series, turmas, alunos, dia],
  );
  const horarios = useMemo(() => turmas.flatMap((turma) => turma.horarios), [turmas]);
  const marcas = useMemo(
    () => marcasDoDia(ativos, dia, frequenciasDoDia, horarios),
    [ativos, dia, frequenciasDoDia, horarios],
  );
  const resumo = useMemo(
    () => resumoDoDia(marcas, ativos.length, saidasDoDia),
    [marcas, ativos.length, saidasDoDia],
  );
  const distribuicao = useMemo(
    () => distribuicaoDoDia(series, turmas, ativos, marcas),
    [series, turmas, ativos, marcas],
  );
  // Fora do período letivo nada fica pendente: sem chamada salva o dia é tratado
  // como dia sem aula; com chamada salva, a cobertura considera só o histórico.
  const foraDoPeriodo = Boolean(bloqueioDoPeriodo(configuracoes.periodosLetivos, dia));
  const semAula =
    feriado?.nome ??
    (foraDoPeriodo && frequenciasDoDia.length === 0 ? "Fora do período letivo" : undefined);
  const cobertura = useMemo(() => {
    const salvas = new Set(frequenciasDoDia.map((frequencia) => frequencia.turmaId));
    return coberturaDoDia(
      foraDoPeriodo ? turmas.filter((turma) => salvas.has(turma.id)) : turmas,
      foraDoPeriodo ? ativos.filter((aluno) => salvas.has(aluno.turmaId)) : ativos,
      frequenciasDoDia,
      Boolean(semAula),
    );
  }, [turmas, ativos, frequenciasDoDia, foraDoPeriodo, semAula]);

  const rotuloDia = dia.split("-").reverse().join("/");
  const diaDaSemana = dia ? rotuloDiaSemana(dia) : "";
  const temDadosDoDia = compartilhado || doDia?.dia === dia;
  useLeituraDaVisao(ativo && !nav.resumo && !temDadosDoDia && !falhaDoDia);
  const carregandoPainel = carregando && !temDadosDoDia;
  const atualizando = carregando && temDadosDoDia;
  const carregandoAusentes = falhaDoDia ? carregando : doDia?.dia !== dia;

  // O painel se atualiza sozinho: a cada minuto e ao voltar para a aba do
  // navegador, sem botão. Sem rede não tenta, e sessão expirada segue o
  // tratamento das consultas.
  const emAtualizacao = useRef(false);
  const atualizarEmSilencio = useCallback(async () => {
    if (emAtualizacao.current) return;
    emAtualizacao.current = true;
    try {
      const tarefas: Promise<unknown>[] = [onRecarregarConfiguracoes()];
      if (!nav.resumo && compartilhado) tarefas.push(onRecarregar(mes));
      await Promise.allSettled(tarefas);
    } finally {
      setRecarregar((valor) => valor + 1);
      emAtualizacao.current = false;
    }
  }, [compartilhado, mes, nav.resumo, onRecarregar, onRecarregarConfiguracoes]);

  useAtualizacaoTela("painel", atualizarEmSilencio);

  useEffect(() => {
    if (!ativo || calendarioAberto || nav.resumo) return;
    const quandoVisivel = () => {
      if (document.visibilityState === "visible" && navigator.onLine) void atualizarEmSilencio();
    };
    const intervalo = window.setInterval(quandoVisivel, 60_000);
    document.addEventListener("visibilitychange", quandoVisivel);
    return () => {
      window.clearInterval(intervalo);
      document.removeEventListener("visibilitychange", quandoVisivel);
    };
  }, [ativo, calendarioAberto, nav.resumo, atualizarEmSilencio]);

  const [cartaoAtivo, setCartaoAtivo] = useState("escola");
  const serieAtiva = series.find((item) => item.id === cartaoAtivo) ?? null;
  const totalAusentesEscola = distribuicao.reduce(
    (total, item) => total + item.faltas + item.justificadas,
    0,
  );
  const totalAusentesSerie = serieAtiva
    ? (distribuicao
        .find((item) => item.serieId === serieAtiva.id)
        ?.turmas.reduce((total, turma) => total + turma.faltas + turma.justificadas, 0) ?? 0)
    : 0;
  const totalAusentes = serieAtiva ? totalAusentesSerie : totalAusentesEscola;
  const subtituloAusentes = carregandoAusentes
    ? "Consultando alunos ausentes..."
    : falhaDoDia
      ? "Não foi possível consultar os alunos ausentes."
      : totalAusentes === 0
        ? `Nenhum aluno ausente registrado em ${rotuloDia}`
        : totalAusentes === 1
          ? `1 aluno ausente em ${rotuloDia}`
          : `Distribuição dos ${totalAusentes} alunos ausentes em ${rotuloDia}`;
  const coberturaTurmas = serieAtiva
    ? cobertura.turmas.filter((item) => item.turma.serieId === serieAtiva.id)
    : cobertura.turmas;
  // Fora do período, um recorte sem chamada salva não é uma série sem alunos.
  const semAulaNoRecorte =
    semAula ??
    (foraDoPeriodo && coberturaTurmas.length === 0 ? "Fora do período letivo" : undefined);
  const nivel =
    resumo.registrados > 0
      ? NIVEIS[nivelInfrequencia(resumo.infrequencia, limiaresDoPainel(configuracoes))]
      : null;
  const taxa = percentual.format(resumo.infrequencia);

  const [pendenciasCarregadas, setPendenciasCarregadas] = useState<{
    dia: string;
    total: number;
  } | null>(null);
  useEffect(() => {
    if (!ativo || nav.resumo || !podeOperar) return;
    const controlador = new AbortController();
    pedir<{ registros: RegistroPersonalizado[] }>(`/api/frequencias-personalizadas?dia=${dia}`, {
      signal: controlador.signal,
    })
      .then(({ registros }) => {
        if (controlador.signal.aborted) return;
        setPendenciasCarregadas({
          dia,
          total: registros.filter(
            (registro) => exigeConferenciaSeduc(registro) && !registro.registradoSeduc,
          ).length,
        });
      })
      .catch(() => {
        if (!controlador.signal.aborted) setPendenciasCarregadas(null);
      });
    return () => controlador.abort();
  }, [ativo, nav.resumo, podeOperar, dia, recarregar]);
  const pendenciasSeduc =
    podeOperar && pendenciasCarregadas?.dia === dia ? pendenciasCarregadas.total : null;
  const temPendenciasSeduc = pendenciasSeduc !== null && pendenciasSeduc > 0;

  const categoriasDaEscola = series.map((serie) => serie.id);

  function graficoDoDia(serieSelecionada: Serie | null) {
    const categorias = serieSelecionada
      ? categoriasDaSerie(serieSelecionada.id, turmas, alunos)
      : categoriasDaEscola;
    const distribuicaoDaSerie = serieSelecionada
      ? (distribuicao.find((item) => item.serieId === serieSelecionada.id) ?? null)
      : null;
    // A turma original aparece somente nas séries indicadas em Origem na Chamada.
    const porOrigem =
      serieSelecionada &&
      turmas.some(
        (turma) =>
          turma.serieId === serieSelecionada.id && exibirOrigemNaChamada(configuracoes, turma),
      )
        ? distribuicaoPorOrigem(serieSelecionada, turmas, ativos, marcas)
        : null;
    const titulo = serieSelecionada
      ? `Faltas do dia por turma da ${serieSelecionada.nome}`
      : "Faltas do dia por série";
    const vazio = semAula
      ? semAula
      : frequenciasDoDia.length === 0
        ? "Nenhuma chamada salva neste dia"
        : "Nenhuma falta registrada neste dia";

    if (carregandoAusentes) {
      return (
        <Cartao aria-label="Carregando indicadores">
          <CartaoConteudo>
            <EsqueletoRosca />
          </CartaoConteudo>
        </Cartao>
      );
    }
    if (falhaDoDia) return null;

    return (
      <Stack spacing={2}>
        <Cartao aria-label={serieSelecionada ? serieSelecionada.nome : "Toda a escola"}>
          <CartaoConteudo>
            <GraficoRosca
              titulo={titulo}
              rotuloCategoria={distribuicaoDaSerie ? "Turma" : "Série"}
              categorias={categorias}
              fatias={
                semAula
                  ? []
                  : distribuicaoDaSerie
                    ? distribuicaoDaSerie.turmas.map((turma) => ({
                        categoriaId: turma.turmaId,
                        nome: turma.rotulo,
                        valor: turma.faltas + turma.justificadas,
                        detalhe: `${turma.registrados} de ${turma.esperados} alunos com chamada`,
                      }))
                    : distribuicao.map((item) => ({
                        categoriaId: item.serieId,
                        nome: item.nome,
                        valor: item.faltas + item.justificadas,
                        detalhe: `${item.registrados} de ${item.esperados} alunos com chamada`,
                      }))
              }
              vazio={vazio}
            />
          </CartaoConteudo>
        </Cartao>

        {!semAula && serieSelecionada && porOrigem && (
          <Cartao aria-label={`${serieSelecionada.nome} por turma original`}>
            <CartaoCabecalho>
              <CartaoTitulo>{serieSelecionada.nome} por turma original</CartaoTitulo>
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                Mesmas faltas, agrupadas pela turma de origem
              </Typography>
            </CartaoCabecalho>
            <CartaoConteudo>
              <GraficoRosca
                titulo={`Faltas do dia por turma original da ${serieSelecionada.nome}`}
                rotuloCategoria="Turma original"
                categorias={categorias}
                fatias={porOrigem.map((turma) => ({
                  categoriaId: turma.turmaId,
                  nome: turma.rotulo,
                  valor: turma.faltas + turma.justificadas,
                  detalhe: `${turma.registrados} de ${turma.esperados} alunos com chamada`,
                }))}
                vazio={vazio}
              />
            </CartaoConteudo>
          </Cartao>
        )}
      </Stack>
    );
  }

  return (
    <Box
      component="section"
      aria-label="Painel de frequência"
      // O resumo semanal tem a própria região ocupada; a leitura diária fica suspensa nele.
      aria-busy={!nav.resumo && carregando}
      sx={{
        pb: 3,
        "& .MuiCard-root": {
          borderRadius: raio.lg,
          ...sombraSoNoClaro,
        },
      }}
    >
      <Stack
        component="header"
        direction={{ xs: "column", sm: "row" }}
        spacing={2}
        sx={{
          justifyContent: "space-between",
          alignItems: { sm: "flex-start" },
          mb: { xs: 2, sm: 3 },
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          <Typography component="h1" sx={{ ...tipo.destaqueMovel, color: cor.naSuperficie }}>
            <Box component="span" sx={{ display: { xs: "inline", sm: "none" } }}>
              Painel
            </Box>
            <Box component="span" sx={{ display: { xs: "none", sm: "inline" } }}>
              Resumo da escola
            </Box>
          </Typography>
          <Typography
            sx={{
              ...tipo.corpoMedio,
              color: cor.naSuperficieVariante,
              display: { xs: "none", sm: "block" },
            }}
          >
            Acompanhe a frequência diária, cobertura das chamadas e faltas por série.
          </Typography>
        </Box>

        <Stack
          spacing={0.75}
          sx={{
            alignItems: { xs: "stretch", sm: "flex-end" },
            width: { xs: "100%", sm: "auto" },
          }}
        >
          <Stack
            direction="row"
            spacing={1}
            sx={{ alignItems: "center", width: { xs: "100%", sm: "auto" }, flexShrink: 0 }}
          >
            <BotaoIcone
              rotulo="Dia anterior"
              icone={<Simbolo nome="chevron_left" />}
              variante="contorno"
              onClick={() => nav.anterior()}
              sx={{
                width: TAMANHO_NAVEGACAO,
                height: TAMANHO_NAVEGACAO,
                flexShrink: 0,
                borderColor: cor.contorno,
              }}
            />
            <Box sx={{ minWidth: { xs: 0, sm: 272 }, flex: { xs: 1, sm: "0 0 auto" } }}>
              <SeletorPeriodo
                id="dia-painel"
                modo="dia"
                valor={nav.resumo ? (nav.domingo ?? "") : dia}
                max={diaCorrente}
                calendarioSemanal
                mostrarSelo={!nav.resumo}
                rotuloAcessivel={nav.resumo ? "Resumo da semana" : "Dia do painel"}
                rotulo={nav.resumo ? (nav.rotuloResumo ?? "") : rotuloDia}
                detalhe={nav.resumo ? "semana" : diaDaSemana}
                comIcone
                fundoDeCartao
                alturaDesktop={40}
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
              icone={<Simbolo nome="chevron_right" />}
              variante="contorno"
              disabled={nav.seguinteDesabilitado}
              onClick={() => nav.seguinte()}
              sx={{
                width: TAMANHO_NAVEGACAO,
                height: TAMANHO_NAVEGACAO,
                flexShrink: 0,
                borderColor: cor.contorno,
              }}
            />
          </Stack>
          {!nav.resumo && (
            <AtualizadoDaVisao fuso={fuso} sx={{ display: { xs: "inline-flex", lg: "none" } }} />
          )}
        </Stack>
      </Stack>

      <Stack spacing={{ xs: 2, sm: 2.5 }}>
        {nav.mostrarVoltar && (
          <Botao
            type="button"
            variante="contorno"
            icone={<Simbolo nome="replay" />}
            onClick={() => {
              setCarregando(false);
              nav.voltarParaHoje();
            }}
            sx={{ alignSelf: "flex-start" }}
          >
            Voltar para hoje
          </Botao>
        )}

        {nav.resumo && nav.semana ? (
          <VistaResumoSemana
            turmas={turmas}
            alunos={alunos}
            dias={nav.semana}
            domingo={nav.domingo}
            feriados={configuracoes.feriados}
            periodosLetivos={configuracoes.periodosLetivos}
            configuracoes={configuracoes}
            mostrarSaidas={configuracoes.saidaAntecipada && podeOperar}
            podeOperar={podeOperar}
            versao={recarregar}
            contexto="painel"
            ativo={ativo}
            pausado={calendarioAberto}
            viewId="painel"
            fuso={fuso}
            onRecarregarConfiguracoes={onRecarregarConfiguracoes}
            onAbrirDia={(proximo) => nav.escolherDia(proximo)}
          />
        ) : (
          <>
            {falhaDoDia ? (
              <Alerta
                severity={severidadeDoErro(falhaDoDia.variante)}
                role={severidadeDoErro(falhaDoDia.variante) === "warning" ? "status" : "alert"}
                titulo={
                  falhaDoDia.variante === "offline"
                    ? "Sem conexão"
                    : "Não foi possível carregar o dia"
                }
              >
                {falhaDoDia.mensagem}
              </Alerta>
            ) : null}

            <Grid container spacing={2}>
              <Grid size={{ xs: 12, sm: 6, lg: temPendenciasSeduc ? 4 : 6 }}>
                <Cartao
                  component="section"
                  aria-label="Infrequência do dia"
                  sx={{ height: "100%", p: { xs: 2, sm: 3 } }}
                >
                  <CartaoConteudo>
                    <Stack
                      role="group"
                      aria-label="Resumo do dia"
                      aria-busy={carregandoPainel}
                      spacing={1}
                      sx={{ height: "100%" }}
                    >
                      <Stack
                        direction={{ xs: "column", sm: "row" }}
                        spacing={1}
                        sx={{ alignItems: "flex-start", justifyContent: "space-between" }}
                      >
                        <Box sx={{ minWidth: 0 }}>
                          <CartaoTitulo>Infrequência</CartaoTitulo>
                          <Typography variant="caption" color="text.secondary">
                            Toda a escola
                          </Typography>
                        </Box>
                        {nivel && (
                          <Selo
                            rotulo={
                              nivel.rotuloCurto === nivel.rotulo ? (
                                nivel.rotulo
                              ) : (
                                <>
                                  <Box
                                    component="span"
                                    sx={{ display: { xs: "none", sm: "inline" } }}
                                  >
                                    {nivel.rotulo}
                                  </Box>
                                  <Box
                                    component="span"
                                    sx={{ display: { xs: "inline", sm: "none" } }}
                                  >
                                    {nivel.rotuloCurto}
                                  </Box>
                                </>
                              )
                            }
                            tom={
                              nivel.tom === "sucesso"
                                ? "sucesso"
                                : nivel.tom === "alerta"
                                  ? "atencao"
                                  : "perigo"
                            }
                            sx={{ flexShrink: 0 }}
                          />
                        )}
                      </Stack>
                      {semAula ? (
                        <IndicadorFeriado nome={semAula} />
                      ) : carregandoPainel ? (
                        <Skeleton variant="rounded" width="100%" height={64} />
                      ) : (
                        <>
                          <Typography
                            component="p"
                            variant={nivel ? "h3" : "body2"}
                            sx={{
                              fontFamily: FAMILIA_DISPLAY,
                              fontSize: nivel ? 30 : undefined,
                              lineHeight: 1.15,
                              fontWeight: nivel ? 700 : 400,
                              fontVariantNumeric: "tabular-nums",
                              color: nivel ? "text.primary" : "text.secondary",
                            }}
                          >
                            {nivel ? taxa : "Sem dados"}
                          </Typography>
                          <BarraProgresso
                            valor={resumo.infrequencia * 100}
                            tom={nivel?.tom ?? "neutro"}
                            rotulo="Infrequência do dia"
                            descricao={
                              nivel
                                ? `${taxa} de infrequência, ${nivel.rotulo.toLowerCase()}`
                                : "Sem dados"
                            }
                            testId="infrequencia-preenchida"
                          />
                          {nivel && (
                            <Typography variant="caption" color="text.secondary">
                              {resumo.faltas === 1
                                ? "1 falta sem justificativa"
                                : `${resumo.faltas} faltas sem justificativa`}{" "}
                              em {rotuloDia}
                            </Typography>
                          )}
                          {resumo.parciais > 0 && (
                            <Typography variant="caption" color="text.secondary">
                              {resumo.parciais}{" "}
                              {resumo.parciais === 1 ? "presença parcial" : "presenças parciais"}
                            </Typography>
                          )}
                        </>
                      )}
                    </Stack>
                  </CartaoConteudo>
                </Cartao>
              </Grid>
              <Grid size={{ xs: 12, sm: 6, lg: temPendenciasSeduc ? 4 : 6 }}>
                <Cartao
                  component="section"
                  aria-label="Cobertura do dia"
                  sx={{ height: "100%", p: { xs: 2, sm: 3 } }}
                >
                  <CartaoConteudo>
                    <IndicadorCobertura
                      turmas={coberturaTurmas}
                      escopo={serieAtiva?.nome ?? "Toda a escola"}
                      feriado={semAulaNoRecorte}
                      carregando={carregandoPainel}
                    />
                  </CartaoConteudo>
                </Cartao>
              </Grid>
              {temPendenciasSeduc && pendenciasSeduc !== null && (
                <Grid size={{ xs: 12, lg: 4 }}>
                  <Cartao
                    component="section"
                    aria-label="Pendências na Seduc"
                    sx={{
                      height: "100%",
                      p: { xs: 2, sm: 3 },
                      backgroundColor: { xs: "#F9F5DF", lg: cor.fundoCartao },
                      '[data-mui-color-scheme="dark"] &': {
                        backgroundColor: { xs: cor.container, lg: cor.fundoCartao },
                      },
                    }}
                  >
                    <CartaoConteudo>
                      <Stack spacing={1} sx={{ height: "100%" }}>
                        <Stack
                          direction="row"
                          spacing={1}
                          sx={{ alignItems: "flex-start", justifyContent: "space-between" }}
                        >
                          <Box sx={{ minWidth: 0 }}>
                            <CartaoTitulo>Pendências na Seduc</CartaoTitulo>
                            <Typography variant="caption" color="text.secondary">
                              Chamada parcial
                            </Typography>
                          </Box>
                          <Selo
                            rotulo="Atenção"
                            tom="atencao"
                            sx={{ display: { xs: "none", lg: "inline-flex" }, flexShrink: 0 }}
                          />
                        </Stack>
                        <Typography
                          component="p"
                          sx={{
                            fontFamily: FAMILIA_DISPLAY,
                            fontSize: 30,
                            lineHeight: 1.15,
                            fontWeight: 700,
                            fontVariantNumeric: "tabular-nums",
                          }}
                        >
                          {pendenciasSeduc}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          Registros da coordenação aguardando envio
                        </Typography>
                        {onAbrirPendencias && (
                          <Botao
                            type="button"
                            variante="texto"
                            onClick={() => onAbrirPendencias(dia)}
                            sx={{ alignSelf: "flex-start", px: 0, color: "inherit" }}
                          >
                            Revisar pendências
                            <Simbolo nome="arrow_forward" tamanho={16} sx={{ ml: 0.5 }} />
                          </Botao>
                        )}
                      </Stack>
                    </CartaoConteudo>
                  </Cartao>
                </Grid>
              )}
            </Grid>

            <FaixaGraficos
              valor={cartaoAtivo}
              onValor={setCartaoAtivo}
              ocupado={atualizando}
              titulo={
                cartaoAtivo === "escola"
                  ? "Faltas do dia por série"
                  : serieAtiva
                    ? `Faltas do dia por turma da ${serieAtiva.nome}`
                    : undefined
              }
              subtitulo={cartaoAtivo === "escola" || serieAtiva ? subtituloAusentes : undefined}
              itens={[
                {
                  id: "escola",
                  rotulo: "Toda a escola",
                  render: () => graficoDoDia(null),
                },
                ...series.map((serie) => ({
                  id: serie.id,
                  rotulo: serie.nome,
                  render: () => graficoDoDia(serie),
                })),
                {
                  id: "personalizado",
                  rotulo: "Personalizado",
                  render: () => (
                    <VistaPeriodo
                      diaCorrente={diaCorrente}
                      series={series}
                      turmas={turmas}
                      alunos={alunos}
                    />
                  ),
                },
                {
                  id: "desistentes",
                  rotulo: "Desistentes",
                  render: () => (
                    <Cartao>
                      <CartaoCabecalho>
                        <CartaoTitulo>Desistentes até este dia</CartaoTitulo>
                        <Typography
                          variant="body2"
                          sx={{
                            color: "text.secondary",
                            fontVariantNumeric: "tabular-nums",
                            flexShrink: 0,
                            whiteSpace: "nowrap",
                          }}
                        >
                          {desistencias.total} {desistencias.total === 1 ? "aluno" : "alunos"}
                        </Typography>
                      </CartaoCabecalho>
                      <CartaoConteudo>
                        <GraficoRosca
                          titulo="Desistentes por série"
                          rotuloCategoria="Série"
                          categorias={categoriasDaEscola}
                          fatias={desistencias.series.map((serie) => ({
                            categoriaId: serie.serieId,
                            nome: serie.nome,
                            valor: serie.turmas.reduce((soma, turma) => soma + turma.quantidade, 0),
                          }))}
                          rotuloTotal="desistentes"
                          unidadeSingular="desistente"
                          unidadePlural="desistentes"
                          vazio="Nenhum aluno desistente até este dia"
                        />
                      </CartaoConteudo>
                    </Cartao>
                  ),
                },
              ]}
            />
          </>
        )}
      </Stack>
    </Box>
  );
}
