"use client";

// Chamada diária: a lista numerada começa com todos presentes e a barra fixa traz o próximo passo.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Box from "@mui/material/Box";
import { BarraSalvamento } from "@/components/chamada/barra-salvamento";
import { DialogoSalvarChamada } from "@/components/chamada/dialogo-salvar-chamada";
import { ListaAlunos, type AlunoDaChamada } from "@/components/chamada/lista-alunos";
import { VistaResumoSemana } from "@/components/chamada/resumo-semana";
import { ID_CAMPO_TURMA, SeletorTurmaChamada } from "@/components/chamada/seletor-turma-chamada";
import { LayoutConteudo } from "@/components/layout/layout-conteudo";
import { useLeituraDaVisao } from "@/components/layout/quadro-das-visoes";
import { Botao, BotaoIcone } from "@/components/ui/mui/botao";
import { DialogoConfirmacao } from "@/components/ui/mui/dialogo-confirmacao";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { AlertaCompacto, TelaEstado } from "@/components/ui/mui/tela-estado";
import { ESTILO_TEXTO_OCULTO } from "@/components/ui/mui/texto-de-carregamento";
import { SeletorPeriodo } from "@/components/ui/seletor-periodo";
import { bloqueioDoPeriodo, feriadoNaData } from "@/domain/calendario-letivo";
import {
  alunoDesistenteNoDia,
  dataNoFuso,
  diaDaSemanaIso,
  exibirOrigemNaChamada,
  horaNoFuso,
  horariosDaChamada,
  horarioVigente,
  nomeNaChamada,
  rotuloDiaCurto,
  rotuloDiaPorExtenso,
  rotuloDiaSemana,
  rotuloJustificativa,
  ultimoDiaDeChamada,
  type Aluno,
  type Configuracoes,
  type JustificativaConfigurada,
  type Turma,
} from "@/domain/frequencia";
import { numerarAlunos } from "@/domain/numeracao-alunos";
import { coberturaDoDia, proximaTurmaPendente } from "@/domain/relatorios";
import { temCapacidade, type Identidade } from "@/domain/usuarios";
import { useAvisosDaSessao } from "@/lib/avisos";
import { useNavegacaoDoDia } from "@/lib/navegacao-do-dia";
import { useChamadaDoDia } from "@/lib/use-chamada-do-dia";
import { useDiasSalvos, useMesDaChamada } from "@/lib/use-mes-da-chamada";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, tipo } from "@/theme/sistema";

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

interface Janela {
  tipo: "salvar" | "desbloquear" | "sabado" | "descartar";
  aberta: boolean;
  /** A chamada antiga precisa da confirmação de quem estava na turma. */
  historica: boolean;
  /** Lista que a pessoa revisou, quando o servidor precisa conferir se ela mudou. */
  lista: string[] | null;
}

const JANELA_FECHADA: Janela = { tipo: "salvar", aberta: false, historica: false, lista: null };

