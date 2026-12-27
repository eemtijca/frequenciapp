"use client";

// Sincroniza o rascunho com a versão compartilhada sem descartar edições locais em conflito.
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { useLeituraDaVisao } from "@/components/layout/quadro-das-visoes";
import type { PlanoSemanal, RascunhoSemanal } from "@/domain/gerador-horarios/plano";
import { corpoAlteracao, ErroApi, pedir } from "@/lib/api-cliente";
import { mensagemAmigavel, useAvisosDaSessao } from "@/lib/avisos";
import { useAcaoUnica } from "@/lib/use-acao-unica";

const rota = "/api/gerador-horarios";

export interface OpcoesLeitura {
  ativo: boolean;
  onRecarregarPermissao: () => Promise<void>;
  onPendencia: (pendente: boolean) => void;
}

export function usePlanejamento({ ativo, onRecarregarPermissao, onPendencia }: OpcoesLeitura) {
  const [base, setBase] = useState<RascunhoSemanal | null>(null);
  const [edicao, setEdicao] = useState<Pick<RascunhoSemanal, "revisao" | "plano"> | null>(null);
  const [erro, setErro] = useState("");
  const [desatualizado, setDesatualizado] = useState(false);
  const [lendo, setLendo] = useState(ativo);
  const [ativoAnterior, setAtivoAnterior] = useState(ativo);
  if (ativoAnterior !== ativo) {
    setAtivoAnterior(ativo);
    setLendo(ativo);
  }
  useLeituraDaVisao(ativo && lendo);
  const ultima = useRef(0);
  const { avisarErro, avisarSucesso } = useAvisosDaSessao();
  const pendente = edicao !== null;
  const conflito = desatualizado || (pendente && edicao.revisao !== base?.revisao);

  // O cálculo pode terminar depois de outra leitura. A edição conserva a revisão
  // de origem até ser descartada ou salva, mesmo com novos ajustes manuais.
  function editar(plano: PlanoSemanal) {
    if (base) setEdicao({ revisao: edicao?.revisao ?? base.revisao, plano });
  }

  useEffect(() => {
    onPendencia(pendente);
    return () => onPendencia(false);
  }, [pendente, onPendencia]);

  const tratarFalha = useCallback(
    (excecao: unknown) => {
      if (!(excecao instanceof ErroApi)) return;
      if (excecao.codigo === "PLANEJAMENTO_ALTERADO") setDesatualizado(true);
      if (excecao.status === 403) {
        setEdicao(null);
        setBase(null);
        void onRecarregarPermissao().catch(() =>
          avisarErro(excecao, { contexto: "Acesso ao gerador indisponível." }),
        );
      }
    },
    [avisarErro, onRecarregarPermissao],
  );

  const aceitar = useCallback((salvo: RascunhoSemanal) => {
    ultima.current++;
    setLendo(false);
    setBase(salvo);
    setEdicao(null);
    setErro("");
    setDesatualizado(false);
  }, []);

  const recarregar = useCallback(async () => {
    const pedido = ++ultima.current;
    setLendo(true);
    try {
      const salvo = await pedir<RascunhoSemanal>(rota);
      if (pedido === ultima.current) aceitar(salvo);
    } catch (excecao) {
      if (pedido !== ultima.current) return;
      tratarFalha(excecao);
      setErro(mensagemAmigavel(excecao, "Não foi possível abrir o rascunho. Confira a conexão."));
      throw excecao;
    } finally {
      if (pedido === ultima.current) setLendo(false);
    }
  }, [aceitar, tratarFalha]);

  // Uma leitura na volta à tela também detecta revogação de acesso. Quando há
  // edições, a versão da escola serve apenas para sinalizar o conflito.
  const aoReceber = useEffectEvent((salvo: RascunhoSemanal) => {
    if (!pendente) aceitar(salvo);
    else if (edicao.revisao !== salvo.revisao) setDesatualizado(true);
  });
  useEffect(() => {
    if (!ativo) return;
    const controle = new AbortController();
    const pedido = ++ultima.current;
    pedir<RascunhoSemanal>(rota, { signal: controle.signal })
      .then((salvo) => {
        if (!controle.signal.aborted && pedido === ultima.current) aoReceber(salvo);
      })
      .catch((excecao) => {
        if (controle.signal.aborted || pedido !== ultima.current) return;
        tratarFalha(excecao);
        setErro(mensagemAmigavel(excecao, "Não foi possível abrir o rascunho. Confira a conexão."));
      })
      .finally(() => {
        if (!controle.signal.aborted && pedido === ultima.current) setLendo(false);
      });
    return () => controle.abort();
  }, [ativo, tratarFalha]);

  const salvar = useAcaoUnica(async () => {
    if (!edicao || !base || conflito) return;
    try {
      const resultado = await pedir<RascunhoSemanal>(rota, corpoAlteracao("PUT", edicao));
      aceitar(resultado);
      avisarSucesso("Rascunho salvo.");
    } catch (excecao) {
      tratarFalha(excecao);
      avisarErro(excecao, { contexto: "Não foi possível salvar o rascunho." });
    }
  });

  return {
    base,
    plano: edicao?.plano ?? base?.plano,
    pendente,
    editar,
    salvar: salvar.executar,
    lendo,
    salvando: salvar.executando,
    erro,
    conflito,
    recarregar,
    aceitar,
    tratarFalha,
  };
}
