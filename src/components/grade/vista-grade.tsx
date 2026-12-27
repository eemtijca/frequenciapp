"use client";

// Grade de frequência por turma de origem, com P, F, FJ e S, coluna fixa,
// totais do período, detalhe expansível e os dois PDFs do retrato.
import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import CircularProgress from "@mui/material/CircularProgress";
import Fade from "@mui/material/Fade";
import Stack from "@mui/material/Stack";
import { useLeituraDaVisao } from "@/components/layout/quadro-das-visoes";
import { ESPACO_COMPOSICAO } from "@/theme/layout";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import { useAnimacoesDaInterface } from "@/theme/animacoes-da-interface";
import type {
  Aluno,
  DetalheDiaAluno,
  Frequencia,
  Justificativa,
  ModoPeriodo,
  ResumoAcumulado,
  Turma,
} from "@/domain/frequencia";
import {
  JUSTIFICATIVAS_PADRAO,
  classificarDiaDoAluno,
  diasDoMes,
  diasDoPeriodo,
  mesSeguinte,
  montarGrade,
  normalizar,
  rotuloData,
  rotuloDiaSemana,
  rotuloMes,
} from "@/domain/frequencia";
import {
  type OcorrenciaGrade,
  type RetratoGrade,
  montarOcorrenciasDoAluno,
  nomeArquivoFolhaPdf,
  nomeArquivoRelatorioPdf,
} from "@/domain/relatorio-grade";
import type { Feriado, PeriodoLetivo } from "@/domain/calendario-letivo";
import {
  diasLetivosSemChamada,
  nomeArquivoFolhaMensal,
  recortarDiasComChamada,
  rotulosDaFolhaMensal,
  situacaoDoMes,
} from "@/domain/folha-mensal";
import OpcoesFolhaMensal, {
  type AlcanceDaFolha,
  type AvisoDaTurma,
} from "@/components/grade/opcoes-folha-mensal";
import type { ConjuntoDownload } from "@/lib/downloads";
import { indexarPorDia } from "@/domain/relatorios";
import { nomeArquivoCsv, paraCsv, turmaPlanilhaDaGrade } from "@/domain/planilha";
import DialogoDownload from "@/components/conta/dialogo-download";
import DialogoEnvio, { useEstadoPlanilha } from "@/components/grade/dialogo-envio";
import { ErroApi, pedir } from "@/lib/api-cliente";
import { useAvisosDaSessao } from "@/lib/avisos";
import { estadoDeErro } from "@/lib/estado-http";
import { AlertaCompacto, type VarianteEstado } from "@/components/ui/mui/tela-estado";
import { BarraBusca } from "@/components/ui/mui/barra-busca";
import { Botao, BotaoIcone } from "@/components/ui/mui/botao";
import { EstadoVazio } from "@/components/layout/estado-vazio";
import { Rotulo } from "@/components/ui/mui/rotulo";
import { Selecionar } from "@/components/ui/mui/selecionar";
import { SeletorPeriodo } from "@/components/ui/seletor-periodo";
import { TextoDeCarregamento } from "@/components/ui/mui/texto-de-carregamento";
import { TabelaPadrao } from "@/components/layout/tabela-padrao";
import { Simbolo } from "../ui/mui/simbolo";

interface Props {
  alunos: Aluno[];
  frequencias: Frequencia[];
  resumo: ResumoAcumulado | null;
  mes: string;
  mesCorrente: string;
  hoje: string;
  aberto: boolean;
  versao: number;
  atualizacao?: number;
  origens: Turma[];
  justificativas?: readonly Justificativa[];
  /** Falso para quem só consulta: a Grade não oferece nem consulta o envio à planilha. */
  podeEnviarParaPlanilha?: boolean;
  onMes: (mes: string) => void;
  feriados?: Feriado[];
  periodosLetivos?: PeriodoLetivo[];
}

// Fixa somente as células de identidade da Grade, que mistura th e td na mesma linha.
const colunaAlunoFixa = { position: "sticky", left: 0, bgcolor: "background.paper" } as const;

const CABECALHO_EM_DUAS_FAIXAS = {
  // Sobrescreve localmente a altura de uma linha do MuiTableHead para cada faixa do resumo.
  "&&": { height: "auto" },
  py: 0.25,
  lineHeight: "16px",
} as const;

const MODOS: { valor: ModoPeriodo; rotulo: string }[] = [
  { valor: "mes", rotulo: "Mês" },
  { valor: "dia", rotulo: "Um dia" },
  { valor: "semana", rotulo: "Uma semana de aula" },
  { valor: "periodo", rotulo: "Período personalizado" },
];

function dataCurta(dia: string): string {
  const [, mes, numero] = dia.split("-");
  return `${numero}/${mes}`;
}

