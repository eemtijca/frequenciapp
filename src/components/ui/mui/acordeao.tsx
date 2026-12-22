"use client";

// Acordeão MUI com título, resumo, conteúdo e vínculo ARIA entre cabeçalho e região.
import { useId, type ReactNode } from "react";
import Accordion from "@mui/material/Accordion";
import AccordionDetails from "@mui/material/AccordionDetails";
import AccordionSummary from "@mui/material/AccordionSummary";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { Simbolo } from "./simbolo";

export type NivelTituloAcordeao = "h2" | "h3" | "h4" | "h5" | "h6";

interface AcordeaoProps {
  titulo: string;
  resumo?: ReactNode;
  children: ReactNode;
  aberto?: boolean;
  onChange?: (aberto: boolean) => void;
  nivelTitulo?: NivelTituloAcordeao;
  /** "perigo" contorna o acordeão em vermelho, para ações destrutivas. */
  tom?: "padrao" | "perigo";
}

export function Acordeao({
  titulo,
  resumo,
  children,
  aberto,
  onChange,
  nivelTitulo = "h3",
  tom = "padrao",
}: AcordeaoProps) {
  const baseId = useId();
  const idCabecalho = `${baseId}-cabecalho`;
  const idConteudo = `${baseId}-conteudo`;
  const idResumo = `${baseId}-resumo`;

  return (
    <Accordion
      expanded={aberto}
      onChange={(_evento, expandido) => onChange?.(expandido)}
      slotProps={{ heading: { component: nivelTitulo } }}
      sx={{ minWidth: 0, ...(tom === "perigo" && { borderColor: "error.main" }) }}
    >
      <AccordionSummary
        id={idCabecalho}
        aria-controls={idConteudo}
        aria-describedby={resumo ? idResumo : undefined}
        expandIcon={<Simbolo nome="keyboard_arrow_down" />}
        sx={{ minHeight: TOKENS_LAYOUT.lista.duasLinhas }}
      >
        <Stack component="span" sx={{ minWidth: 0 }}>
          <Typography component="span" variant="subtitle1">
            {titulo}
          </Typography>
          {resumo ? (
            <Typography
              id={idResumo}
              component="span"
              variant="body2"
              sx={{
                color: "text.secondary",
                // Selos lado a lado no resumo ganham o mesmo respiro de um grupo de selos.
                "& > .MuiChip-root": { marginBlock: "2px" },
                "& > .MuiChip-root:not(:last-child)": { marginInlineEnd: 1 },
              }}
            >
              {resumo}
            </Typography>
          ) : null}
        </Stack>
      </AccordionSummary>
      <AccordionDetails>{children}</AccordionDetails>
    </Accordion>
  );
}
