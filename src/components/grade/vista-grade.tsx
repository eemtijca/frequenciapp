"use client";

// Grade de frequência por turma de origem: filtros, a infrequência do período, a tabela e Exportar.
import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import Box from "@mui/material/Box";
import { ExportarGrade } from "@/components/grade/exportar-grade";
import {
  LegendaDaGrade,
  TabelaDaGrade,
  type LinhaDaTabela,
} from "@/components/grade/tabela-da-grade";
import { EstadoVazio } from "@/components/layout/estado-vazio";
import { useLeituraDaVisao } from "@/components/layout/quadro-das-visoes";
import { DialogoAluno, type AlunoNaJanela } from "@/components/relatorios/dialogo-aluno";
import { BarraBusca } from "@/components/ui/mui/barra-busca";
import { Campo } from "@/components/ui/mui/campo";
import { Cartao, CartaoCabecalho } from "@/components/ui/mui/cartao";
import { Selecionar } from "@/components/ui/mui/selecionar";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { AlertaCompacto } from "@/components/ui/mui/tela-estado";
import { EsperaDoConteudo } from "@/components/ui/mui/texto-de-carregamento";
import { SeletorPeriodo } from "@/components/ui/seletor-periodo";
import {
  bloqueioDoPeriodo,
  feriadoNaData,
  type Feriado,
  type PeriodoLetivo,
} from "@/domain/calendario-letivo";
import {
  classificarDiaDoAluno,
  diaDaSemanaIso,
  diasDoMes,
  diasDoPeriodo,
  JUSTIFICATIVAS_PADRAO,
  montarGrade,
  normalizar,
  type Aluno,
  type Frequencia,
  type Justificativa,
  type ModoPeriodo,
  type ResumoAcumulado,
  type Turma,
} from "@/domain/frequencia";
import { numerarAlunos } from "@/domain/numeracao-alunos";
import { indexarPorDia } from "@/domain/relatorios";
import { contar, rotuloTaxa } from "@/domain/texto";
import { useFrequencias } from "@/lib/use-frequencias";
import { cor, espaco, sombraSoNoClaro, tipo } from "@/theme/sistema";

