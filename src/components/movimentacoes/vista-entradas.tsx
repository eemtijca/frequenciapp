"use client";

// Registro e consulta de chegadas atrasadas com envio revisado para aba própria.
import { useMemo, useState, type FormEvent } from "react";
import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { useLeituraDaVisao } from "@/components/layout/quadro-das-visoes";
import type {
  Aluno,
  Turma,
  LiberadorConfigurado,
  JustificativaConfigurada,
} from "@/domain/frequencia";
import {
  horaNoFuso,
  rotuloData,
  MOMENTOS_SAIDA,
  partesDoMotivo,
  rotuloMomento,
} from "@/domain/frequencia";
import type { EntradaAtrasada } from "@/domain/entradas";
import { pedir, corpoJson, ErroApi } from "@/lib/api-cliente";
import { useAcoesPorChave } from "@/lib/use-acao-unica";
import { useAvisosDaSessao } from "@/lib/avisos";

import { FormularioPadrao } from "@/components/layout/formulario-padrao";
import { AlertaCompacto } from "@/components/ui/mui/tela-estado";
import { Botao, BotaoIcone } from "@/components/ui/mui/botao";
import { DialogoConfirmacao } from "@/components/ui/mui/dialogo-confirmacao";
import { CamposMovimentacao } from "@/components/movimentacoes/campos-movimentacao";
import { VistaResumoMovimentacoes } from "@/components/movimentacoes/resumo-semana-movimentacoes";
import { ListaDados } from "@/components/ui/mui/lista-dados";
import { HistoricoDiarioMovimentacoes } from "@/components/movimentacoes/historico-diario-movimentacoes";
import { useHistoricoDiario } from "@/components/movimentacoes/use-historico-movimentacoes";
import { useNavegacaoDoDia } from "@/lib/navegacao-do-dia";
import { useMinutoCorrente } from "@/lib/use-relogio";
import { Simbolo } from "../ui/mui/simbolo";
import { NavegacaoDia } from "@/components/ui/navegacao-periodo";

interface Props {
  diaCorrente: string;
  fuso: string;
  turmas: Turma[];
  alunos: Aluno[];
  liberadores: LiberadorConfigurado[];
  catalogoJustificativas: JustificativaConfigurada[];
  ativo?: boolean;
  atualizacao?: number;
}
const OPCOES_MOMENTO = MOMENTOS_SAIDA.map((item) => ({ valor: item.codigo, rotulo: item.rotulo }));

async function lerEntradas(url: string) {
  const { entradas } = await pedir<{ entradas: EntradaAtrasada[] }>(url);
  return entradas;
}