/** Nome curto para o botão, como "1º A". A série sem número mantém o rótulo inteiro. */
function nomeCurto(turma: Turma): string {
  const ordinal = /^\d+[ºª°]/.exec(turma.serieNome)?.[0];
  return ordinal ? `${ordinal} ${turma.nome}` : turma.rotulo;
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
  const { publicarAviso } = useAvisosDaSessao();
  const [turmaEscolhida, setTurmaEscolhida] = useState(alvo?.turmaId ?? "");
  // No domingo, a abertura é o resumo da semana encerrada. Um atalho abre sempre o dia pedido.
  const nav = useNavegacaoDoDia({
    diaCorrente,
    max: diaCorrente,
    diaInicial: alvo?.dia ?? null,
    domingoComoResumo: true,
  });
  const { dia } = nav;
  const [alvoAnterior, setAlvoAnterior] = useState(alvo);
  if (alvo !== alvoAnterior) {
    setAlvoAnterior(alvo);
    if (alvo) {
      setTurmaEscolhida(alvo.turmaId);
      nav.escolherDia(ultimoDiaDeChamada(alvo.dia));
    }
  }
  const turma = turmas.find((item) => item.id === turmaEscolhida) ?? turmas[0];
  const [calendarioAberto, setCalendarioAberto] = useState(false);
  const turmasDoResumo = useMemo(() => (turma ? [turma] : []), [turma]);

  const feriadoCadastrado = feriadoNaData(configuracoes.feriados, dia);
  const chamada = useChamadaDoDia({
    usuarioId: usuario.id,
    ativo,
    dia,
    turma: nav.resumo ? undefined : turma,
    nomeDoFeriado: feriadoCadastrado?.nome ?? "",
  });
  const { leitura, salva, faltas, sujo, liberada, problema, sabadoLiberado, envio } = chamada;
  const versao = `${versaoFrequencias}|${chamada.versao}`;
  const { acumuladoPorAluno, alertasPorAluno } = useMesDaChamada(
    dia.slice(0, 7),
    versao,
    configuracoes.feriados,
  );
  const { dias: diasSalvos, onMesVisivel } = useDiasSalvos(turma?.id, versao);
  useLeituraDaVisao(ativo && chamada.carregando);
  useEffect(() => {
    onPendencia(sujo ? ["chamada"] : []);
  }, [sujo, onPendencia]);

  // Nenhuma decisão aberta sobrevive à troca de turma, de dia ou de tela, nem a uma releitura.
  const [janela, setJanela] = useState(JANELA_FECHADA);
  useEffect(() => () => setJanela(JANELA_FECHADA), [ativo, dia, turma?.id, chamada.carregando]);
  const botaoPrincipal = useRef<HTMLButtonElement>(null);
  const abrir = (tipo: Janela["tipo"], extra?: Partial<Janela>) =>
    setJanela({ ...JANELA_FECHADA, tipo, aberta: true, ...extra });
  const fechar = () => setJanela((atual) => ({ ...atual, aberta: false }));

  const aulas = useMemo(
    () => (turma ? horariosDaChamada(turma.horarios, dia, sabadoLiberado) : []),
    [turma, dia, sabadoLiberado],
  );
  // O retrato das aulas gravado na chamada vale mais que a grade, que pode ter mudado depois.
  const totalAulas = salva?.aulas?.length || aulas.length;

  // Dia novo: a relação atual da turma. Dia salvo: quem estava na chamada, mesmo que tenha
  // mudado de turma depois; hoje também recebe quem entrou.
  const alunosDaChamada = useMemo<AlunoDaChamada[]>(() => {
    if (!turma) return [];
    const naLista = salva?.alunos && new Set(salva.alunos);
    const lista = alunos
      .filter(
        (aluno) =>
          naLista?.has(aluno.id) ||
          ((!naLista || dia === diaCorrente) && aluno.ativo && aluno.turmaId === turma.id),
      )
      .sort((a, b) => a.ordem - b.ordem || a.nome.localeCompare(b.nome, "pt-BR"));
    const numeros = numerarAlunos(lista.map((aluno) => aluno.id));
    const mostrarOrigem = exibirOrigemNaChamada(configuracoes, turma);
    return lista.map((aluno) => {
      const desistente = alunoDesistenteNoDia(aluno, dia);
      // A falta anterior ao registro da desistência fica gravada, mas não vale mais.
      const falta = desistente ? undefined : faltas.get(aluno.id);
      const codigo = falta?.justificativa;
      const aulasPerdidas = falta?.horarios.length ?? 0;
      return {
        id: aluno.id,
        numero: numeros.get(aluno.id) ?? "",
        nome: nomeNaChamada(aluno.nome),
        origem:
          mostrarOrigem && aluno.turmaOriginalId !== turma.id
            ? turmas.find((item) => item.id === aluno.turmaOriginalId)?.rotulo
            : undefined,
        desistente,
        falta,
        parte: falta && aulasPerdidas < totalAulas ? `${aulasPerdidas} de ${totalAulas} aulas` : "",
        motivo: codigo
          ? [rotuloJustificativa(codigo, catalogoJustificativas) || codigo, falta.observacao]
              .filter(Boolean)
              .join(": ")
          : "",
      };
    });
  }, [
    turma,
    turmas,
    alunos,
    salva,
    faltas,
    totalAulas,
    dia,
    diaCorrente,
    configuracoes,
    catalogoJustificativas,
  ]);

  const cobertura = useMemo(
    () =>
      leitura &&
      coberturaDoDia(
        turmas,
        alunos.filter((aluno) => !alunoDesistenteNoDia(aluno, dia)),
        leitura.frequencias,
      ),
    [turmas, alunos, dia, leitura],
  );

  const titulo = (
    <Box component="h1" tabIndex={-1} sx={ESTILO_TEXTO_OCULTO}>
      Chamada
    </Box>
  );
  const administra = temCapacidade(usuario.papel, "administrar");

  if (!turma) {
    return (
      <LayoutConteudo largura="leitura">
        <Box component="section" aria-label="Fazer chamada">
          {titulo}
          <TelaEstado
            incorporado
            variante="indisponivel"
            titulo="Nenhuma turma cadastrada"
            descricao={
              administra
                ? "Cadastre séries, turmas e alunos na área de Gestão para começar."
                : "Peça à administração para cadastrar as turmas e os alunos da escola."
            }
            acao={
              administra && onAbrirGestao
                ? { rotulo: "Ir para a Gestão", onClick: onAbrirGestao }
                : undefined
            }
          />
        </Box>
      </LayoutConteudo>
    );
  }

  const participantes = alunosDaChamada.filter((aluno) => !aluno.desistente);
  const ausentes = participantes.filter((aluno) => aluno.falta);
  const contagem = {
    todos: participantes.length,
    faltas: ausentes.length,
    justificadas: ausentes.filter((aluno) => aluno.motivo).length,
    presentes: participantes.length - ausentes.length,
    parciais: ausentes.filter((aluno) => aluno.parte).length,
  };

  const feriado = leitura?.feriado === undefined ? feriadoCadastrado : leitura.feriado;
  const foraDoPeriodo = bloqueioDoPeriodo(configuracoes.periodosLetivos, dia);
  // O que impede a chamada. O fim do período não barra a correção de uma chamada já salva.
  const impedimento = feriado ? `Feriado: ${feriado.nome}` : salva ? null : foraDoPeriodo;
  // Todo sábado começa bloqueado, mesmo com aula na grade; a chamada salva já nasceu liberada.
  const sabadoBloqueado =
    leitura !== null && diaDaSemanaIso(dia) === 6 && !sabadoLiberado && !impedimento;
  const temAulas = turma.horarios.some((aula) => aula.ativo && horarioVigente(aula, dia));
  const corrigindo = salva !== null && liberada;
  const bloqueado =
    !leitura ||
    envio === "salvando" ||
    Boolean(problema?.conflito) ||
    Boolean(impedimento) ||
    sabadoBloqueado ||
    (salva !== null && !liberada);

  function descreverSituacao(): string {
    if (problema?.conflito) return salva ? "Salva em outro aparelho" : "Justificativas alteradas";
    if (envio === "salvando") return "Salvando...";
    if (problema) return leitura ? "Falha ao salvar" : "Falha ao carregar";
    if (!leitura) return "Carregando...";
    if (impedimento) return impedimento;
    if (sujo) return "Alterações não salvas";
    if (corrigindo) return "Correção liberada";
    if (salva) {
      const data = dataNoFuso(salva.atualizadoEm, fuso);
      const hoje = data === diaCorrente.split("-").reverse().join("/");
      return `Salva ${hoje ? "" : `em ${data} `}às ${horaNoFuso(salva.atualizadoEm, fuso)}`;
    }
    if (sabadoBloqueado) return temAulas ? "Sábado bloqueado" : "Sábado sem aulas cadastradas";
    return contagem.todos === 0 ? "Sem alunos" : "Chamada não iniciada";
  }

  /** Só a primeira gravação de um dia passado precisa comprovar quem estava na turma. */
  async function abrirRevisao() {
    const antiga = !salva && dia < diaCorrente;
    const historica = antiga ? await chamada.conferirHistorico() : false;
    if (historica === undefined) return;
    abrir("salvar", { historica, lista: antiga ? alunosDaChamada.map((aluno) => aluno.id) : null });
  }

  async function salvar(motivo?: string) {
    fechar();
    const resultado = await chamada.salvar(janela.lista, motivo);
    if (resultado === "salva") await onFrequenciasMudaram(dia.slice(0, 7));
    if (resultado === "historica") abrir("salvar", { historica: true, lista: janela.lista });
  }

  const proxima =
    salva && cobertura && !feriado && !foraDoPeriodo
      ? proximaTurmaPendente(cobertura, turma.id)
      : null;

  /** A ação do momento. É sempre o mesmo botão, para o foco continuar nele. */
  function acaoPrincipal(): {
    rotulo: string;
    acao: () => void;
    indisponivel?: boolean;
    icone?: ReactNode;
  } | null {
    if (problema?.conflito) {
      const rotulo = salva ? "Recarregar versão salva" : "Recarregar chamada";
      return { rotulo, acao: chamada.descartar };
    }
    if (problema && !leitura) return { rotulo: "Tentar novamente", acao: chamada.recarregar };
    if (impedimento) return null;
    if (sabadoBloqueado) {
      return temAulas ? { rotulo: "Desbloquear sábado letivo", acao: () => abrir("sabado") } : null;
    }
    if (salva && !liberada) {
      if (!proxima || sujo) return { rotulo: "Editar", acao: () => abrir("desbloquear") };
      return {
        rotulo: `Ir para a ${nomeCurto(proxima)}`,
        acao: () => {
          setTurmaEscolhida(proxima.id);
          // O foco no campo leva a tela ao começo da lista e anuncia a turma nova.
          document.getElementById(ID_CAMPO_TURMA)?.focus();
        },
        icone: <Simbolo nome="chevron_right" tamanho={20} />,
      };
    }
    return {
      rotulo: "Salvar chamada",
      acao: () => void abrirRevisao(),
      indisponivel: bloqueado || contagem.todos === 0 || (salva !== null && !sujo),
    };
  }
  const principal = acaoPrincipal();

  const textoDoDia = rotuloDiaCurto(dia, diaCorrente);
  const diaPorExtenso = rotuloDiaPorExtenso(dia);
  const confirmacoes = {
    desbloquear: {
      titulo: "Desbloquear a chamada?",
      descricao:
        "Ela está salva e bloqueada. Desbloqueie para corrigir uma marcação e salve de novo no fim.",
      rotuloConfirmar: "Desbloquear",
      onConfirmar: () => chamada.liberar(true),
    },
    sabado: {
      titulo: "Desbloquear sábado letivo?",
      descricao: `Deseja liberar a chamada de ${turma.rotulo} neste sábado letivo?`,
      rotuloConfirmar: "Desbloquear",
      onConfirmar: () => chamada.liberar(true),
    },
    descartar: {
      titulo: "Descartar as alterações?",
      descricao: "As marcações que não foram salvas serão perdidas.",
      rotuloConfirmar: "Descartar",
      rotuloCancelar: "Continuar marcando",
      destrutivo: true,
      onConfirmar: chamada.descartar,
    },
  };
  const { onConfirmar, ...confirmacao } =
    confirmacoes[janela.tipo === "salvar" ? "descartar" : janela.tipo];

  const ressalvaDoDia = nav.resumo
    ? null
    : feriado
      ? impedimento
      : (foraDoPeriodo ??
        (chamada.carregando
          ? "Conferindo as chamadas..."
          : !leitura && "Não foi possível conferir as chamadas."));

  return (
    <Box
      component="section"
      aria-label="Fazer chamada"
      sx={{
        display: "flex",
        flexDirection: "column",
        // Com poucos alunos, a barra continua no fim da tela.
        minHeight: {
          xs: `calc(100% - ${TOKENS_LAYOUT.barra.inferior}px / var(--zoom-tela, 1))`,
          lg: "100%",
        },
      }}
    >
      {titulo}
      <LayoutConteudo largura="gestao">
        <Box sx={{ display: "grid", gap: espaco.md, pb: "var(--altura-avisos, 0px)" }}>
          <Box
            onClickCapture={(evento) => {
              // Uma janela que já estava aberta quando o rascunho voltou continua respondendo.
              const naJanela = evento.target instanceof Element && evento.target.closest("dialog");
              if (!sujo || naJanela) return;
              evento.stopPropagation();
              publicarAviso({
                id: "chamada-trocar-sujo",
                severidade: "info",
                titulo: "Salve ou descarte as alterações para mudar a data ou a turma.",
              });
            }}
            sx={{
              display: "grid",
              gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
              gap: espaco.md,
              maxWidth: { md: 480 },
            }}
          >
            <Box
              component="h2"
              sx={
                turmas.length > 1
                  ? ESTILO_TEXTO_OCULTO
                  : { m: 0, alignSelf: "center", ...tipo.mancheteMedia }
              }
            >
              {turma.rotulo}
            </Box>
            {turmas.length > 1 && (
              <SeletorTurmaChamada
                turmas={turmas}
                turma={turma}
                descricao={[
                  nav.resumo
                    ? `Semana de ${nav.rotuloResumo}`
                    : // Hoje toma o lugar do dia da semana.
                      diaPorExtenso.replace(/^[^,]+/, dia === diaCorrente ? "Hoje" : "$&"),
                  ressalvaDoDia,
                ]
                  .filter(Boolean)
                  .join(". ")}
                cobertura={cobertura}
                semPrevisao={Boolean(feriado ?? foraDoPeriodo)}
                disabled={envio === "salvando"}
                onEscolher={setTurmaEscolhida}
              />
            )}
            <SeletorPeriodo
              id="dia-frequencia"
              modo="dia"
              valor={nav.resumo ? (nav.domingo ?? "") : dia}
              max={diaCorrente}
              calendarioSemanal
              disabled={envio === "salvando"}
              rotuloAcessivel={nav.resumo ? "Resumo da semana" : "Data da chamada"}
              rotulo={nav.resumo ? (nav.rotuloResumo ?? "") : dia.split("-").reverse().join("/")}
              texto={nav.resumo ? (nav.rotuloResumo ?? "") : textoDoDia}
              detalhe={nav.resumo ? undefined : rotuloDiaSemana(dia)}
              aoHoje={nav.voltarParaHoje}
              hojeAtivo={nav.hojeAtivo}
              onAbertoChange={setCalendarioAberto}
              onMesVisivel={onMesVisivel}
              salvos={{ dias: diasSalvos, legenda: `Chamada de ${nomeCurto(turma)} salva` }}
              onValor={nav.escolherDia}
            />
          </Box>

          {problema && (
            <AlertaCompacto
              variante={problema.variante}
              titulo={
                problema.conflito && salva ? "A chamada foi salva em outro aparelho" : undefined
              }
              descricao={problema.texto}
              tamanho="linha"
            />
          )}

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
              versao={versaoFrequencias + chamada.versao}
              contexto="chamada"
              ativo={ativo}
              pausado={calendarioAberto}
              viewId="chamada"
              fuso={fuso}
              onAbrirDia={nav.escolherDia}
            />
          ) : (
            (leitura ?? chamada.carregando) && (
              <ListaAlunos
                key={`${dia}|${turma.id}|${salva?.revisao}|${chamada.versao}`}
                alunos={alunosDaChamada}
                contagem={contagem}
                carregando={chamada.carregando}
                ajudaSemAlunos={
                  administra
                    ? "Cadastre alunos na área de Gestão."
                    : "Peça ao administrador para cadastrar os alunos desta turma."
                }
                acumuladoPorAluno={acumuladoPorAluno}
                alertasPorAluno={alertasPorAluno}
                aulas={aulas}
                porAula={configuracoes.frequenciaPorAula}
                salva={salva !== null && !liberada}
                bloqueado={bloqueado}
                catalogo={catalogoJustificativas}
                onMarcar={chamada.marcar}
              />
            )
          )}
          {salva && !salva.aulas?.length && contagem.parciais > 0 && (
            <Box component="p" sx={{ m: 0, ...tipo.corpoPequeno, color: cor.naSuperficieVariante }}>
              O total de aulas vem da grade atual: esta chamada não guardou as aulas do dia.
            </Box>
          )}
        </Box>
      </LayoutConteudo>

      {!nav.resumo && (
        <BarraSalvamento situacao={descreverSituacao()}>
          {(sujo || corrigindo) && !problema?.conflito && (
            <BotaoIcone
              rotulo={sujo ? "Descartar" : "Cancelar a correção"}
              title={sujo ? "Descartar alterações" : "Cancelar a correção"}
              variante="texto"
              icone={<Simbolo nome={sujo ? "restart_alt" : "close"} />}
              // A resposta da verificação abre a revisão: até lá, nenhuma outra decisão começa.
              disabled={envio !== null}
              onClick={() => {
                if (sujo) return abrir("descartar");
                // Este botão sai da tela com a correção; o foco passa ao que fica.
                botaoPrincipal.current?.focus();
                chamada.liberar(false);
              }}
            />
          )}
          {proxima && !liberada && !sujo && (
            <Botao variante="contorno" tamanho="grande" onClick={() => abrir("desbloquear")}>
              Editar
            </Botao>
          )}
          {principal && (
            <Botao
              ref={botaoPrincipal}
              variante="principal"
              tamanho="grande"
              carregando={envio !== null}
              aria-disabled={principal.indisponivel}
              onClick={principal.acao}
              iconeFim={principal.icone}
            >
              {principal.rotulo}
            </Botao>
          )}
        </BarraSalvamento>
      )}

      <DialogoSalvarChamada
        key={`${dia}|${turma.id}`}
        aberto={janela.aberta && janela.tipo === "salvar"}
        correcao={salva !== null}
        quando={`${turma.rotulo}, ${diaPorExtenso}`}
        total={contagem.todos}
        faltas={ausentes}
        historica={janela.historica}
        onFechar={fechar}
        onSalvar={(motivo) => void salvar(motivo)}
      />
      <DialogoConfirmacao
        aberto={janela.aberta && janela.tipo !== "salvar"}
        onCancelar={fechar}
        onConfirmar={() => {
          fechar();
          onConfirmar();
        }}
        aposFechar={() => {
          // Quem abriu a janela pode ter saído da barra: Editar e Descartar somem ao confirmar.
          if (document.activeElement === document.body) botaoPrincipal.current?.focus();
        }}
        {...confirmacao}
      />
    </Box>
  );
}
