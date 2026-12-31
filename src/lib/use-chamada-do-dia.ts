"use client";

// Chamada de uma turma em um dia: leitura, marcações, rascunho da aba e salvamento.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtualizacaoTela } from "@/components/atualizacao/contexto-atualizacao";
import { useReferenciaDaSessao } from "@/components/entrada/transicao-sessao";
import type { VarianteEstado } from "@/components/ui/mui/tela-estado";
import type { Feriado } from "@/domain/calendario-letivo";
import {
  diaDaSemanaIso,
  horariosDaChamada,
  JUSTIFICATIVA_OUTROS,
  type FaltaAluno,
  type Frequencia,
  type Turma,
} from "@/domain/frequencia";
import {
  mesmasJustificativasAntecipadas,
  type JustificativaAntecipada,
  type RevisaoJustificativaAntecipada,
} from "@/domain/justificativas-antecipadas";
import { corpoJson, ErroApi, pedir } from "@/lib/api-cliente";
import { mensagemAmigavel, useAvisosDaSessao } from "@/lib/avisos";
import { estadoDeErro } from "@/lib/estado-http";
import {
  chaveRascunho,
  gravarRascunho,
  lerRascunho,
  removerRascunho,
} from "@/lib/rascunho-chamada";

interface Problema {
  texto: string;
  variante: VarianteEstado;
  /** A versão salva mudou: só recarregar resolve. */
  conflito?: true;
}

/** Tudo o que pertence a uma leitura. Outra turma ou outro dia recomeça daqui. */
interface Chamada {
  /** Nula enquanto a resposta não chega ou quando a leitura falha. */
  leitura: { frequencias: Frequencia[]; feriado?: Feriado | null } | null;
  faltas: ReadonlyMap<string, FaltaAluno>;
  /** Justificativas antecipadas de onde saíram as marcações. */
  antecipadas: RevisaoJustificativaAntecipada[];
  sujo: boolean;
  /** Correção da chamada salva ou sábado letivo, liberados nesta tela. */
  liberada: boolean;
  problema: Problema | null;
}

const INICIAL: Chamada = {
  leitura: null,
  faltas: new Map(),
  antecipadas: [],
  sujo: false,
  liberada: false,
  problema: null,
};

const porAluno = (faltas: FaltaAluno[]) => new Map(faltas.map((falta) => [falta.alunoId, falta]));

interface Opcoes {
  usuarioId: string;
  /** Sair da tela cancela a espera pela resposta do servidor. */
  ativo: boolean;
  dia: string;
  /** Indefinida no resumo da semana e na escola sem turmas: não há chamada para ler. */
  turma: Turma | undefined;
  /** Mudar o feriado do dia na Gestão refaz a leitura. */
  nomeDoFeriado: string;
}

