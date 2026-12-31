"use client";

// Mantém os painéis de Gestão montados sob a seleção da gaveta.
import { useEffect, useState } from "react";
import Box from "@mui/material/Box";
import type {
  Aluno,
  Configuracoes,
  JustificativaConfigurada,
  LiberadorConfigurado,
  Serie,
  Turma,
} from "@/domain/frequencia";
import { PaineisVisitados } from "@/components/gestao/paineis-visitados";
import { COLUNA_DA_TELA, LayoutConteudo } from "@/components/layout/layout-conteudo";
import { type DestinoGestao, type DestinoConfiguracoes } from "@/components/gestao/destinos-gestao";
import AbaSeries from "@/components/gestao/abas/aba-series";
import AbaTurmas from "@/components/gestao/abas/aba-turmas";
import AbaAlunos from "@/components/gestao/abas/aba-alunos";
import AbaEquipe from "@/components/gestao/abas/aba-equipe";
import AbaDiretores from "@/components/gestao/abas/aba-diretores";
import AbaConfiguracoes from "@/components/gestao/abas/aba-configuracoes";
import { useAvisosDaSessao } from "@/lib/avisos";
import { useAtualizacaoTela } from "@/components/atualizacao/contexto-atualizacao";

interface Props {
  destino: DestinoGestao;
  destinoConfiguracoes: DestinoConfiguracoes;
  planilhaInicial?: "FREQUENCIA" | "SAIDAS" | "PARCIAL";
  usuarioId: string;
  series: Serie[];
  turmas: Turma[];
  alunos: Aluno[];
  configuracoes: Configuracoes;
  justificativas: JustificativaConfigurada[];
  liberadores: LiberadorConfigurado[];
  diaCorrente: string;
  onSeriesMudaram: () => Promise<void>;
  onTurmasMudaram: () => Promise<void>;
  onAlunosMudaram: () => Promise<void>;
  onConfiguracoesMudaram: (configuracoes: Configuracoes) => void;
  onJustificativasMudaram: () => Promise<void>;
  onLiberadoresMudaram: () => Promise<void>;
  onHorariosMudaram: () => Promise<void> | void;
  onPendenciaHorarios?: (pendente: boolean) => void;
  onPendenciaConfiguracoes?: (pendente: boolean) => void;
  onAbrirSaidas?: () => void;
  onAbrirParcial?: () => void;
}

export default function VistaGestao({
  destino,
  destinoConfiguracoes,
  planilhaInicial,
  usuarioId,
  series,
  turmas,
  alunos,
  configuracoes,
  justificativas,
  liberadores,
  diaCorrente,
  onSeriesMudaram,
  onTurmasMudaram,
  onAlunosMudaram,
  onConfiguracoesMudaram,
  onJustificativasMudaram,
  onLiberadoresMudaram,
  onHorariosMudaram,
  onPendenciaHorarios,
  onPendenciaConfiguracoes,
  onAbrirSaidas,
  onAbrirParcial,
}: Props) {
  const { avisarInfo } = useAvisosDaSessao();
  const [atualizacao, setAtualizacao] = useState(0);
  const [horariosPendentes, setHorariosPendentes] = useState(false);
  const [configPendente, setConfigPendente] = useState(false);
  useEffect(() => {
    onPendenciaHorarios?.(horariosPendentes);
  }, [horariosPendentes, onPendenciaHorarios]);

  useEffect(() => {
    onPendenciaConfiguracoes?.(configPendente);
  }, [configPendente, onPendenciaConfiguracoes]);

  useAtualizacaoTela("gestao", async () => {
    if (horariosPendentes || configPendente) {
      avisarInfo("Salve ou descarte as alterações antes de atualizar.");
      return;
    }
    await Promise.all([
      onTurmasMudaram(),
      onAlunosMudaram(),
      onJustificativasMudaram(),
      onLiberadoresMudaram(),
    ]);
    setAtualizacao((valor) => valor + 1);
  });

  const cadastros = [
    {
      valor: "series" as const,
      conteudo: <AbaSeries series={series} onMudanca={onSeriesMudaram} />,
    },
    {
      valor: "turmas" as const,
      conteudo: (
        <AbaTurmas
          series={series}
          turmas={turmas}
          onMudanca={onTurmasMudaram}
          onOrdenacao={onAlunosMudaram}
        />
      ),
    },
    {
      valor: "alunos" as const,
      conteudo: <AbaAlunos turmas={turmas} alunos={alunos} onMudanca={onAlunosMudaram} />,
    },
    {
      valor: "equipe" as const,
      conteudo: (
        <AbaEquipe usuarioId={usuarioId} onMudanca={onTurmasMudaram} atualizacao={atualizacao} />
      ),
    },
    {
      valor: "diretores" as const,
      conteudo: (
        <AbaDiretores turmas={turmas} diaCorrente={diaCorrente} atualizacao={atualizacao} />
      ),
    },
  ].map(({ valor, conteudo }) => ({
    valor,
    conteudo: <LayoutConteudo sobBarra>{conteudo}</LayoutConteudo>,
  }));
  const itens = [
    ...cadastros,
    {
      // Configurações cuida das próprias margens por causa da barra de salvar.
      valor: "configuracoes" as const,
      conteudo: (
        <AbaConfiguracoes
          destino={destinoConfiguracoes}
          planilhaInicial={planilhaInicial}
          configuracoes={configuracoes}
          series={series}
          justificativas={justificativas}
          liberadores={liberadores}
          turmas={turmas}
          diaCorrente={diaCorrente}
          atualizacao={atualizacao}
          onMudanca={onConfiguracoesMudaram}
          onJustificativasMudaram={onJustificativasMudaram}
          onLiberadoresMudaram={onLiberadoresMudaram}
          onHorariosMudaram={onHorariosMudaram}
          onPendenciaHorarios={setHorariosPendentes}
          onPendenciaConfiguracoes={setConfigPendente}
          onAbrirSaidas={onAbrirSaidas}
          onAbrirParcial={onAbrirParcial}
        />
      ),
    },
  ];

  return (
    <Box component="section" aria-label="Gestão da escola" sx={COLUNA_DA_TELA}>
      <PaineisVisitados ativo={destino} itens={itens} />
    </Box>
  );
}