export default function VistaGrade({
  alunos,
  frequencias,
  resumo,
  mes,
  mesCorrente,
  hoje,
  aberto,
  versao,
  atualizacao = 0,
  origens,
  justificativas = JUSTIFICATIVAS_PADRAO,
  podeEnviarParaPlanilha = true,
  onMes,
  feriados = [],
  periodosLetivos = [],
}: Props) {
  const { avisarSucesso } = useAvisosDaSessao();
  const semMovimento = !useAnimacoesDaInterface().animacoesAtivas;
  const [erro, setErro] = useState("");
  const [erroVariante, setErroVariante] = useState<VarianteEstado>("indisponivel");
  const [busca, setBusca] = useState("");
  const [modo, setModo] = useState<ModoPeriodo>("mes");
  const [diaBase, setDiaBase] = useState(hoje);
  const [diaFim, setDiaFim] = useState(hoje);
  const [doPeriodo, setDoPeriodo] = useState<Frequencia[] | null>(null);
  useLeituraDaVisao(aberto && modo !== "mes" && doPeriodo === null && !erro);
  const [carregandoPeriodo, setCarregandoPeriodo] = useState(false);
  const [envioAberto, setEnvioAberto] = useState(false);
  const { estado: estadoPlanilha, recarregar: recarregarPlanilha } =
    useEstadoPlanilha(podeEnviarParaPlanilha);

  const rotuloDe = useMemo(() => {
    const mapa = new Map(origens.map((turma) => [turma.id, turma.rotulo]));
    return (id: string) => mapa.get(id) ?? "";
  }, [origens]);

  const turmasOriginais = useMemo(() => {
    const distintas = new Set(
      alunos.filter((aluno) => aluno.ativo).map((aluno) => aluno.turmaOriginalId),
    );
    return origens
      .filter((turma) => distintas.has(turma.id))
      .sort((a, b) => a.rotulo.localeCompare(b.rotulo, "pt-BR"));
  }, [alunos, origens]);

  const [turmaId, setTurmaId] = useState(() => turmasOriginais[0]?.id ?? "");
  const turmaEfetiva = turmasOriginais.some((turma) => turma.id === turmaId)
    ? turmaId
    : (turmasOriginais[0]?.id ?? "");

  const dias = useMemo(() => {
    if (modo === "mes") return diasDoMes(mes);
    return diasDoPeriodo(modo, diaBase, diaFim);
  }, [modo, mes, diaBase, diaFim]);

  // No modo mês usamos o estado compartilhado do app; nos demais, o período
  // é buscado na API para não depender do mês carregado.
  useEffect(() => {
    if (modo === "mes" || !aberto) return;
    const primeiro = dias[0] ?? diaBase;
    const ultimo = dias[dias.length - 1] ?? diaBase;
    const controlador = new AbortController();
    let viva = true;
    async function buscar() {
      setCarregandoPeriodo(true);
      setErro("");
      try {
        const dados = await pedir<{ frequencias: Frequencia[] }>(
          `/api/frequencias?de=${primeiro}&ate=${ultimo}`,
          { signal: controlador.signal },
        );
        if (viva) setDoPeriodo(dados.frequencias);
      } catch (excecao) {
        if (viva) {
          setErro(
            excecao instanceof ErroApi ? excecao.message : "Não foi possível buscar o período.",
          );
          setErroVariante(estadoDeErro(excecao));
        }
      } finally {
        if (viva) setCarregandoPeriodo(false);
      }
    }
    void buscar();
    return () => {
      viva = false;
      controlador.abort();
    };
  }, [aberto, modo, dias, diaBase, versao, atualizacao]);

  const frequenciasDoPeriodo = useMemo(() => {
    if (modo === "mes") return frequencias.filter((frequencia) => frequencia.dia.startsWith(mes));
    return doPeriodo ?? [];
  }, [modo, frequencias, mes, doPeriodo]);

  const horarios = useMemo(() => origens.flatMap((turma) => turma.horarios), [origens]);

  const grade = useMemo(() => {
    const alunosDaTurma = alunos.filter(
      (aluno) => aluno.ativo && aluno.turmaOriginalId === turmaEfetiva,
    );
    return montarGrade(alunosDaTurma, frequenciasDoPeriodo, dias, horarios);
  }, [alunos, turmaEfetiva, frequenciasDoPeriodo, dias, horarios]);

  const porDia = useMemo(() => indexarPorDia(frequenciasDoPeriodo), [frequenciasDoPeriodo]);

  const detalhesParciais = useMemo(() => {
    const mapa = new Map<string, DetalheDiaAluno>();
    for (const linha of grade.linhas) {
      for (const dia of grade.dias) {
        if (linha.marcas[dia] !== "S") continue;
        mapa.set(
          `${linha.aluno.id}:${dia}`,
          classificarDiaDoAluno(linha.aluno, dia, porDia.get(dia) ?? [], horarios),
        );
      }
    }
    return mapa;
  }, [grade, porDia, horarios]);

  const [detalheAberto, setDetalheAberto] = useState<{
    chave: string;
    alunoId: string;
  } | null>(null);
  const [relatorioAberto, setRelatorioAberto] = useState(false);
  const chaveDetalhe = `${turmaEfetiva}:${modo}`;
  const alunoAberto = detalheAberto?.chave === chaveDetalhe ? detalheAberto.alunoId : null;
  const ocorrenciasDoAluno = useMemo(() => {
    if (!alunoAberto) return [];
    const linha = grade.linhas.find((item) => item.aluno.id === alunoAberto);
    if (!linha) return [];
    return montarOcorrenciasDoAluno(
      linha.aluno,
      grade.dias,
      linha.marcas,
      porDia,
      horarios,
      justificativas,
    );
  }, [alunoAberto, grade, porDia, horarios, justificativas]);

  const nomes = useMemo(
    () => new Map(grade.linhas.map((linha) => [linha.aluno.id, normalizar(linha.aluno.nome)])),
    [grade.linhas],
  );
  const termo = useDeferredValue(normalizar(busca));
  const linhas = useMemo(
    () =>
      grade.linhas.filter((linha) => termo === "" || nomes.get(linha.aluno.id)?.includes(termo)),
    [grade.linhas, nomes, termo],
  );

  const acumuladoDe = useMemo(() => {
    const mapa = new Map(
      (resumo?.porAluno ?? []).map((item) => [item.alunoId, item.faltas + item.faltasJustificadas]),
    );
    return (alunoId: string) => mapa.get(alunoId) ?? 0;
  }, [resumo]);

  const turmaAtualDe = useMemo(() => {
    const mapa = new Map(origens.map((turma) => [turma.id, turma.rotulo]));
    return (id: string) => mapa.get(id) ?? "";
  }, [origens]);

  const [downloadAberto, setDownloadAberto] = useState(false);
  const [tipoPdf, setTipoPdf] = useState<"detalhado" | "folha">("detalhado");

  // No modo Mês, a folha segue o modelo mensal, de uma turma ou de todas.
  const folhaMensal = tipoPdf === "folha" && modo === "mes";
  const [alcance, setAlcance] = useState<AlcanceDaFolha>("turma");
  const [parcialConfirmada, setParcialConfirmada] = useState(false);
  // Lido ao concluir, no mesmo clique que o preenche: referência, não estado.
  const semChamada = useRef<string[]>([]);
  const situacao = situacaoDoMes(mes, hoje, periodosLetivos);

  const origensEmOrdem = useMemo(
    () => [...origens].sort((a, b) => a.rotulo.localeCompare(b.rotulo, "pt-BR")),
    [origens],
  );

  const avisosDaFolha = useMemo<AvisoDaTurma[]>(() => {
    if (!relatorioAberto || !folhaMensal) return [];
    const doMes = frequencias.filter((frequencia) => frequencia.dia.startsWith(mes));
    const registrados = [...new Set(doMes.map((frequencia) => frequencia.dia))];
    const escolhidas =
      alcance === "todas"
        ? origensEmOrdem
        : origensEmOrdem.filter((turma) => turma.id === turmaEfetiva);
    return escolhidas.flatMap((turma) => {
      const daTurma = alunos.filter((aluno) => aluno.turmaOriginalId === turma.id);
      if (daTurma.length === 0) return [];
      const marcada = montarGrade(daTurma, doMes, diasDoMes(mes), horarios);
      const diasComChamada = marcada.dias.filter((dia) =>
        marcada.linhas.some((linha) => linha.marcas[dia]),
      );
      const diasSemChamada = diasLetivosSemChamada({
        mes,
        hoje,
        diasComChamada,
        sabadosLetivos: registrados,
        feriados: feriados.map((feriado) => feriado.dia),
        periodos: periodosLetivos,
      });
      const vazia = diasComChamada.length === 0;
      // Turma sem chamada e sem aluno ativo não interessa a ninguém.
      if (vazia && !daTurma.some((aluno) => aluno.ativo)) return [];
      if (!vazia && diasSemChamada.length === 0) return [];
      return [{ turma: turma.rotulo, semChamada: vazia, diasSemChamada }];
    });
  }, [
    relatorioAberto,
    folhaMensal,
    frequencias,
    mes,
    alcance,
    origensEmOrdem,
    turmaEfetiva,
    alunos,
    horarios,
    hoje,
    feriados,
    periodosLetivos,
  ]);

  function abrirPdf(tipo: "detalhado" | "folha") {
    setTipoPdf(tipo);
    setAlcance("turma");
    setParcialConfirmada(false);
    semChamada.current = [];
    setRelatorioAberto(true);
  }

  async function prepararFolhaMensal(progresso: (texto: string) => void) {
    const de = `${mes}-01`;
    const ultimo = diasDoMes(mes).at(-1) ?? de;
    const ate = ultimo > hoje ? hoje : ultimo;
    const { carregarBrasaoDaFolha, gerarFolhaFrequenciaPdf } =
      await import("@/lib/folha-frequencia-pdf");
    const brasao = await carregarBrasaoDaFolha();

    async function daTurma(turmaOriginalId: string) {
      const parametros = new URLSearchParams({
        turmaOriginalId,
        de,
        ate,
        incluirInativos: "true",
      });
      const resposta = await pedir<RetratoGrade>(
        `/api/relatorios/grade/retrato?${parametros.toString()}`,
      );
      const relatorio = recortarDiasComChamada(resposta.relatorio);
      if (relatorio.dias.length === 0) return null;
      const blob = await gerarFolhaFrequenciaPdf(relatorio, resposta.retrato, brasao, {
        mes,
        parcialAte: situacao === "aberto" ? relatorio.ate : null,
      });
      return {
        blob,
        nome: nomeArquivoFolhaMensal(relatorio.turmaOriginal, mes),
        retrato: resposta.retrato.hash,
      };
    }

    if (alcance === "turma") {
      const folha = await daTurma(turmaEfetiva);
      if (!folha) throw new ErroApi("Não há chamada registrada para a turma neste mês.", 400);
      return {
        blob: folha.blob,
        nome: folha.nome,
        nomeNoZip: folha.nome,
        nomeZip: "frequenciapp-folha.zip",
        registro: "relatorio" as const,
        retrato: folha.retrato,
      };
    }

    const conjunto: ConjuntoDownload = {
      arquivos: [],
      nomeZip: "frequenciapp-folhas.zip",
      registro: "relatorio",
    };
    const vazias: string[] = [];
    const nomes = new Set<string>();
    const comAlunos = origensEmOrdem.filter((turma) =>
      alunos.some((aluno) => aluno.turmaOriginalId === turma.id),
    );
    for (const [indice, turma] of comAlunos.entries()) {
      progresso(`Gerando ${turma.rotulo} (${indice + 1} de ${comAlunos.length})...`);
      let folha: Awaited<ReturnType<typeof daTurma>>;
      try {
        folha = await daTurma(turma.id);
      } catch (excecao) {
        const motivo = excecao instanceof ErroApi ? ` ${excecao.message}` : "";
        throw new ErroApi(
          `A folha de ${turma.rotulo} falhou e nenhum arquivo foi baixado. Tente novamente.${motivo}`,
          excecao instanceof ErroApi ? excecao.status : 500,
        );
      }
      if (!folha) {
        if (alunos.some((aluno) => aluno.ativo && aluno.turmaOriginalId === turma.id)) {
          vazias.push(turma.rotulo);
        }
        continue;
      }
      let nome = folha.nome;
      for (let copia = 2; nomes.has(nome); copia += 1) {
        nome = folha.nome.replace(/\.pdf$/, ` (${copia}).pdf`);
      }
      nomes.add(nome);
      conjunto.arquivos.push({ blob: folha.blob, nomeNoZip: nome, retrato: folha.retrato });
    }
    if (conjunto.arquivos.length === 0) {
      throw new ErroApi("Nenhuma turma tem chamada registrada neste mês.", 400);
    }
    semChamada.current = vazias;
    return conjunto;
  }

  // A busca da tela não interfere: a planilha leva todos os alunos ativos.
  function prepararPlanilha() {
    const turma = turmaPlanilhaDaGrade(
      turmaEfetiva,
      rotuloDe(turmaEfetiva),
      grade.dias,
      grade.linhas,
      turmaAtualDe,
    );
    const blob = new Blob([paraCsv(turma)], { type: "text/csv;charset=utf-8" });
    return {
      blob,
      nome: nomeArquivoCsv(turma),
      nomeNoZip: "grade.csv",
      nomeZip: "frequenciapp-grade.zip",
      registro: "grade" as const,
    };
  }

  async function prepararRelatorio(_senhaAdmin: string, progresso: (texto: string) => void) {
    if (folhaMensal) return prepararFolhaMensal(progresso);
    const primeiro = grade.dias[0] ?? hoje;
    const ultimo = grade.dias[grade.dias.length - 1] ?? hoje;
    if (primeiro > hoje) {
      throw new ErroApi("O período ainda não começou. Escolha um período até hoje.", 400);
    }
    // O relatório cobre o período exibido, mas nunca dias futuros.
    const ate = ultimo > hoje ? hoje : ultimo;
    const parametros = new URLSearchParams({
      turmaOriginalId: turmaEfetiva,
      de: primeiro,
      ate,
    });
    const resposta = await pedir<RetratoGrade>(
      `/api/relatorios/grade/retrato?${parametros.toString()}`,
    );
    if (tipoPdf === "folha") {
      const { carregarBrasaoDaFolha, gerarFolhaFrequenciaPdf } =
        await import("@/lib/folha-frequencia-pdf");
      const brasao = await carregarBrasaoDaFolha();
      const blob = await gerarFolhaFrequenciaPdf(resposta.relatorio, resposta.retrato, brasao);
      return {
        blob,
        nome: nomeArquivoFolhaPdf(resposta.relatorio.turmaOriginal, resposta.relatorio.dias),
        nomeNoZip: "folha.pdf",
        nomeZip: "frequenciapp-folha.zip",
        registro: "relatorio" as const,
        retrato: resposta.retrato.hash,
      };
    }
    const { gerarRelatorioGradePdf } = await import("@/lib/relatorio-grade-pdf");
    const blob = await gerarRelatorioGradePdf(resposta.relatorio, resposta.retrato);
    return {
      blob,
      nome: nomeArquivoRelatorioPdf(resposta.relatorio.turmaOriginal, resposta.relatorio.dias),
      nomeNoZip: "relatorio.pdf",
      nomeZip: "frequenciapp-relatorio.zip",
      registro: "relatorio" as const,
      retrato: resposta.retrato.hash,
    };
  }

  return (
    <Box
      component="section"
      aria-label="Grade de frequência"
      sx={{ display: "flex", flexDirection: "column", gap: 2, pb: 3, minWidth: 0 }}
    >
      <Stack
        direction={{ xs: "column", sm: "row" }}
        spacing={2}
        sx={{ alignItems: { xs: "stretch", sm: "center" }, justifyContent: "space-between" }}
      >
        <Stack spacing={ESPACO_COMPOSICAO.tituloDescricao} useFlexGap>
          <Typography component="h2" variant="h4">
            Grade
          </Typography>
          <Typography variant="body2" sx={{ color: "text.secondary" }}>
            Frequência por turma de origem.
          </Typography>
        </Stack>
        <Stack
          direction="row"
          spacing={1}
          useFlexGap
          sx={{ justifyContent: "flex-end", flexWrap: "wrap" }}
        >
          {estadoPlanilha?.podeEnviar ? (
            <Botao
              variante="contorno"
              icone={<Simbolo nome="send" />}
              aria-label="Enviar para a planilha"
              onClick={() => setEnvioAberto(true)}
              disabled={grade.linhas.length === 0 || carregandoPeriodo}
            >
              <Box component="span" sx={{ display: { xs: "none", sm: "inline" } }}>
                Enviar para a planilha
              </Box>
            </Botao>
          ) : null}
          <Botao
            variante="contorno"
            icone={<Simbolo nome="picture_as_pdf" />}
            aria-label="Emitir relatório em PDF da turma de origem"
            title="Emitir relatório detalhado em A4 retrato"
            onClick={() => abrirPdf("detalhado")}
            disabled={grade.linhas.length === 0 || carregandoPeriodo}
            sx={{ minHeight: 48 }}
          >
            <Box component="span" sx={{ display: { xs: "none", sm: "inline" } }}>
              Relatório detalhado
            </Box>
          </Botao>
          <Botao
            variante="contorno"
            icone={<Simbolo nome="table_chart" />}
            aria-label="Emitir folha de frequência em PDF da turma de origem"
            title="Emitir folha de frequência em A4 paisagem"
            onClick={() => abrirPdf("folha")}
            disabled={grade.linhas.length === 0 || carregandoPeriodo}
            sx={{ minHeight: 48 }}
          >
            <Box component="span" sx={{ display: { xs: "none", sm: "inline" } }}>
              Folha de frequência
            </Box>
          </Botao>
          <BotaoIcone
            rotulo="Baixar planilha (CSV)"
            variante="secundario"
            icone={<Simbolo nome="download" />}
            title="Baixar planilha (CSV) da turma de origem"
            onClick={() => setDownloadAberto(true)}
            disabled={grade.linhas.length === 0 || carregandoPeriodo}
            sx={{ width: 48, height: 48 }}
          />
        </Stack>
      </Stack>

      <Box sx={{ display: { xs: "block", sm: "none" } }}>
        <Selecionar
          ariaLabel="Turma de origem da grade"
          valor={turmaEfetiva}
          onValor={setTurmaId}
          truncarRotuloSelecionado
          quebrarRotulosDasOpcoes
          opcoes={turmasOriginais.map((turma) => ({
            valor: turma.id,
            rotulo: `${turma.rotulo} (${alunos.filter((aluno) => aluno.ativo && aluno.turmaOriginalId === turma.id).length})`,
          }))}
        />
      </Box>
      <Stack
        direction="row"
        spacing={1}
        useFlexGap
        sx={{ display: { xs: "none", sm: "flex" }, flexWrap: "wrap" }}
      >
        {turmasOriginais.map((turma) => {
          const ativo = turma.id === turmaEfetiva;
          const quantidade = alunos.filter(
            (aluno) => aluno.ativo && aluno.turmaOriginalId === turma.id,
          ).length;
          return (
            <Botao
              key={turma.id}
              variante="contorno"
              aria-pressed={ativo}
              onClick={() => setTurmaId(turma.id)}
              sx={{
                minHeight: 48,
                bgcolor: ativo ? "action.selected" : undefined,
                borderColor: ativo ? "primary.main" : undefined,
              }}
            >
              <Box component="span">{turma.rotulo}</Box>
              <Box
                component="span"
                sx={{ ml: 1, fontSize: 12, opacity: 0.7, fontVariantNumeric: "tabular-nums" }}
              >
                {quantidade}
              </Box>
            </Botao>
          );
        })}
      </Stack>

      <Stack spacing={2}>
        <Box sx={{ maxWidth: { sm: 320 } }}>
          <Selecionar
            id="grade-modo"
            valor={modo}
            onValor={(valor) => {
              const proximo = MODOS.find((item) => item.valor === valor)?.valor;
              if (!proximo) return;
              setModo(proximo);
              setDoPeriodo(null);
            }}
            ariaLabel="Período da consulta"
            opcoes={MODOS.map((item) => ({ valor: item.valor, rotulo: item.rotulo }))}
          />
        </Box>

        {modo === "mes" ? (
          <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
            <BotaoIcone
              rotulo="Mês anterior"
              variante="contorno"
              icone={<Simbolo nome="chevron_left" />}
              onClick={() => onMes(mesSeguinte(mes, -1))}
              sx={{ width: 48, height: 48 }}
            />
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <SeletorPeriodo
                id="mes-grade"
                modo="mes"
                valor={mes}
                max={mesCorrente}
                rotuloAcessivel="Mês da consulta"
                rotulo={rotuloMes(mes)}
                onValor={onMes}
              />
            </Box>
            <BotaoIcone
              rotulo="Mês seguinte"
              variante="contorno"
              icone={<Simbolo nome="chevron_right" />}
              disabled={mes >= mesCorrente}
              onClick={() => onMes(mesSeguinte(mes, 1))}
              sx={{ width: 48, height: 48 }}
            />
          </Stack>
        ) : (
          <Stack
            direction={{ xs: "column", sm: "row" }}
            spacing={2}
            sx={{ alignItems: { xs: "stretch", sm: "flex-end" } }}
          >
            <Stack spacing={1} sx={{ minWidth: 0, flex: { sm: 1 } }}>
              <Rotulo htmlFor="grade-dia" sx={{ mb: 0, typography: "caption", fontWeight: 500 }}>
                {modo === "periodo" ? "De" : modo === "semana" ? "Data da semana" : "Data"}
              </Rotulo>
              <SeletorPeriodo
                id="grade-dia"
                modo="dia"
                valor={diaBase}
                max={hoje}
                rotuloAcessivel="Data inicial da consulta"
                rotulo={dataCurta(diaBase)}
                detalhe={rotuloDiaSemana(diaBase)}
                onValor={setDiaBase}
              />
            </Stack>
            {modo === "periodo" ? (
              <Stack spacing={1} sx={{ minWidth: 0, flex: { sm: 1 } }}>
                <Rotulo
                  htmlFor="grade-dia-fim"
                  sx={{ mb: 0, typography: "caption", fontWeight: 500 }}
                >
                  Até
                </Rotulo>
                <SeletorPeriodo
                  id="grade-dia-fim"
                  modo="dia"
                  valor={diaFim}
                  max={hoje}
                  rotuloAcessivel="Data final da consulta"
                  rotulo={dataCurta(diaFim)}
                  detalhe={rotuloDiaSemana(diaFim)}
                  onValor={setDiaFim}
                />
              </Stack>
            ) : null}
            {modo === "semana" ? (
              <Typography variant="caption" sx={{ color: "text.secondary", pb: 1 }}>
                Segunda a sexta da semana escolhida.
              </Typography>
            ) : null}
          </Stack>
        )}

        {modo === "mes" && mes !== mesCorrente ? (
          <Box sx={{ display: "flex" }}>
            <Botao
              variante="secundario"
              icone={<Simbolo nome="replay" />}
              onClick={() => onMes(mesCorrente)}
            >
              Voltar para este mês
            </Botao>
          </Box>
        ) : null}
      </Stack>

      {erro ? <AlertaCompacto variante={erroVariante} descricao={erro} tamanho="linha" /> : null}

      {turmasOriginais.length === 0 ? (
        <EstadoVazio
          icone={<Simbolo nome="table_view" />}
          titulo="Sem alunos ativos"
          descricao="Quando houver alunos nas suas turmas, a consulta aparece aqui."
        />
      ) : (
        <Fade
          key={`${turmaEfetiva}-${modo}`}
          in
          appear={!semMovimento}
          timeout={semMovimento ? 0 : 220}
        >
          <Box sx={{ minWidth: 0 }}>
            <BarraBusca
              id="busca-grade"
              valor={busca}
              onValor={setBusca}
              placeholder="Buscar aluno"
              sx={{ mb: 2 }}
            />
            {carregandoPeriodo ? (
              <Stack
                direction="row"
                spacing={1}
                role="status"
                sx={{ alignItems: "center", justifyContent: "center", minHeight: 160 }}
              >
                <CircularProgress size={18} aria-hidden="true" />
                <TextoDeCarregamento>Buscando o período...</TextoDeCarregamento>
              </Stack>
            ) : linhas.length === 0 ? (
              <Box sx={{ py: 5, textAlign: "center" }}>
                <Typography variant="body2" sx={{ color: "text.secondary" }}>
                  Nenhum aluno encontrado para esta busca.
                </Typography>
              </Box>
            ) : (
              <TabelaPadrao
                larguraIntrinseca
                arrastarHorizontalComMouse
                legendaNaLarguraVisivel
                rotuloRolagem="Rolagem da Grade de frequência"
                caption={`Frequência dos alunos da turma original ${rotuloDe(turmaEfetiva)} no período`}
              >
                <TableHead>
                  <TableRow>
                    <TableCell
                      scope="col"
                      rowSpan={2}
                      sx={{
                        ...colunaAlunoFixa,
                        zIndex: 3,
                        minWidth: 144,
                        borderRight: 1,
                        borderColor: "divider",
                        textAlign: "left",
                      }}
                    >
                      Aluno
                    </TableCell>
                    {grade.dias.map((dia) => (
                      <TableCell
                        key={dia}
                        scope="col"
                        rowSpan={2}
                        data-dia={dia}
                        align="center"
                        sx={{
                          width: 32,
                          borderLeft: 1,
                          borderColor: "divider",
                          px: 0.5,
                          fontSize: 11,
                          fontVariantNumeric: "tabular-nums",
                          bgcolor: dia === hoje ? "action.selected" : undefined,
                          color: dia === hoje ? "primary.main" : "text.secondary",
                        }}
                      >
                        {mesmoMes(dia, grade.dias) ? dia.slice(8) : dataCurta(dia)}
                      </TableCell>
                    ))}
                    <TableCell
                      scope="colgroup"
                      colSpan={3}
                      align="center"
                      data-resumo="periodo"
                      sx={{
                        ...CABECALHO_EM_DUAS_FAIXAS,
                        borderLeft: 1,
                        borderColor: "divider",
                        px: 0.5,
                        fontSize: 11,
                        fontWeight: 500,
                        color: "text.secondary",
                      }}
                    >
                      No período
                    </TableCell>
                    <TableCell
                      scope="col"
                      rowSpan={2}
                      align="center"
                      data-resumo="historico"
                      title="Faltas (F + FJ) de todo o histórico até hoje"
                      sx={{
                        // Reserva só a largura do conteúdo, sem disputar a sobra com Aluno.
                        width: "1px",
                        whiteSpace: "nowrap",
                        borderLeft: 1,
                        borderColor: "divider",
                        px: 1,
                        fontSize: 11,
                        color: "text.secondary",
                      }}
                    >
                      Histórico
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    {[
                      {
                        chave: "faltas",
                        rotulo: "F",
                        titulo: "Dias com falta sem justificativa no período",
                      },
                      {
                        chave: "justificadas",
                        rotulo: "FJ",
                        titulo: "Dias com falta justificada no período",
                      },
                      {
                        chave: "parciais",
                        rotulo: "S",
                        titulo: "Dias com presença parcial no período",
                      },
                    ].map((item) => (
                      <TableCell
                        key={item.chave}
                        scope="col"
                        align="center"
                        data-resumo={item.chave}
                        title={item.titulo}
                        aria-label={item.titulo}
                        sx={{
                          ...CABECALHO_EM_DUAS_FAIXAS,
                          width: 36,
                          borderLeft: 1,
                          borderColor: "divider",
                          px: 0.5,
                          fontSize: 10,
                          fontWeight: 600,
                          color: "text.secondary",
                        }}
                      >
                        {item.rotulo}
                      </TableCell>
                    ))}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {linhas.map((linha) => {
                    const aberto = alunoAberto === linha.aluno.id;
                    return (
                      <Fragment key={linha.aluno.id}>
                        <TableRow>
                          <TableCell
                            component="th"
                            scope="row"
                            aria-label={`${linha.aluno.nome} atual ${turmaAtualDe(linha.aluno.turmaId)}`}
                            sx={{
                              ...colunaAlunoFixa,
                              zIndex: 2,
                              maxWidth: 192,
                              minWidth: 156,
                              borderRight: 1,
                              borderColor: "divider",
                              textAlign: "left",
                              fontWeight: 400,
                              p: 0,
                            }}
                          >
                            <ButtonBase
                              aria-expanded={aberto}
                              aria-controls={`detalhe-grade-${linha.aluno.id}`}
                              aria-label={`${aberto ? "Recolher" : "Ver"} faltas de ${linha.aluno.nome} no período`}
                              onClick={() =>
                                setDetalheAberto((atual) =>
                                  atual?.chave === chaveDetalhe && atual.alunoId === linha.aluno.id
                                    ? null
                                    : { chave: chaveDetalhe, alunoId: linha.aluno.id },
                                )
                              }
                              sx={{
                                display: "flex",
                                width: "100%",
                                minHeight: 44,
                                alignItems: "center",
                                justifyContent: "flex-start",
                                gap: 0.5,
                                px: 1,
                                py: 0.75,
                                textAlign: "left",
                                "&:hover": { bgcolor: "action.hover" },
                              }}
                            >
                              <Simbolo
                                nome="keyboard_arrow_down"
                                sx={{
                                  flexShrink: 0,
                                  color: "text.secondary",
                                  transform: aberto ? "none" : "rotate(-90deg)",
                                  transition: (tema) =>
                                    tema.transitions.create("transform", { duration: 150 }),
                                }}
                              />
                              <Box sx={{ minWidth: 0, flex: 1 }}>
                                <Typography
                                  data-nome-aluno
                                  sx={{ fontSize: "0.875rem", overflowWrap: "anywhere" }}
                                >
                                  {linha.aluno.nome}
                                </Typography>
                                <Typography
                                  noWrap
                                  component="span"
                                  sx={{ display: "block", fontSize: 10, color: "text.secondary" }}
                                >
                                  atual {turmaAtualDe(linha.aluno.turmaId)}
                                </Typography>
                              </Box>
                            </ButtonBase>
                          </TableCell>
                          {grade.dias.map((dia) => {
                            const marca = linha.marcas[dia];
                            const detalhe = detalhesParciais.get(`${linha.aluno.id}:${dia}`);
                            const proporcao =
                              detalhe?.aulasPrevistas && detalhe.aulasPrevistas > 0
                                ? `${detalhe.aulasFaltadas}/${detalhe.aulasPrevistas}`
                                : "";
                            return (
                              <TableCell
                                key={dia}
                                align="center"
                                data-marca={marca ?? ""}
                                sx={{
                                  borderLeft: 1,
                                  borderColor: "divider",
                                  px: 0.5,
                                  py: 0.5,
                                  bgcolor: dia === hoje ? "action.hover" : undefined,
                                }}
                              >
                                {marca === "F" || marca === "FJ" ? (
                                  <Box
                                    component="span"
                                    role="img"
                                    aria-label={`${linha.aluno.nome} com ${
                                      marca === "FJ" ? "falta justificada" : "falta"
                                    } em ${dia}`}
                                    sx={[
                                      {
                                        display: "inline-flex",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        minWidth: 20,
                                        height: 20,
                                        px: 0.25,
                                        borderRadius: "4px",
                                        fontSize: marca === "FJ" ? 9 : 10,
                                        fontWeight: 700,
                                        lineHeight: 1,
                                      },
                                      marca === "FJ"
                                        ? (tema) => ({
                                            border: 1,
                                            borderColor: tema.vars.palette.justificada.main,
                                            color: tema.vars.palette.justificada.texto,
                                          })
                                        : (tema) => ({
                                            bgcolor: tema.vars.palette.falta.main,
                                            color: tema.vars.palette.falta.contrastText,
                                          }),
                                    ]}
                                  >
                                    {marca}
                                  </Box>
                                ) : marca === "S" ? (
                                  <Box
                                    component="span"
                                    role="img"
                                    aria-label={`${linha.aluno.nome} presente em parte das aulas em ${dia}${
                                      proporcao
                                        ? `, ${detalhe?.aulasFaltadas} de ${detalhe?.aulasPrevistas} aulas`
                                        : ""
                                    }`}
                                    sx={(tema) => ({
                                      display: "inline-flex",
                                      flexDirection: "column",
                                      alignItems: "center",
                                      justifyContent: "center",
                                      minWidth: 24,
                                      minHeight: 24,
                                      border: 1,
                                      borderColor: tema.vars.palette.falta.main,
                                      borderRadius: "4px",
                                      color: tema.vars.palette.falta.texto,
                                      fontSize: 10,
                                      fontWeight: 700,
                                      lineHeight: 1,
                                    })}
                                  >
                                    <Box component="span">S</Box>
                                    {proporcao ? (
                                      <Box component="span" sx={{ fontSize: 7, fontWeight: 600 }}>
                                        {proporcao}
                                      </Box>
                                    ) : null}
                                  </Box>
                                ) : marca === "P" ? (
                                  <Box
                                    component="span"
                                    role="img"
                                    aria-label={`${linha.aluno.nome} presente em ${dia}`}
                                    sx={{
                                      display: "inline-block",
                                      width: 6,
                                      height: 6,
                                      borderRadius: "50%",
                                      bgcolor: "primary.main",
                                      opacity: 0.6,
                                    }}
                                  />
                                ) : (
                                  <Box
                                    component="span"
                                    role="img"
                                    aria-label={`${linha.aluno.nome} sem frequência em ${dia}`}
                                    sx={{
                                      display: "inline-block",
                                      minWidth: 1,
                                      minHeight: 1,
                                      fontSize: 10,
                                      color: "text.disabled",
                                    }}
                                  />
                                )}
                              </TableCell>
                            );
                          })}
                          {[
                            { chave: "faltas", valor: linha.faltas },
                            { chave: "justificadas", valor: linha.justificadas },
                            { chave: "parciais", valor: linha.parciais },
                          ].map((item) => (
                            <TableCell
                              key={item.chave}
                              align="center"
                              data-resumo={item.chave}
                              sx={{
                                width: 36,
                                borderLeft: 1,
                                borderColor: "divider",
                                px: 0.5,
                                color: "text.secondary",
                                fontVariantNumeric: "tabular-nums",
                              }}
                            >
                              {item.valor}
                            </TableCell>
                          ))}
                          <TableCell
                            align="center"
                            data-resumo="historico"
                            sx={{
                              borderLeft: 1,
                              borderColor: "divider",
                              px: 1,
                              whiteSpace: "nowrap",
                              color: "falta.texto",
                              fontWeight: 600,
                              fontVariantNumeric: "tabular-nums",
                            }}
                          >
                            {acumuladoDe(linha.aluno.id) > 0 ? acumuladoDe(linha.aluno.id) : ""}
                          </TableCell>
                        </TableRow>
                        {aberto ? (
                          <TableRow key={`${linha.aluno.id}-detalhe`}>
                            <TableCell
                              id={`detalhe-grade-${linha.aluno.id}`}
                              colSpan={grade.dias.length + 5}
                              sx={{
                                bgcolor: "action.hover",
                                borderTop: 1,
                                borderColor: "divider",
                                px: 2,
                                py: 1.5,
                              }}
                            >
                              <DetalheFaltas
                                faltas={linha.faltas}
                                justificadas={linha.justificadas}
                                parciais={linha.parciais}
                                diasComRegistro={linha.frequencias}
                                ocorrencias={ocorrenciasDoAluno}
                              />
                            </TableCell>
                          </TableRow>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </TableBody>
              </TabelaPadrao>
            )}
            <Stack spacing={1} sx={{ mt: 2, color: "text.secondary" }}>
              <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: "wrap" }}>
                <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
                  <Box
                    aria-hidden="true"
                    sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: "primary.main" }}
                  />
                  <Typography variant="caption">presente</Typography>
                </Stack>
                <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
                  <Box
                    aria-hidden="true"
                    sx={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: 16,
                      height: 16,
                      borderRadius: "3px",
                      bgcolor: "falta.main",
                      color: "falta.contrastText",
                      fontSize: 9,
                      fontWeight: 700,
                    }}
                  >
                    F
                  </Box>
                  <Typography variant="caption">falta</Typography>
                </Stack>
                <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
                  <Box
                    aria-hidden="true"
                    sx={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      height: 16,
                      px: 0.25,
                      borderRadius: "3px",
                      border: 1,
                      borderColor: "justificada.main",
                      color: "justificada.texto",
                      fontSize: 8,
                      fontWeight: 700,
                    }}
                  >
                    FJ
                  </Box>
                  <Typography variant="caption">falta justificada</Typography>
                </Stack>
                <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
                  <Box
                    aria-hidden="true"
                    sx={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: 16,
                      height: 16,
                      borderRadius: "3px",
                      border: 1,
                      borderColor: "falta.main",
                      color: "falta.texto",
                      fontSize: 9,
                      fontWeight: 700,
                    }}
                  >
                    S
                  </Box>
                  <Typography variant="caption">presente em parte das aulas</Typography>
                </Stack>
              </Stack>
              <Box component="details">
                <Typography
                  component="summary"
                  variant="caption"
                  sx={{ cursor: "pointer", py: 0.5, color: "primary.main", fontWeight: 500 }}
                >
                  Como ler
                </Typography>
                <Stack spacing={0.5} sx={{ pt: 0.5 }}>
                  <Typography variant="caption">No período: F, FJ e S contam dias.</Typography>
                  <Typography variant="caption">
                    Histórico: F + FJ de todo o histórico até hoje.
                  </Typography>
                  <Typography variant="caption">
                    S 2/5: o aluno faltou a 2 de 5 aulas no dia.
                  </Typography>
                  <Typography variant="caption">
                    Célula vazia: turma sem frequência no dia.
                  </Typography>
                  <Typography variant="caption">
                    Planilha e relatório detalhado levam todos os alunos ativos da turma de origem.
                    A folha mensal inclui também quem saiu depois de estar em alguma chamada do mês.
                  </Typography>
                  <Typography variant="caption">
                    O relatório detalhado fica em A4 retrato. A folha de frequência fica em A4
                    paisagem. No modo Mês, só os dias com chamada viram coluna.
                  </Typography>
                  <Typography variant="caption">
                    Os dois PDFs cobrem o período exibido até hoje.
                  </Typography>
                </Stack>
              </Box>
            </Stack>
          </Box>
        </Fade>
      )}

      <DialogoDownload
        aberto={downloadAberto}
        onAbrir={setDownloadAberto}
        preparar={prepararPlanilha}
        onConcluido={() =>
          avisarSucesso(
            "Planilha baixada.",
            "O arquivo leva todos os alunos ativos da turma de origem.",
          )
        }
      />
      <DialogoDownload
        aberto={relatorioAberto}
        onAbrir={setRelatorioAberto}
        preparar={prepararRelatorio}
        varios={folhaMensal && alcance === "todas"}
        opcoes={
          folhaMensal
            ? (desabilitado) => (
                <OpcoesFolhaMensal
                  periodo={rotulosDaFolhaMensal("", mes).periodo}
                  turma={rotuloDe(turmaEfetiva)}
                  alcance={alcance}
                  onAlcance={setAlcance}
                  mesAberto={situacao === "aberto"}
                  confirmado={parcialConfirmada}
                  onConfirmado={setParcialConfirmada}
                  avisos={avisosDaFolha}
                  desabilitado={desabilitado}
                />
              )
            : undefined
        }
        validar={() => {
          if (!folhaMensal) return "";
          if (situacao === "futuro") return "O mês ainda não começou.";
          if (situacao === "aberto" && !parcialConfirmada) {
            return "Confirme a geração da folha parcial.";
          }
          return "";
        }}
        onConcluido={() =>
          avisarSucesso(
            tipoPdf === "folha" ? "Folha baixada." : "Relatório baixado.",
            tipoPdf !== "folha"
              ? "O PDF leva o resumo e o detalhamento das faltas da turma de origem."
              : folhaMensal && alcance === "todas" && semChamada.current.length > 0
                ? `Sem chamada no mês, ficaram de fora: ${semChamada.current.join(", ")}.`
                : "A frequência do período sai em A4 paisagem.",
          )
        }
      />
      {estadoPlanilha?.podeEnviar && grade.dias.length > 0 ? (
        <DialogoEnvio
          aberto={envioAberto}
          onAbrir={setEnvioAberto}
          turmaOriginalId={turmaEfetiva}
          rotulo={rotuloDe(turmaEfetiva)}
          de={grade.dias[0] ?? hoje}
          ate={grade.dias[grade.dias.length - 1] ?? hoje}
          modoCompleto={estadoPlanilha.modo === "completo"}
          aoConcluir={() => void recarregarPlanilha()}
        />
      ) : null}
    </Box>
  );
}

