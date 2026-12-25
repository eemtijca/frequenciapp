// Preferência local da folha "Mais": lista ou grade e quantidade de colunas, só neste aparelho.
import { useState, useSyncExternalStore } from "react";

export const CHAVE_FOLHA_MAIS = "frequenciapp:folha-mais";

export interface PreferenciaFolhaMais {
  layout: "lista" | "grade";
  colunas: 2 | 3;
}

export const PREFERENCIA_PADRAO: PreferenciaFolhaMais = { layout: "lista", colunas: 3 };

/** Aproveita cada campo válido e troca pelo padrão o que estiver ausente ou adulterado. */
export function normalizarPreferencia(gravado: string | null): PreferenciaFolhaMais {
  try {
    const bruto: unknown = JSON.parse(gravado ?? "null");
    if (typeof bruto !== "object" || bruto === null) return PREFERENCIA_PADRAO;
    const { layout, colunas } = bruto as Record<string, unknown>;
    return {
      layout: layout === "lista" || layout === "grade" ? layout : PREFERENCIA_PADRAO.layout,
      colunas: colunas === 2 || colunas === 3 ? colunas : PREFERENCIA_PADRAO.colunas,
    };
  } catch {
    return PREFERENCIA_PADRAO;
  }
}

function lerGravado(): string | null {
  try {
    return window.localStorage.getItem(CHAVE_FOLHA_MAIS);
  } catch {
    return null;
  }
}

const semInscricao = () => () => undefined;
const semValorNoServidor = () => null;

export function usePreferenciaFolhaMais() {
  const gravado = useSyncExternalStore(semInscricao, lerGravado, semValorNoServidor);
  const [escolhida, setEscolhida] = useState<PreferenciaFolhaMais>();
  const preferencia = escolhida ?? normalizarPreferencia(gravado);

  function definir(mudanca: Partial<PreferenciaFolhaMais>) {
    const nova = { ...preferencia, ...mudanca };
    setEscolhida(nova);
    try {
      window.localStorage.setItem(CHAVE_FOLHA_MAIS, JSON.stringify(nova));
    } catch {
      // Sem armazenamento, a escolha vale até recarregar a página.
    }
  }

  return { preferencia, definir };
}
