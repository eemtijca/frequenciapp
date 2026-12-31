"use client";

// Leitura das chamadas de um período, que deixa na tela o que já chegou enquanto relê.
import { useEffect, useState } from "react";
import type { VarianteEstado } from "@/components/ui/mui/tela-estado";
import type { Frequencia } from "@/domain/frequencia";
import { ErroApi, pedir } from "@/lib/api-cliente";
import { estadoDeErro } from "@/lib/estado-http";

interface Opcoes {
  ativo: boolean;
  /** Parâmetros de cada pedido a `/api/frequencias`; as respostas voltam em uma lista só. */
  consultas: readonly string[];
  /** Muda para reler. */
  versao: number;
  aoLer?: () => void;
}

export function useFrequencias({ ativo, consultas, versao, aoLer }: Opcoes) {
  const chave = consultas.join("|");
  const [lida, setLida] = useState<{ chave: string; frequencias: Frequencia[] } | null>(null);
  const [falha, setFalha] = useState<{
    chave: string;
    mensagem: string;
    variante: VarianteEstado;
  } | null>(null);
  const [carregando, setCarregando] = useState(true);

  useEffect(() => {
    if (!ativo) return;
    const controlador = new AbortController();
    const { signal } = controlador;
    async function buscar() {
      setCarregando(true);
      try {
        const respostas = await Promise.all(
          chave
            .split("|")
            .map((consulta) =>
              pedir<{ frequencias: Frequencia[] }>(`/api/frequencias?${consulta}`, { signal }),
            ),
        );
        if (signal.aborted) return;
        setLida({ chave, frequencias: respostas.flatMap((resposta) => resposta.frequencias) });
        setFalha(null);
        aoLer?.();
      } catch (excecao) {
        if (signal.aborted) return;
        setFalha({
          chave,
          mensagem:
            excecao instanceof ErroApi ? excecao.message : "Não foi possível carregar as chamadas.",
          variante: estadoDeErro(excecao),
        });
      } finally {
        if (!signal.aborted) setCarregando(false);
      }
    }
    void buscar();
    return () => controlador.abort();
  }, [ativo, chave, versao, aoLer]);

  return {
    /** Nulo até a primeira resposta destas consultas. */
    frequencias: lida?.chave === chave ? lida.frequencias : null,
    carregando,
    falha: falha?.chave === chave ? falha : null,
  };
}