export default function VistaEntradas({
  diaCorrente,
  fuso,
  turmas,
  alunos,
  liberadores,
  catalogoJustificativas,
  ativo = true,
  atualizacao = 0,
}: Props) {
  const { avisarSucesso } = useAvisosDaSessao();
  const nav = useNavegacaoDoDia({
    diaCorrente,
    max: diaCorrente,
    domingoComoResumo: true,
  });
  const [calendarioAberto, setCalendarioAberto] = useState(false);
  const dia = nav.dia;
  const [turma, setTurma] = useState("");
  const [alunoId, setAlunoId] = useState("");
  const [horario, setHorario] = useState("");
  const minuto = useMinutoCorrente();
  const horarioInicial =
    minuto === null ? "" : horaNoFuso(new Date(minuto * 60_000).toISOString(), fuso);
  const horarioEfetivo = horario || horarioInicial;
  const [motivo, setMotivo] = useState("");
  const [momento, setMomento] = useState("");
  const [responsavelCodigo, setResponsavelCodigo] = useState("");
  const [formaJustificativa, setFormaJustificativa] = useState<"catalogo" | "texto">("catalogo");
  const [justificativa, setJustificativa] = useState("");
  const [observacao, setObservacao] = useState("");
  const [confirmacaoAberta, setConfirmacaoAberta] = useState(false);
  const [erro, setErro] = useState("");
  const [versao, setVersao] = useState(0);
  const [remover, setRemover] = useState<EntradaAtrasada | null>(null);
  /** No domingo, a lista dos registros antigos só abre a pedido, abaixo do resumo. */
  const [verDomingo, setVerDomingo] = useState(false);
  const diaDaLista = nav.domingo ?? dia;
  const [diaAnterior, setDiaAnterior] = useState(diaDaLista);
  if (diaAnterior !== diaDaLista) {
    setDiaAnterior(diaDaLista);
    setVerDomingo(false);
    setErro("");
  }
  const mostrarLista = !nav.resumo || verDomingo;
  const { leitura, reler } = useHistoricoDiario(
    mostrarLista
      ? `/api/entradas?de=${diaDaLista}&ate=${diaDaLista}${turma ? `&turmaId=${turma}` : ""}`
      : null,
    lerEntradas,
    atualizacao + versao,
    "Não foi possível carregar as entradas.",
  );
  const carregando = leitura.estado === "carregando";
  useLeituraDaVisao(ativo && !nav.resumo && carregando);
  const entradas = leitura.estado === "pronto" ? leitura.registros : [];

  const { chaveAtiva, executar: executarPorChave } = useAcoesPorChave();
  const executando = chaveAtiva !== null;
  const executar = (acao: () => Promise<void>) =>
    executarPorChave("entrada", async () => {
      setErro("");
      try {
        await acao();
      } catch (erro) {
        setRemover(null);
        setErro(
          erro instanceof ErroApi
            ? erro.message
            : "Não foi possível concluir a operação. Tente novamente.",
        );
      }
    });
  const opcoesResponsavel = useMemo(
    () =>
      liberadores
        .filter((item) => item.ativo)
        .map((item) => ({ valor: item.codigo, rotulo: item.rotulo })),
    [liberadores],
  );
  const opcoesJustificativa = useMemo(
    () =>
      catalogoJustificativas
        .filter((item) => item.ativo)
        .map((item) => ({
          valor: item.codigo,
          rotulo: `${item.codigo} · ${item.rotulo}`,
        })),
    [catalogoJustificativas],
  );
  const turmasPorId = useMemo(
    () => new Map(turmas.map((item) => [item.id, item.rotulo])),
    [turmas],
  );
  const opcoesTurma = useMemo(() => {
    const comAlunos = new Set(alunos.filter((aluno) => aluno.ativo).map((aluno) => aluno.turmaId));
    return [
      { valor: "todas", rotulo: "Todas as turmas" },
      ...turmas
        .filter((item) => comAlunos.has(item.id))
        .map((item) => ({ valor: item.id, rotulo: item.rotulo })),
    ];
  }, [alunos, turmas]);
  const opcoesAluno = useMemo(
    () =>
      alunos
        .filter(
          (item) =>
            item.ativo &&
            (!item.desistenteEm || item.desistenteEm > dia) &&
            (!turma || item.turmaId === turma),
        )
        .map((item) => ({
          valor: item.id,
          rotulo: `${item.nome} · ${turmasPorId.get(item.turmaId) ?? ""}`,
        })),
    [alunos, dia, turma, turmasPorId],
  );
  function validarEntrada(): boolean {
    if (!alunoId || !momento || !responsavelCodigo) {
      setErro("Escolha o aluno, o momento da entrada e o responsável.");
      return false;
    }
    if (formaJustificativa === "texto" && motivo.trim().length < 2) {
      setErro("Escreva a justificativa em poucas palavras.");
      return false;
    }
    if (formaJustificativa === "catalogo" && !justificativa) {
      setErro("Escolha o tipo de justificativa.");
      return false;
    }
    return true;
  }

  function abrirConfirmacao(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (executando) return;
    if (!validarEntrada()) return;
    setConfirmacaoAberta(true);
  }

  async function registrarEntrada() {
    if (executando) return;
    if (!validarEntrada()) {
      setConfirmacaoAberta(false);
      return;
    }
    setConfirmacaoAberta(false);
    await executar(async () => {
      await pedir("/api/entradas", {
        method: "POST",
        ...corpoJson({
          alunoId,
          dia,
          horario: horarioEfetivo,
          momento,
          responsavelRegistroCodigo: responsavelCodigo,
          ...(formaJustificativa === "texto"
            ? { motivo }
            : { justificativa, observacao: observacao || undefined }),
        }),
      });
      setAlunoId("");
      setMotivo("");
      setMomento("");
      setResponsavelCodigo("");
      setJustificativa("");
      setObservacao("");
      setFormaJustificativa("catalogo");
      setVersao((valor) => valor + 1);
      avisarSucesso("Entrada registrada.");
    });
  }

  const alunoConfirmacao = alunos.find((item) => item.id === alunoId);
  const justificativaConfirmacao =
    formaJustificativa === "texto"
      ? motivo.trim()
      : (catalogoJustificativas.find((item) => item.codigo === justificativa)?.rotulo ??
        justificativa);
  const responsavelConfirmacao =
    liberadores.find((item) => item.codigo === responsavelCodigo)?.rotulo ?? "";

  return (
    <Box
      sx={{ display: "flex", flexDirection: "column", gap: { xs: 1.5, sm: 2 }, pb: 3 }}
      component="section"
      aria-label="Entradas atrasadas"
    >
      <NavegacaoDia
        id="entrada-dia"
        nav={nav}
        max={diaCorrente}
        rotuloAcessivel="Data da entrada"
        disabled={executando}
        onAbertoChange={setCalendarioAberto}
      />
      {nav.resumo && nav.semana ? (
        <VistaResumoMovimentacoes
          tipo="entrada"
          turmas={turmas}
          alunos={alunos}
          dias={nav.semana}
          domingo={nav.domingo}
          versao={atualizacao}
          ativo={ativo}
          pausado={calendarioAberto}
          fuso={fuso}
          onAbrirDia={(proximo) => {
            setTurma("");
            setAlunoId("");
            nav.escolherDia(proximo);
          }}
          onVerDomingo={() => {
            setTurma("");
            setAlunoId("");
            setVerDomingo(true);
          }}
        />
      ) : null}
      {!nav.resumo && (
        <Paper
          component="form"
          variant="outlined"
          onSubmit={abrirConfirmacao}
          noValidate
          sx={{ p: 2, boxShadow: "none" }}
        >
          <Stack spacing={1} useFlexGap>
            <Typography component="h2" variant="h6" sx={{ fontWeight: 600 }}>
              Registrar entrada
            </Typography>
            <FormularioPadrao
              colunas={1}
              acoes={
                <Botao
                  variante="principal"
                  type="submit"
                  disabled={
                    !alunoId ||
                    !momento ||
                    !responsavelCodigo ||
                    carregando ||
                    opcoesResponsavel.length === 0 ||
                    (formaJustificativa === "catalogo" && !justificativa)
                  }
                  carregando={executando}
                  sx={{ width: { xs: "100%", sm: "auto" } }}
                >
                  Registrar entrada
                </Botao>
              }
            >
              <Stack spacing={1} useFlexGap>
                <CamposMovimentacao
                  tipo="entrada"
                  turma={turma}
                  alunoId={alunoId}
                  momento={momento}
                  horario={horarioEfetivo}
                  responsavel={responsavelCodigo}
                  forma={formaJustificativa}
                  texto={motivo}
                  justificativa={justificativa}
                  observacao={observacao}
                  opcoesTurma={opcoesTurma}
                  opcoesAluno={opcoesAluno}
                  opcoesMomento={OPCOES_MOMENTO}
                  opcoesJustificativa={opcoesJustificativa}
                  opcoesResponsavel={opcoesResponsavel}
                  fuso={fuso}
                  enviando={executando}
                  textoObrigatorio
                  mostrarObservacao
                  responsavelDepois
                  descricaoResponsavel={
                    opcoesResponsavel.length === 0
                      ? "Nenhum responsável cadastrado. Cadastre em Gestão, Configurações."
                      : undefined
                  }
                  onTurma={(valor) => {
                    setTurma(valor);
                    setErro("");
                    setAlunoId("");
                  }}
                  onAluno={setAlunoId}
                  onMomento={setMomento}
                  onHorario={setHorario}
                  onResponsavel={setResponsavelCodigo}
                  onForma={(valor) => {
                    setFormaJustificativa(valor);
                    setMotivo("");
                    setJustificativa("");
                    setObservacao("");
                  }}
                  onTexto={setMotivo}
                  onJustificativa={setJustificativa}
                  onObservacao={setObservacao}
                />
              </Stack>
            </FormularioPadrao>
          </Stack>
        </Paper>
      )}
      {erro && mostrarLista && (
        <AlertaCompacto variante="dados_invalidos" descricao={erro} tamanho="linha" />
      )}
      {mostrarLista && (
        <HistoricoDiarioMovimentacoes
          titulo={`Entradas em ${rotuloData(diaDaLista)}`}
          rotuloRegiao="Entradas registradas"
          carregando={carregando}
          falha={leitura.estado === "falha" ? leitura.falha : undefined}
          onTentarNovamente={reler}
          textoCarregando="Carregando entradas..."
          textoVazio="Nenhuma entrada registrada neste recorte."
          registros={entradas.map((entrada) => ({
            id: entrada.id,
            nome: entrada.nome,
            itens: [
              entrada.turmaRotulo,
              entrada.horario,
              entrada.momento ? rotuloMomento(entrada.momento) : "",
              ...partesDoMotivo(entrada.motivo),
            ],
            rodape: `Responsável pelo registro: ${entrada.responsavelRegistroNome ?? entrada.registradoPorNome}`,
            acao: (
              <BotaoIcone
                rotulo={`Remover entrada de ${entrada.nome}`}
                variante="texto"
                icone={<Simbolo nome="delete" />}
                sx={{ color: "falta.texto" }}
                disabled={executando}
                onClick={() => setRemover(entrada)}
              />
            ),
          }))}
        />
      )}
      {verDomingo && (
        <Botao
          variante="texto"
          onClick={() => {
            setVerDomingo(false);
            setErro("");
          }}
          sx={{ alignSelf: "start" }}
        >
          Voltar ao resumo
        </Botao>
      )}
      <DialogoConfirmacao
        aberto={confirmacaoAberta}
        onCancelar={() => setConfirmacaoAberta(false)}
        rotuloCancelar="Revisar"
        titulo="Registrar entrada?"
        descricao="Confira os dados antes de registrar. Depois de salvo, o lançamento aparece na lista do dia e nos relatórios."
        rotuloConfirmar="Registrar entrada"
        onConfirmar={() => void registrarEntrada()}
      >
        <ListaDados
          itens={[
            ["Aluno", alunoConfirmacao?.nome],
            ["Turma", turmasPorId.get(alunoConfirmacao?.turmaId ?? "")],
            ["Dia", rotuloData(dia)],
            ["Momento", momento && rotuloMomento(momento)],
            ["Horário", horarioEfetivo],
            ["Justificativa", justificativaConfirmacao],
            ["Observação", formaJustificativa === "catalogo" ? observacao.trim() : ""],
            ["Responsável", responsavelConfirmacao],
          ]}
        />
      </DialogoConfirmacao>
      <DialogoConfirmacao
        aberto={Boolean(remover)}
        titulo="Remover esta entrada?"
        descricao={`O registro de ${remover?.nome ?? "aluno"} será removido do aplicativo para correção. A chamada e as linhas já enviadas à planilha serão preservadas.`}
        onConfirmar={() => {
          if (!remover) return;
          const alvo = remover;
          void executar(async () => {
            await pedir(`/api/entradas/${alvo.id}`, { method: "DELETE" });
            setRemover(null);
            setVersao((valor) => valor + 1);
            avisarSucesso("Entrada removida.");
          });
        }}
        onCancelar={() => {
          if (!executando) setRemover(null);
        }}
        rotuloConfirmar="Remover entrada"
        destrutivo
        ocupado={executando}
      />
    </Box>
  );
}