/** Texto compacto das aulas de uma ocorrência, usado na linha expandida. */
function textoAulasDaOcorrencia(ocorrencia: OcorrenciaGrade): string {
  const previstas = ocorrencia.aulasPrevistas;
  const faltadas = ocorrencia.aulasFaltadas;
  if (previstas === null) return "Aulas não informadas";
  if (faltadas === previstas) return `Todas as aulas (${previstas})`;
  if (faltadas > previstas) {
    return `${faltadas} aulas (${previstas} previstas, inclui aula fora da grade)`;
  }
  const base = `${faltadas} de ${previstas}`;
  const rotulos =
    ocorrencia.aulasFaltadasRotulos.length > 0
      ? `: ${ocorrencia.aulasFaltadasRotulos.join("; ")}`
      : "";
  const referencia = ocorrencia.referenciaAulas === "grade_atual" ? " (grade atual)" : "";
  return `${base}${rotulos}${referencia}`;
}

/** Texto compacto da justificativa de uma ocorrência. */
function textoJustificativaDaOcorrencia(ocorrencia: OcorrenciaGrade): string {
  const rotulos = ocorrencia.justificativas.join(", ");
  if (ocorrencia.marca === "FJ") {
    return rotulos ? `Justificativa: ${rotulos}` : "Justificativa não detalhada";
  }
  if (rotulos) return `Justificativa em parte das aulas: ${rotulos}`;
  return "Sem justificativa";
}