export function useChamadaDoDia({ usuarioId, ativo, dia, turma, nomeDoFeriado }: Opcoes) {
  const { avisarErro, avisarSucesso, publicarAviso } = useAvisosDaSessao();
  const referenciaSessao = useReferenciaDaSessao();
  const [versao, setVersao] = useState(0);

  const chaveDoRascunho = turma ? chaveRascunho(usuarioId, referenciaSessao, dia, turma.id) : null;
  const pedido = useMemo(
    () => (turma ? { dia, turma, chaveDoRascunho, nomeDoFeriado, versao } : null),
    [dia, turma, chaveDoRascunho, nomeDoFeriado, versao],
  );
  // O estado vale só para o pedido que o gerou. Enquanto o próximo não chega,
  // nenhuma marca da turma ou do dia anterior aparece na tela.
  const [estado, setEstado] = useState<{ pedido: typeof pedido; chamada: Chamada }>({
    pedido: null,
    chamada: INICIAL,
  });
  const lido = estado.pedido === pedido;
  const { leitura, faltas, antecipadas, sujo, liberada, problema } = lido
    ? estado.chamada
    : INICIAL;
  const salva = leitura?.frequencias.find((item) => item.turmaId === turma?.id) ?? null;

  const mudar = useCallback((parte: Partial<Chamada>) => {
    setEstado((atual) => ({ ...atual, chamada: { ...atual.chamada, ...parte } }));
  }, []);

  const marcar = useCallback((alunoId: string, falta: FaltaAluno | null) => {
    setEstado(({ pedido, chamada }) => {
      const proximas = new Map(chamada.faltas);
      if (falta) proximas.set(alunoId, falta);
      else proximas.delete(alunoId);
      return { pedido, chamada: { ...chamada, faltas: proximas, sujo: true, problema: null } };
    });
  }, []);

  const recarregar = useCallback(() => setVersao((valor) => valor + 1), []);
  const marcarAtualizada = useAtualizacaoTela("chamada", () => {
    if (!sujo) return recarregar();
    publicarAviso({
      id: "chamada-atualizar-sujo",
      severidade: "info",
      titulo: "Salve ou descarte as alterações antes de atualizar.",
    });
  });

  useEffect(() => {
    // A sessão que volta da tela de entrada conserva a edição em memória.
    if (!pedido || lido) return;
    const { dia, turma, chaveDoRascunho } = pedido;
    let viva = true;

    function aplicar(dados: {
      frequencias: Frequencia[];
      feriado?: Feriado | null;
      justificativasAntecipadas?: JustificativaAntecipada[];
    }) {
      const frequencias = dados.frequencias.filter((item) => item.dia === dia);
      const salva = frequencias.find((item) => item.turmaId === turma.id);
      const propostas = salva
        ? []
        : (dados.justificativasAntecipadas ?? []).filter((item) => item.turmaId === turma.id);
      const antecipadas = propostas.map(({ id, revisao }) => ({ id, revisao }));
      const chamada: Chamada = {
        ...INICIAL,
        leitura: { frequencias, feriado: dados.feriado },
        antecipadas,
        faltas: porAluno(
          salva?.faltas ??
            propostas.map(({ alunoId, justificativa, observacao }) => ({
              alunoId,
              horarios: horariosDaChamada(turma.horarios, dia, true).map((aula) => aula.id),
              justificativa,
              observacao,
            })),
        ),
      };

      const rascunho = lerRascunho(chaveDoRascunho);
      if (typeof rascunho !== "string") {
        const doRascunho = rascunho.justificativasAntecipadas ?? [];
        const mesmasAntecipadas =
          Boolean(salva) || mesmasJustificativasAntecipadas(doRascunho, antecipadas);
        chamada.faltas = porAluno(rascunho.faltas);
        chamada.antecipadas = doRascunho;
        chamada.sujo = true;
        chamada.liberada = !salva && Boolean(rascunho.sabadoLetivo) && diaDaSemanaIso(dia) === 6;
        if (rascunho.revisao === (salva?.revisao ?? 0) && mesmasAntecipadas) {
          publicarAviso({
            id: "chamada-rascunho-recuperado",
            severidade: "info",
            titulo: salva
              ? "Rascunho recuperado. Desbloqueie a chamada, confira e salve."
              : "Rascunho recuperado. Confira as faltas e salve a frequência.",
          });
        } else {
          chamada.problema = {
            conflito: true,
            variante: "conflito",
            texto: mesmasAntecipadas
              ? "Há um rascunho neste dispositivo e uma versão mais nova salva. Confira antes de recarregar."
              : "As justificativas antecipadas mudaram desde o rascunho. Recarregue a chamada e confira as marcações.",
          };
        }
      } else if (rascunho === "ilegivel") {
        publicarAviso({
          id: "chamada-rascunho-ilegivel",
          severidade: "error",
          titulo: "O rascunho local estava ilegível e não foi recuperado.",
        });
      } else if (rascunho === "bloqueado") {
        publicarAviso({
          id: "chamada-rascunho-leitura",
          severidade: "error",
          titulo:
            "Não foi possível ler ou remover o rascunho local. A chamada continua disponível; a cópia anterior não foi descartada automaticamente.",
        });
      }
      return chamada;
    }

    pedir<Parameters<typeof aplicar>[0]>(`/api/frequencias?dia=${dia}`)
      .then((dados) => {
        if (!viva) return;
        setEstado({ pedido, chamada: aplicar(dados) });
        marcarAtualizada();
      })
      .catch((excecao: unknown) => {
        if (!viva) return;
        const problema = {
          texto: mensagemAmigavel(excecao, "Não foi possível carregar a frequência."),
          variante: estadoDeErro(excecao),
        };
        setEstado({ pedido, chamada: { ...INICIAL, problema } });
      });
    return () => {
      viva = false;
    };
  }, [pedido, lido, marcarAtualizada, publicarAviso]);

  const sabadoLiberado =
    leitura !== null && diaDaSemanaIso(dia) === 6 && (salva !== null || liberada);
  const revisao = salva?.revisao ?? 0;

  // O rascunho acompanha cada marcação; a falha de gravação é avisada uma vez por episódio.
  // No conflito ele fica como está: com a revisão nova, a próxima abertura não veria o conflito.
  const conflito = problema?.conflito;
  const rascunhoComFalha = useRef("");
  useEffect(() => {
    if (!sujo || !chaveDoRascunho || conflito) return;
    const gravou = gravarRascunho(chaveDoRascunho, {
      versao: 3,
      faltas: [...faltas.values()],
      revisao,
      justificativasAntecipadas: antecipadas,
      ...(sabadoLiberado && { sabadoLetivo: true }),
    });
    if (!gravou && rascunhoComFalha.current !== chaveDoRascunho) {
      publicarAviso({
        id: "chamada-rascunho-gravacao",
        severidade: "error",
        titulo:
          "As alterações mais recentes estão apenas nesta aba. Não foi possível atualizar o rascunho local; uma cópia anterior pode continuar disponível.",
      });
    }
    rascunhoComFalha.current = gravou ? "" : chaveDoRascunho;
  }, [
    sujo,
    conflito,
    faltas,
    revisao,
    antecipadas,
    sabadoLiberado,
    chaveDoRascunho,
    publicarAviso,
  ]);

  function descartar() {
    if (removerRascunho(chaveDoRascunho)) return recarregar();
    publicarAviso({
      id: "chamada-descartar-erro",
      severidade: "error",
      titulo: "Não foi possível remover o rascunho local. Ele pode reaparecer ao recarregar.",
    });
  }

  // Uma ação de rede por vez. Trocar de turma, de dia, de tela ou de sessão desiste da espera.
  const [envio, setEnvio] = useState<"verificando" | "salvando" | null>(null);
  const emAndamento = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      emAndamento.current?.abort();
      emAndamento.current = null;
      setEnvio(null);
    },
    [ativo, pedido],
  );
  async function enviar<T>(
    etapa: "verificando" | "salvando",
    acao: (sinal: AbortSignal) => Promise<T>,
  ): Promise<T | undefined> {
    if (emAndamento.current) return undefined;
    const controle = new AbortController();
    emAndamento.current = controle;
    setEnvio(etapa);
    try {
      return await acao(controle.signal);
    } finally {
      if (emAndamento.current === controle) {
        emAndamento.current = null;
        setEnvio(null);
      }
    }
  }

  /** Pergunta se falta comprovar quem estava na turma. Sem resposta, a revisão não abre. */
  const conferirHistorico = () =>
    enviar("verificando", async (sinal) => {
      const busca = new URLSearchParams({
        dia,
        turmaId: turma?.id ?? "",
        verificarHistorico: "true",
      });
      try {
        const { requerConfirmacaoHistorica } = await pedir<{ requerConfirmacaoHistorica: unknown }>(
          `/api/frequencias?${busca}`,
          { signal: sinal },
        );
        if (sinal.aborted) return undefined;
        if (typeof requerConfirmacaoHistorica !== "boolean") throw new Error("Resposta inválida.");
        return requerConfirmacaoHistorica;
      } catch (excecao) {
        if (sinal.aborted) return undefined;
        avisarErro(excecao, {
          id: "chamada-salvar-erro",
          contexto: "Não foi possível verificar a chamada. Tente de novo.",
        });
        return undefined;
      }
    });

  /** Coloca na leitura do dia a versão que o servidor devolveu para a turma. */
  const comFrequencia = (frequencia: Frequencia) =>
    leitura && {
      ...leitura,
      frequencias: [
        ...leitura.frequencias.filter((item) => item.turmaId !== frequencia.turmaId),
        frequencia,
      ],
    };

  /** Devolve "historica" quando o servidor ainda pede a confirmação da composição. */
  async function gravar(
    sinal: AbortSignal,
    listaRevisada: string[] | null,
    motivo: string | undefined,
  ): Promise<"salva" | "historica" | undefined> {
    // Durante uma releitura não há marcações na tela, e gravar daria presença a todos.
    if (!leitura) return undefined;
    mudar({ problema: null });
    try {
      const { frequencia } = await pedir<{ frequencia: Frequencia }>("/api/frequencias", {
        ...corpoJson({
          dia,
          turmaId: turma?.id,
          faltas: [...faltas.values()].map(({ alunoId, horarios, justificativa, observacao }) => ({
            alunoId,
            horarios,
            justificativa: justificativa ?? null,
            observacao: (justificativa === JUSTIFICATIVA_OUTROS && observacao) || null,
          })),
          revisao,
          justificativasAntecipadas: antecipadas,
          ...(listaRevisada && { listaRevisada }),
          ...(sabadoLiberado && { sabadoLetivo: true }),
          ...(motivo !== undefined && { confirmarHistorico: true, ...(motivo && { motivo }) }),
        }),
        signal: sinal,
      });
      // Cancelar a espera não desfaz uma gravação que o servidor já concluiu.
      if (sinal.aborted) return undefined;
      mudar({
        leitura: comFrequencia(frequencia),
        faltas: porAluno(frequencia.faltas),
        sujo: false,
        liberada: false,
      });
      if (!removerRascunho(chaveDoRascunho)) {
        publicarAviso({
          id: "chamada-rascunho-salvo-remover",
          severidade: "error",
          titulo:
            "A frequência foi salva, mas não foi possível remover o rascunho deste navegador.",
        });
      }
      const total = frequencia.faltas.length;
      const justificadas = frequencia.faltas.filter((falta) => falta.justificativa).length;
      const detalhe = justificadas
        ? ` (${justificadas} ${justificadas === 1 ? "justificada" : "justificadas"})`
        : "";
      avisarSucesso(
        total === 0
          ? "Chamada salva. Todos presentes."
          : `Chamada salva com ${total} ${total === 1 ? "falta" : "faltas"}${detalhe}.`,
      );
      return "salva";
    } catch (excecao) {
      if (sinal.aborted) return undefined;
      const falha = excecao instanceof ErroApi ? excecao : null;
      // A composição pode mudar depois da verificação; esta recusa nunca repete o envio.
      if (falha?.codigo === "CONFIRMACAO_HISTORICA_NECESSARIA" && motivo === undefined) {
        return "historica";
      }
      const texto = mensagemAmigavel(excecao, "Não foi possível salvar a chamada.");
      const listaMudou = falha?.codigo === "LISTA_HISTORICA_ALTERADA";
      const conflito =
        !listaMudou && (falha?.conflito || falha?.codigo === "JUSTIFICATIVAS_ALTERADAS");
      const { frequencia: vigente } = (falha?.corpo ?? {}) as { frequencia?: Frequencia };
      mudar({
        problema: { texto, variante: estadoDeErro(excecao), ...(conflito && { conflito }) },
        ...(conflito && vigente && { leitura: comFrequencia(vigente) }),
      });
      if (falha?.status !== 401) {
        publicarAviso({
          id: listaMudou ? "chamada-lista-historica-alterada" : "chamada-salvar-erro",
          severidade: "error",
          titulo: texto,
        });
      }
      return undefined;
    }
  }

  return {
    carregando: pedido !== null && !lido,
    leitura,
    salva,
    faltas,
    sujo,
    liberada,
    problema,
    sabadoLiberado,
    envio,
    /** Muda a cada releitura pedida, para as leituras que acompanham a chamada. */
    versao,
    marcar,
    liberar: (valor: boolean) => mudar({ liberada: valor }),
    recarregar,
    descartar,
    conferirHistorico,
    salvar: (listaRevisada: string[] | null, motivo?: string) =>
      enviar("salvando", (sinal) => gravar(sinal, listaRevisada, motivo)),
  };
}
