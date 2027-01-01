"use client";

// A escolha entre a barra inferior e o menu lateral. A raiz do documento guarda o valor em uso
// e o CSS o aplica, sem renderizar as telas.
import { useSyncExternalStore } from "react";
import { ATRIBUTO_NAVEGACAO, CHAVE_NAVEGACAO, type Navegacao } from "@/theme/preferencia-navegacao";

const assinantes = new Set<() => void>();

function assinarNavegacao(avisar: () => void) {
  assinantes.add(avisar);
  return () => {
    assinantes.delete(avisar);
  };
}

const lerNavegacao = (): Navegacao =>
  document.documentElement.getAttribute(ATRIBUTO_NAVEGACAO) === "lateral" ? "lateral" : "barra";

const navegacaoNoServidor = (): Navegacao => "barra";

function definirNavegacao(navegacao: Navegacao) {
  document.documentElement.setAttribute(ATRIBUTO_NAVEGACAO, navegacao);
  try {
    window.localStorage.setItem(CHAVE_NAVEGACAO, navegacao);
  } catch {
    // Sem armazenamento, a escolha vale até recarregar a página.
  }
  for (const avisar of assinantes) avisar();
}

export function useNavegacaoDoAparelho() {
  const navegacao = useSyncExternalStore(assinarNavegacao, lerNavegacao, navegacaoNoServidor);
  return { navegacao, definirNavegacao };
}