interface DetalheFaltasProps {
  faltas: number;
  justificadas: number;
  parciais: number;
  diasComRegistro: number;
  ocorrencias: OcorrenciaGrade[];
}

/** Resumo e ocorrências de um aluno, abertos abaixo da linha da Grade. */
function DetalheFaltas({
  faltas,
  justificadas,
  parciais,
  diasComRegistro,
  ocorrencias,
}: DetalheFaltasProps) {
  return (
    <Stack spacing={1.5}>
      <Typography variant="body2">
        No período: {faltas} F, {justificadas} FJ e {parciais} S em {diasComRegistro}{" "}
        {diasComRegistro === 1 ? "dia com registro" : "dias com registro"}.
      </Typography>
      {ocorrencias.length === 0 ? (
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          Sem faltas no período.
        </Typography>
      ) : (
        <Stack component="ul" spacing={1} sx={{ listStyle: "none", m: 0, p: 0 }}>
          {ocorrencias.map((ocorrencia) => (
            <Box
              component="li"
              key={ocorrencia.dia}
              sx={{ display: "flex", flexWrap: "wrap", gap: 1, alignItems: "baseline" }}
            >
              <Box
                component="span"
                sx={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 0.5,
                  border: 1,
                  borderRadius: 1,
                  px: 0.75,
                  py: 0.25,
                  fontSize: 11,
                  fontWeight: 500,
                  fontVariantNumeric: "tabular-nums",
                  ...(ocorrencia.marca === "F"
                    ? {
                        borderColor: "falta.main",
                        bgcolor: "falta.fraco",
                        color: "falta.texto",
                      }
                    : ocorrencia.marca === "FJ"
                      ? {
                          borderColor: "justificada.main",
                          bgcolor: "justificada.fraco",
                          color: "justificada.texto",
                        }
                      : { borderColor: "falta.main", color: "falta.texto" }),
                }}
              >
                <Box component="span">{rotuloData(ocorrencia.dia)}</Box>
                <Box component="strong">{ocorrencia.marca}</Box>
              </Box>
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                {textoAulasDaOcorrencia(ocorrencia)}
              </Typography>
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                {textoJustificativaDaOcorrencia(ocorrencia)}
              </Typography>
            </Box>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

/** Verdadeiro quando o dia pertence a um período dentro de um único mês. */
function mesmoMes(dia: string, dias: string[]): boolean {
  const primeiro = dias[0];
  const ultimo = dias[dias.length - 1];
  if (!primeiro || !ultimo) return true;
  return primeiro.slice(0, 7) === ultimo.slice(0, 7) && primeiro.slice(0, 7) === dia.slice(0, 7);
}
