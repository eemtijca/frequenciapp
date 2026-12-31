"use client";

// Marca do aluno na Chamada, com as mesmas cores no botão pressionado, na lista salva e na revisão.
import Box from "@mui/material/Box";
import type { Theme } from "@mui/material/styles";
import { cor, espaco, raio, tipo } from "@/theme/sistema";

export type Marca = "presente" | "falta" | "justificada";

const LEITURAS: Record<Marca, string> = {
  presente: "Presente",
  falta: "Falta",
  justificada: "Falta justificada",
};

export function coresDaMarca(tema: Theme, marca: Marca) {
  if (marca === "presente") return { bgcolor: cor.presente, color: cor.naPresente };
  const { main, contrastText } = tema.vars.palette[marca];
  return { bgcolor: main, color: contrastText };
}

export function EtiquetaMarca({ marca }: { marca: Marca }) {
  return (
    <Box
      component="span"
      title={LEITURAS[marca]}
      aria-hidden="true"
      sx={(tema) => ({
        flexShrink: 0,
        minWidth: 34,
        px: espaco.sm,
        py: "3px",
        borderRadius: raio.sm,
        textAlign: "center",
        ...tipo.rotuloMedio,
        fontWeight: 600,
        ...coresDaMarca(tema, marca),
        "@media (forced-colors: active)": { border: "1px solid CanvasText" },
      })}
    >
      {marca === "presente" ? "P" : "F"}
    </Box>
  );
}