interface Props {
  alunos: Aluno[];
  /** Chamadas de `mes`; nulo até a primeira leitura dele. */
  frequencias: Frequencia[] | null;
  erro?: string | null;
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

const MODOS: { valor: ModoPeriodo; rotulo: string }[] = [
  { valor: "mes", rotulo: "Um mês" },
  { valor: "semana", rotulo: "Uma semana de aula" },
  { valor: "dia", rotulo: "Um dia" },
  { valor: "periodo", rotulo: "Período personalizado" },
];

const SEM_FERIADOS: Feriado[] = [];
const SEM_PERIODOS: PeriodoLetivo[] = [];

function Aviso({ children }: { children: ReactNode }) {
  return (
    <Box
      component="p"
      sx={{
        m: 0,
        px: espaco.lg,
        py: "40px",
        textAlign: "center",
        ...tipo.corpoMedio,
        color: cor.naSuperficieVariante,
      }}
    >
      {children}
    </Box>
  );
}

export default function VistaGrade({
  alunos,
  frequencias,
  erro,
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
  feriados = SEM_FERIADOS,
  periodosLetivos = SEM_PERIODOS,
}: Props) {
  const [turmaId, setTurmaId] = useState("");
  const [modo, setModo] = useState<ModoPeriodo>("mes");
  const [diaBase, setDiaBase] = useState(hoje);
  const [diaFim, setDiaFim] = useState(hoje);
  const [busca, setBusca] = useState("");
  const [escolhido, setEscolhido] = useState<AlunoNaJanela | null>(null);

  const emOrdem = useMemo(
    () => [...origens].sort((a, b) => a.rotulo.localeCompare(b.rotulo, "pt-BR")),
    [origens],
  );
  const ativosPorTurma = useMemo(() => {
    const mapa = new Map<string, Aluno[]>();
    for (const aluno of alunos) {
      if (!aluno.ativo) continue;
      mapa.set(aluno.turmaOriginalId, [...(mapa.get(aluno.turmaOriginalId) ?? []), aluno]);
    }
    return mapa;
  }, [alunos]);
  const comAlunos = useMemo(
    () => emOrdem.filter(({ id }) => ativosPorTurma.has(id)),
    [emOrdem, ativosPorTurma],
  );
  const turma = comAlunos.find(({ id }) => id === turmaId) ?? comAlunos[0];

  const noMes = modo === "mes";
  const dias = useMemo(
    () => (noMes ? diasDoMes(mes) : diasDoPeriodo(modo, diaBase, diaFim)),
    [noMes, modo, mes, diaBase, diaFim],
  );
  // O mês é o que o aplicativo já lê; os outros períodos são lidos aqui.
  const leitura = useFrequencias({
    ativo: aberto && !noMes,
    consultas: [`de=${dias[0]}&ate=${dias.at(-1)}`],
    versao: versao + atualizacao,
  });
  const falha = noMes
    ? !frequencias && erro
      ? { variante: "erro_interno" as const, mensagem: erro }
      : null
    : leitura.falha;
  // A releitura que falha esconde os números antigos: eles não saem na tela nem no arquivo.
  const doPeriodo = falha ? null : noMes ? frequencias : leitura.frequencias;
  const carregando = doPeriodo === null && !falha;
  useLeituraDaVisao(aberto && carregando);

  const horarios = useMemo(() => origens.flatMap((origem) => origem.horarios), [origens]);
  const linhas = useMemo<LinhaDaTabela[]>(() => {
    const grade = montarGrade(
      ativosPorTurma.get(turma?.id ?? "") ?? [],
      doPeriodo ?? [],
      dias,
      horarios,
    );
    const numeros = numerarAlunos(grade.linhas.map(({ aluno }) => aluno.id));
    const porDia = indexarPorDia(doPeriodo ?? []);
    const rotulos = new Map(origens.map(({ id, rotulo }) => [id, rotulo]));
    const historico = new Map(
      resumo?.porAluno.map((item) => [item.alunoId, item.faltas + item.faltasJustificadas]),
    );
    return grade.linhas.map((linha) => {
      const { aluno, marcas } = linha;
      const parciaisPorDia: LinhaDaTabela["parciaisPorDia"] = {};
      for (const dia of dias) {
        if (marcas[dia] !== "S") continue;
        const { aulasFaltadas, aulasPrevistas } = classificarDiaDoAluno(
          aluno,
          dia,
          porDia.get(dia) ?? [],
          horarios,
        );
        if (aulasPrevistas) parciaisPorDia[dia] = [aulasFaltadas, aulasPrevistas];
      }
      return {
        ...linha,
        numero: numeros.get(aluno.id) ?? "",
        turmaAtual:
          aluno.turmaId === aluno.turmaOriginalId ? undefined : rotulos.get(aluno.turmaId),
        parciaisPorDia,
        historico: historico.get(aluno.id) ?? 0,
      };
    });
  }, [ativosPorTurma, turma, doPeriodo, dias, horarios, origens, resumo]);

  // Só dia de aula vira coluna, mais o sábado ou o feriado que teve chamada.
  const colunas = useMemo(
    () =>
      dias.filter(
        (dia) =>
          (diaDaSemanaIso(dia) < 6 &&
            !feriadoNaData(feriados, dia) &&
            !bloqueioDoPeriodo(periodosLetivos, dia)) ||
          linhas.some(({ marcas }) => marcas[dia]),
      ),
    [dias, feriados, periodosLetivos, linhas],
  );

  const termo = useDeferredValue(normalizar(busca));
  const visiveis = useMemo(
    () => linhas.filter(({ aluno }) => normalizar(aluno.nome).includes(termo)),
    [linhas, termo],
  );

  const faltas = linhas.reduce((soma, linha) => soma + linha.faltas + linha.justificadas, 0);
  const registros = linhas.reduce((soma, linha) => soma + linha.frequencias, 0);
  const nomeDoPeriodo = noMes ? "mês" : "período";

  if (!turma) {
    return (
      <section aria-label="Grade de frequência">
        <EstadoVazio
          icone={<Simbolo nome="table_view" />}
          titulo="Sem alunos ativos"
          descricao="Quando houver alunos nas suas turmas, a consulta aparece aqui."
        />
      </section>
    );
  }

  const seletorDeDia = (
    id: string,
    valor: string,
    onValor: (dia: string) => void,
    nome: string,
  ) => (
    <SeletorPeriodo
      id={id}
      modo="dia"
      valor={valor}
      max={hoje}
      rotuloAcessivel={nome}
      onValor={onValor}
    />
  );

  return (
    <Box
      component="section"
      aria-label="Grade de frequência"
      sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: espaco.lg }}
    >
      <Box
        role="group"
        aria-label="Turma e período"
        sx={{
          display: "grid",
          alignItems: "end",
          gridTemplateColumns: {
            xs: "repeat(2, minmax(0, 1fr))",
            lg: `repeat(${modo === "periodo" ? 5 : 4}, minmax(0, 1fr))`,
          },
          gap: { xs: "10px", sm: espaco.md },
        }}
      >
        <Selecionar
          ariaLabel="Turma de origem da grade"
          valor={turma.id}
          onValor={setTurmaId}
          truncarRotuloSelecionado
          quebrarRotulosDasOpcoes
          opcoes={comAlunos.map(({ id, rotulo }) => ({ valor: id, rotulo }))}
        />
        <Selecionar
          id="grade-modo"
          ariaLabel="Período da consulta"
          valor={modo}
          onValor={(valor) => setModo(MODOS.find((item) => item.valor === valor)?.valor ?? "mes")}
          truncarRotuloSelecionado
          quebrarRotulosDasOpcoes
          opcoes={MODOS}
        />
        {noMes ? (
          <SeletorPeriodo
            id="mes-grade"
            modo="mes"
            valor={mes}
            max={mesCorrente}
            rotuloAcessivel="Mês da consulta"
            onValor={onMes}
          />
        ) : modo === "periodo" ? (
          <>
            <Campo id="grade-dia" rotulo="De">
              {seletorDeDia("grade-dia", diaBase, setDiaBase, "De")}
            </Campo>
            <Campo id="grade-dia-fim" rotulo="Até">
              {seletorDeDia("grade-dia-fim", diaFim, setDiaFim, "Até")}
            </Campo>
          </>
        ) : (
          seletorDeDia(
            "grade-dia",
            diaBase,
            setDiaBase,
            modo === "semana" ? "Data da semana" : "Data",
          )
        )}
        <BarraBusca
          id="busca-grade"
          valor={busca}
          onValor={setBusca}
          placeholder="Buscar aluno"
          sx={{ gridColumn: { xs: modo === "periodo" ? "1 / -1" : "auto", lg: "auto" } }}
        />
      </Box>

