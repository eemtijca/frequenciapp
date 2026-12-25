"use client";

// Painel Turmas recolhível, com séries que agrupam as turmas e seu progresso.
// Cada turma é um cartão com nome e situação; as colunas se ajustam à largura e à quantidade.
import { useId, useMemo, useRef, useState } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Collapse from "@mui/material/Collapse";
import type { Theme } from "@mui/material/styles";
import { useAnimacoesDaInterface } from "@/theme/animacoes-da-interface";
import { alunoDesistenteNoDia, type Aluno, type Frequencia, type Turma } from "@/domain/frequencia";
import { coberturaDoDia } from "@/domain/relatorios";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, raio, tipo } from "@/theme/sistema";
import { Simbolo } from "../ui/mui/simbolo";

interface Props {
  turmas: Turma[];
  alunos: Aluno[];
  turmaId: string;
  dia: string;
  frequencias: Frequencia[];
  coberturaDisponivel: boolean;
  carregando: boolean;
  temAlteracoes: boolean;
  feriado?: string;
  /** Data fora do período letivo: mostra o que já foi salvo, sem cobrar pendências. */
  foraDoPeriodo?: boolean;
  /** Bloqueia a troca (alterações por salvar, carregamento ou salvamento). */
  travado: boolean;
  /** Domingo com o resumo da semana: não há chamada do dia para conferir. */
  semCobertura?: boolean;
  onEscolher: (turmaId: string) => void;
}

type Situacao =
  | "carregando"
  | "indisponivel"
  | "sem-alunos"
  | "pendente"
  | "concluida"
  | "feriado"
  | "fora-periodo"
  | "semana";

const ROTULOS: Record<Situacao, string> = {
  carregando: "Conferindo chamadas",
  indisponivel: "Não foi possível conferir as chamadas",
  "sem-alunos": "Sem alunos para a chamada",
  pendente: "Chamada pendente",
  concluida: "Chamada salva",
  feriado: "Feriado, sem chamada prevista",
  "fora-periodo": "Fora do período letivo, sem chamada prevista",
  semana: "Resumo da semana",
};

/** Situação escrita no cartão da turma; a leitura por extenso fica em `ROTULOS`. */
const ROTULOS_CURTOS: Record<Situacao, string> = {
  carregando: "Conferindo",
  indisponivel: "Indisponível",
  "sem-alunos": "Sem alunos",
  pendente: "Pendente",
  concluida: "Salva",
  feriado: "Feriado",
  "fora-periodo": "Fora do período",
  semana: "Semana",
};

function nomeDaSerie(nome: string): string {
  return nome.replace(/^(\d+)[º°]?\s+ano$/i, "$1ª série");
}

/** Contorno, canto e cores comuns ao cabeçalho da série e ao cartão da turma. */
function estilosBloco(theme: Theme, realce: "nenhum" | "suave" | "forte", semMovimento: boolean) {
  const palette = theme.vars.palette;
  const fundo = { nenhum: cor.fundoCartao, suave: cor.fundoNeutro, forte: cor.primaria }[realce];
  return {
    display: "flex",
    width: "100%",
    minWidth: 0,
    border: `1px solid ${realce === "forte" ? cor.primaria : cor.contornoVariante}`,
    borderRadius: raio.md,
    backgroundColor: fundo,
    color: realce === "forte" ? cor.naPrimaria : cor.naSuperficie,
    textAlign: "left" as const,
    transition: semMovimento
      ? "none"
      : theme.transitions.create(["background-color", "border-color", "color"], { duration: 150 }),
    "@media (hover: hover)": {
      "&:hover": { backgroundColor: realce === "nenhum" ? cor.fundoRealce : fundo },
    },
    // A turma em uso continua reconhecível enquanto a troca está travada.
    "&.Mui-disabled": {
      cursor: "not-allowed",
      ...(realce !== "forte" && {
        backgroundColor: palette.action.disabledBackground,
        color: palette.text.disabled,
      }),
    },
    "@media (forced-colors: active)": {
      borderColor: realce === "nenhum" ? "ButtonText" : "Highlight",
      backgroundColor: "Canvas",
      color: "CanvasText",
    },
  };
}

