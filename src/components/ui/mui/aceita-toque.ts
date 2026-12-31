"use client";

// Espera curta antes de aceitar toques em uma janela ou lista que surgiu sob o dedo.
import { useEffect, useState } from "react";

const ESPERA_MS = 300;

/** Falso logo depois de abrir: o segundo toque de um toque duplo não aciona nem fecha o que surgiu. */
export function useAceitaToque(aberto: boolean): boolean {
  const [aceita, setAceita] = useState(false);
  useEffect(() => {
    if (!aberto) return;
    const espera = window.setTimeout(() => setAceita(true), ESPERA_MS);
    return () => {
      window.clearTimeout(espera);
      setAceita(false);
    };
  }, [aberto]);
  return aceita;
}