      {falha && (
        <AlertaCompacto variante={falha.variante} descricao={falha.mensagem} tamanho="linha" />
      )}

      {(doPeriodo || carregando) && (
        <Cartao sx={{ p: 0, ...sombraSoNoClaro }}>
          <CartaoCabecalho
            titulo={
              carregando
                ? "Buscando o período"
                : registros > 0
                  ? `${rotuloTaxa(faltas / registros)} de infrequência`
                  : `Sem chamada no ${nomeDoPeriodo}`
            }
            detalhe={`${registros > 0 ? `${contar(faltas, "falta")} no ${nomeDoPeriodo}, ` : ""}${contar(linhas.length, "aluno")}`}
          >
            <ExportarGrade
              turma={turma}
              turmas={emOrdem}
              alunos={alunos}
              frequencias={doPeriodo ?? []}
              mes={noMes ? mes : undefined}
              dias={dias}
              linhas={linhas}
              hoje={hoje}
              feriados={feriados}
              periodosLetivos={periodosLetivos}
              podeEnviarParaPlanilha={podeEnviarParaPlanilha}
              disabled={doPeriodo === null}
            />
          </CartaoCabecalho>
          {carregando ? (
            <EsperaDoConteudo texto="Buscando o período..." />
          ) : visiveis.length === 0 ? (
            <Aviso>Nenhum aluno encontrado para esta busca.</Aviso>
          ) : colunas.length === 0 ? (
            <Aviso>Nenhum dia letivo no {nomeDoPeriodo}.</Aviso>
          ) : (
            <>
              <TabelaDaGrade
                legenda={`Frequência dos alunos da turma original ${turma.rotulo} no período`}
                dias={colunas}
                linhas={visiveis}
                hoje={hoje}
                chave={`${turma.id}|${colunas[0]}|${colunas.at(-1)}`}
                visivel={aberto}
                onAbrir={({ aluno, numero }) =>
                  setEscolhido({ aluno, descricao: `${turma.rotulo}, número ${Number(numero)}` })
                }
              />
              <LegendaDaGrade />
            </>
          )}
        </Cartao>
      )}

      <DialogoAluno
        escolhido={doPeriodo && escolhido}
        dias={dias}
        mes={noMes ? mes : undefined}
        frequencias={doPeriodo ?? []}
        horarios={horarios}
        justificativas={justificativas}
        resumo={resumo}
        onFechar={() => setEscolhido(null)}
      />
    </Box>
  );
}