function BarraProgresso({ progresso }: { progresso: number | null }) {
  if (progresso === null) return null;
  return (
    <Box
      component="span"
      aria-hidden="true"
      data-progresso={progresso}
      sx={{
        height: 8,
        display: "block",
        overflow: "hidden",
        borderRadius: raio.pilula,
        bgcolor: cor.containerAlto,
        "@media (forced-colors: active)": {
          border: "1px solid CanvasText",
          backgroundColor: "Canvas",
        },
      }}
    >
      <Box
        component="span"
        sx={{
          display: "block",
          height: "100%",
          width: `${progresso}%`,
          borderRadius: "inherit",
          bgcolor: cor.primaria,
          "@media (forced-colors: active)": { backgroundColor: "Highlight" },
        }}
      />
    </Box>
  );
}

function Seta({ aberto }: { aberto: boolean }) {
  return (
    <Simbolo
      nome="keyboard_arrow_down"
      tamanho={18}
      sx={(theme: Theme) => ({
        flexShrink: 0,
        color: theme.vars.palette.text.secondary,
        transform: aberto ? "rotate(180deg)" : "rotate(0deg)",
        transition: theme.transitions.create("transform", { duration: 150 }),
      })}
    />
  );
}

/** Sinal da chamada salva ou pendente. Sem previsão de chamada, fica só o texto. */
function SinalDaTurma({ progresso, selecionada }: { progresso: number; selecionada: boolean }) {
  const salva = progresso === 100;
  return (
    <Box
      component="span"
      data-progresso={progresso}
      sx={{
        display: "inline-flex",
        flexShrink: 0,
        color: selecionada ? "inherit" : salva ? cor.primaria : cor.naSuperficieVariante,
        "[disabled] &": { color: "inherit" },
        "@media (forced-colors: active)": { color: "CanvasText" },
      }}
    >
      <Simbolo
        nome={salva ? "check_circle" : "radio_button_unchecked"}
        tamanho={16}
        preenchido={salva}
      />
    </Box>
  );
}

