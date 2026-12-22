// Estilos da marca da lista da chamada (P, F, FJ, D e sem registro), reutilizados na prova.
import type { Theme } from "@mui/material/styles";

/** P presente, F falta, FJ falta justificada, D desistente e vazio sem registro. */
export type EstadoDaMarca = "P" | "F" | "FJ" | "D" | "vazio";

/** Cores e forma da marca. O estado vazio é o sem registro da prova, tracejado. */
export function estilosMarca(theme: Theme, estado: EstadoDaMarca) {
  const palette = theme.vars.palette;
  const base = {
    display: "flex",
    minHeight: 32,
    minWidth: 56,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 0.5,
    borderRadius: 999,
    paddingX: 1,
    fontSize: "0.875rem",
    fontWeight: 600,
    pointerEvents: "none" as const,
  };

  if (estado === "F" || estado === "FJ") {
    const cor = estado === "F" ? palette.falta : palette.justificada;
    return {
      ...base,
      backgroundColor: cor.fraco,
      color: cor.texto,
    };
  }
  if (estado === "D") {
    return { ...base, backgroundColor: palette.action.hover, color: palette.text.secondary };
  }
  if (estado === "vazio") {
    return {
      ...base,
      backgroundColor: "transparent",
      color: palette.text.secondary,
      border: `1px dashed ${palette.bordaControle}`,
    };
  }
  return {
    ...base,
    backgroundColor: "#DCFCE7",
    color: "#14532D",
    ...theme.applyStyles("dark", { backgroundColor: "#052E16", color: "#BBF7D0" }),
  };
}