export function SeletorTurmaChamada({
  turmas,
  alunos,
  turmaId,
  dia,
  frequencias,
  coberturaDisponivel,
  carregando,
  temAlteracoes,
  feriado,
  foraDoPeriodo = false,
  travado,
  semCobertura = false,
  onEscolher,
}: Props) {
  const id = useId();
  const [aberto, setAberto] = useState(false);
  const gatilho = useRef<HTMLButtonElement>(null);
  const [serieRecolhida, setSerieRecolhida] = useState<string | null>(null);
  const semMovimento = !useAnimacoesDaInterface().animacoesAtivas;
  const tempoColapso = semMovimento ? 0 : 180;

  const series = useMemo(() => {
    const grupos: { id: string; nome: string; turmas: Turma[] }[] = [];
    for (const opcao of turmas) {
      const existente = grupos.find((grupo) => grupo.id === opcao.serieId);
      if (existente) existente.turmas.push(opcao);
      else grupos.push({ id: opcao.serieId, nome: opcao.serieNome, turmas: [opcao] });
    }
    return grupos;
  }, [turmas]);

  const participantes = useMemo(
    () => alunos.filter((aluno) => aluno.ativo && !alunoDesistenteNoDia(aluno, dia)),
    [alunos, dia],
  );

  const cobertura = useMemo(
    () =>
      coberturaDoDia(
        turmas,
        participantes,
        frequencias.filter((item) => item.dia === dia),
        Boolean(feriado),
      ).turmas.map((item) => ({
        ...item,
        concluida: item.concluida && !(item.turma.id === turmaId && temAlteracoes),
      })),
    [turmas, participantes, frequencias, dia, turmaId, temAlteracoes, feriado],
  );

  const contagem = useMemo(() => {
    const porTurma = new Map<string, number>();
    for (const aluno of participantes) {
      porTurma.set(aluno.turmaId, (porTurma.get(aluno.turmaId) ?? 0) + 1);
    }
    return porTurma;
  }, [participantes]);

  // Sem previsão de aula não há percentual a cumprir.
  const semPrevisao = Boolean(feriado) || foraDoPeriodo;

  function situacaoDe(total: number, concluida: boolean): Situacao {
    if (semCobertura) return "semana";
    if (feriado) return "feriado";
    if (total === 0) return "sem-alunos";
    if (!coberturaDisponivel) return carregando ? "carregando" : "indisponivel";
    if (concluida) return "concluida";
    return foraDoPeriodo ? "fora-periodo" : "pendente";
  }

  const ativa = series.find((grupo) => grupo.turmas.some((opcao) => opcao.id === turmaId));

  const resumos = series.map((grupo) => {
    const total = grupo.turmas.reduce((soma, opcao) => soma + (contagem.get(opcao.id) ?? 0), 0);
    const turmasDaSerie = cobertura.filter((item) => item.turma.serieId === grupo.id);
    const registrados = turmasDaSerie.reduce(
      (soma, item) => soma + (item.concluida ? item.esperados : 0),
      0,
    );
    const progresso = total > 0 ? Math.floor((registrados * 100) / total) : 0;
    const situacao = situacaoDe(
      total,
      turmasDaSerie.every((item) => item.concluida),
    );
    const percentual =
      !semCobertura && !semPrevisao && coberturaDisponivel && total > 0 ? progresso : null;
    const descricao = semCobertura
      ? `${total} ${total === 1 ? "aluno" : "alunos"}. ${ROTULOS.semana}.`
      : `${total} ${total === 1 ? "aluno" : "alunos"}. ${ROTULOS[situacao]}${feriado ? `. ${feriado}.` : foraDoPeriodo ? "." : coberturaDisponivel && total > 0 ? `. ${progresso}% concluído. ${turmasDaSerie.map((item) => `${item.turma.rotulo}: ${item.concluida ? "chamada salva" : "chamada pendente"}`).join("; ")}` : "."}`;
    return {
      grupo,
      nome: nomeDaSerie(grupo.nome),
      percentual,
      situacao,
      descricao,
      total,
      registrados,
    };
  });
  const totalGeral = resumos.reduce((soma, resumo) => soma + resumo.total, 0);
  const registradosGeral = resumos.reduce((soma, resumo) => soma + resumo.registrados, 0);
  const progressoGeral =
    !semCobertura && !semPrevisao && coberturaDisponivel && totalGeral > 0
      ? Math.floor((registradosGeral * 100) / totalGeral)
      : null;
  const situacaoGeral = situacaoDe(totalGeral, registradosGeral === totalGeral);
  const rotuloAtual = turmas.find(({ id: idTurma }) => idTurma === turmaId)?.rotulo;

  function aoTocarSerie(grupoId: string) {
    if (travado && grupoId !== ativa?.id) return;
    if (grupoId === ativa?.id) {
      setSerieRecolhida((anterior) => (anterior === grupoId ? null : grupoId));
      return;
    }
    setSerieRecolhida(null);
    const primeira = series.find((grupo) => grupo.id === grupoId)?.turmas[0];
    if (primeira) onEscolher(primeira.id);
  }

  return (
    <Box
      role="group"
      aria-label="Turma atual"
      sx={{ minWidth: 0 }}
      onKeyDown={(evento) => {
        if (evento.key === "Escape" && aberto) {
          evento.preventDefault();
          evento.stopPropagation();
          setAberto(false);
          gatilho.current?.focus();
        }
      }}
    >
      {/* Desktop: cobertura, percentual e barra acima do seletor, como na referência. */}
      <Box
        aria-hidden="true"
        data-cobertura
        sx={{
          // No resumo semanal não há cobertura de um dia; o resumo mostra a da semana.
          display: { xs: "none", lg: semCobertura ? "none" : "flex" },
          flexDirection: "column",
          gap: espaco.sm,
          mb: espaco.sm,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <Box component="span" sx={{ ...tipo.rotuloMedio, color: cor.naSuperficie }}>
            Cobertura do dia
          </Box>
          <Box
            component="span"
            sx={{ ...tipo.monoMedio, color: cor.primaria, fontVariantNumeric: "tabular-nums" }}
          >
            {progressoGeral === null ? "-" : `${progressoGeral}%`}
          </Box>
        </Box>
        <BarraProgresso progresso={progressoGeral} />
      </Box>
      <Box sx={{ display: "flex", alignItems: "center", gap: espaco.xs, minWidth: 0 }}>
        <ButtonBase
          ref={gatilho}
          type="button"
          aria-label="Turmas"
          aria-expanded={aberto}
          aria-controls={`${id}-series`}
          aria-describedby={`${id}-progresso-geral`}
          data-situacao={situacaoGeral}
          disabled={series.length === 0}
          onClick={() => setAberto((atual) => !atual)}
          sx={{
            // Caixa de seleção da referência: contorno, título médio e seta à direita.
            display: "flex",
            position: "relative",
            flex: 1,
            minWidth: 0,
            alignItems: "center",
            justifyContent: "space-between",
            gap: espaco.sm,
            textAlign: "left",
            px: espaco.md,
            py: { xs: "6px", lg: espaco.sm },
            minHeight: { xs: TOKENS_LAYOUT.alvoToque, lg: 44 },
            border: `1px solid ${cor.contornoVariante}`,
            borderRadius: raio.padrao,
            bgcolor: cor.fundoCartao,
            color: cor.naSuperficie,
            "@media (hover: hover)": { "&:hover": { bgcolor: cor.fundoRealce } },
          }}
        >
          <Box
            component="span"
            aria-hidden="true"
            sx={{ minWidth: 0, overflowWrap: "anywhere", ...tipo.tituloMedio }}
          >
            {rotuloAtual ?? "Turmas"}
          </Box>
          <Seta aberto={aberto} />
          <Box
            component="span"
            id={`${id}-progresso-geral`}
            sx={{
              position: "absolute",
              width: "1px",
              height: "1px",
              overflow: "hidden",
              clip: "rect(0, 0, 0, 0)",
              whiteSpace: "nowrap",
            }}
          >
            {rotuloAtual ? `Turma atual: ${rotuloAtual}. ` : ""}
            {totalGeral} {totalGeral === 1 ? "aluno" : "alunos"}. {ROTULOS[situacaoGeral]}.
            {progressoGeral !== null
              ? ` Progresso geral do dia: ${progressoGeral}%, considerando os alunos de todas as séries.`
              : ""}
            {feriado ? ` ${feriado}.` : ""}
          </Box>
        </ButtonBase>
      </Box>

      <Collapse in={aberto} timeout={tempoColapso}>
        <Box
          id={`${id}-series`}
          role="group"
          aria-label="Séries"
          sx={{ display: "flex", flexDirection: "column", gap: 1, pt: 1 }}
        >
          {resumos.map(({ grupo, nome, situacao, percentual, descricao }) => {
            const ehAtiva = grupo.id === ativa?.id;
            const expandida = ehAtiva && serieRecolhida !== grupo.id;
            return (
              <Box
                key={grupo.id}
                data-selecionada={ehAtiva ? "true" : "false"}
                sx={{ minWidth: 0 }}
              >
                <ButtonBase
                  type="button"
                  aria-label={nome}
                  aria-describedby={`${id}-serie-${grupo.id}`}
                  aria-expanded={expandida}
                  aria-pressed={ehAtiva}
                  data-situacao={situacao}
                  disabled={travado && !ehAtiva}
                  onClick={() => aoTocarSerie(grupo.id)}
                  sx={(theme) => ({
                    ...estilosBloco(theme, ehAtiva ? "suave" : "nenhum", semMovimento),
                    alignItems: "center",
                    minHeight: TOKENS_LAYOUT.alvoToque,
                    px: espaco.md,
                    py: espaco.sm,
                    gap: espaco.md,
                  })}
                >
                  <Box
                    component="span"
                    aria-hidden="true"
                    sx={{
                      flex: 1,
                      minWidth: 0,
                      overflowWrap: "anywhere",
                      ...tipo.rotuloGrande,
                    }}
                  >
                    {nome}
                  </Box>
                  <Box
                    component="span"
                    aria-hidden="true"
                    sx={{
                      flexShrink: 0,
                      ...tipo.rotuloGrande,
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {percentual === null ? "-" : `${percentual}%`}
                  </Box>
                  <Seta aberto={expandida} />
                  <Box
                    component="span"
                    id={`${id}-serie-${grupo.id}`}
                    sx={{
                      position: "absolute",
                      width: "1px",
                      height: "1px",
                      overflow: "hidden",
                      clip: "rect(0, 0, 0, 0)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {descricao}
                  </Box>
                </ButtonBase>
                <Collapse in={expandida} timeout={tempoColapso}>
                  <Box
                    role="group"
                    aria-label={`Turmas de ${nome}`}
                    sx={{
                      display: "grid",
                      // Duas colunas no celular e no painel lateral, mais quando há largura. As
                      // fileiras têm a mesma altura, com qualquer quantidade ou tamanho de nome.
                      gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 112px), 1fr))",
                      gridAutoRows: "1fr",
                      gap: 1,
                      py: 1,
                    }}
                  >
                    {grupo.turmas.map((opcao) => {
                      const ativo = opcao.id === turmaId;
                      const total = contagem.get(opcao.id) ?? 0;
                      const salva =
                        cobertura.find((item) => item.turma.id === opcao.id)?.concluida ?? false;
                      const situacao = situacaoDe(total, salva);
                      const progresso =
                        situacao === "concluida" ? 100 : situacao === "pendente" ? 0 : null;
                      return (
                        <ButtonBase
                          key={opcao.id}
                          type="button"
                          aria-label={opcao.rotulo}
                          aria-describedby={`${id}-turma-${opcao.id}`}
                          title={
                            situacao === "carregando"
                              ? opcao.rotulo
                              : `${opcao.rotulo}: ${ROTULOS[situacao]}`
                          }
                          data-situacao={situacao}
                          aria-pressed={ativo}
                          disabled={travado}
                          onClick={() => onEscolher(opcao.id)}
                          sx={(theme) => ({
                            ...estilosBloco(theme, ativo ? "forte" : "nenhum", semMovimento),
                            flexDirection: "column",
                            alignItems: "flex-start",
                            justifyContent: "center",
                            gap: "2px",
                            minHeight: 60,
                            px: espaco.md,
                            py: espaco.sm,
                          })}
                        >
                          <Box
                            component="span"
                            aria-hidden="true"
                            sx={{ maxWidth: "100%", overflowWrap: "anywhere", ...tipo.tituloMedio }}
                          >
                            {opcao.rotulo}
                          </Box>
                          <Box
                            component="span"
                            aria-hidden="true"
                            sx={{
                              display: "flex",
                              alignItems: "center",
                              gap: espaco.xs,
                              ...tipo.corpoPequeno,
                            }}
                          >
                            {progresso !== null && (
                              <SinalDaTurma progresso={progresso} selecionada={ativo} />
                            )}
                            {ROTULOS_CURTOS[situacao]}
                          </Box>
                          <Box
                            component="span"
                            id={`${id}-turma-${opcao.id}`}
                            sx={{
                              position: "absolute",
                              width: "1px",
                              height: "1px",
                              overflow: "hidden",
                              clip: "rect(0, 0, 0, 0)",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {total} {total === 1 ? "aluno" : "alunos"}. {ROTULOS[situacao]}
                            {progresso !== null ? `. ${progresso}% concluído` : ""}
                            {feriado
                              ? `. ${feriado}.`
                              : temAlteracoes && ativo
                                ? ". Alterações por salvar"
                                : "."}
                          </Box>
                        </ButtonBase>
                      );
                    })}
                  </Box>
                </Collapse>
              </Box>
            );
          })}
        </Box>
      </Collapse>
    </Box>
  );
}
