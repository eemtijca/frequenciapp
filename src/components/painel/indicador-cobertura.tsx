// Cobertura das chamadas com barra ponderada pelos alunos e pendências por turma.
import { useId } from "react";
import Accordion from "@mui/material/Accordion";
import AccordionDetails from "@mui/material/AccordionDetails";
import AccordionSummary from "@mui/material/AccordionSummary";
import Box from "@mui/material/Box";
import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import type { CoberturaTurmaDia } from "@/domain/relatorios";
import { BarraProgresso } from "@/components/ui/mui/barra-progresso";
import { CartaoTitulo } from "@/components/ui/mui/cartao";
import { Selo } from "@/components/ui/mui/selo";
import { FAMILIA_DISPLAY } from "@/theme/tipografia";
import { IndicadorFeriado } from "@/components/painel/indicador-feriado";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { Simbolo } from "../ui/mui/simbolo";

const TEXTO_OCULTO = {
  position: "absolute",
  width: "1px",
  height: "1px",
  padding: 0,
  margin: "-1px",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
} as const;

interface Props {
  turmas: CoberturaTurmaDia[];
  escopo: string;
  feriado?: string;
  carregando: boolean;
}

export function IndicadorCobertura({ turmas, escopo, feriado, carregando }: Props) {
  const descricaoId = useId();
  const esperados = turmas.reduce((total, item) => total + item.esperados, 0);
  const registrados = turmas.reduce(
    (total, item) => total + (item.concluida ? item.esperados : 0),
    0,
  );
  const turmasPendentes = turmas.filter((item) => !item.concluida).map((item) => item.turma);
  const progresso =
    esperados > 0 ? Math.min(100, Math.max(0, Math.floor((registrados * 100) / esperados))) : 0;
  const contagem = `${registrados} de ${esperados} alunos com chamada salva`;

  return (
    <Stack role="group" aria-label="Cobertura do dia" aria-busy={carregando} spacing={1}>
      <Stack
        direction={{ xs: "column", sm: "row" }}
        spacing={1}
        sx={{ alignItems: "flex-start", justifyContent: "space-between" }}
      >
        <Box sx={{ minWidth: 0 }}>
          <CartaoTitulo>Cobertura do dia</CartaoTitulo>
          <Typography variant="caption" color="text.secondary">
            {escopo}
          </Typography>
        </Box>
        {!carregando && !feriado && esperados > 0 && turmasPendentes.length === 0 && (
          <Selo rotulo="Concluída" tom="sucesso" sx={{ flexShrink: 0 }} />
        )}
        {!carregando && !feriado && turmasPendentes.length > 0 && (
          <Selo
            rotulo={`${turmasPendentes.length} ${turmasPendentes.length === 1 ? "pendente" : "pendentes"}`}
            tom="atencao"
            sx={{ flexShrink: 0 }}
          />
        )}
      </Stack>
      {feriado ? (
        <>
          <IndicadorFeriado nome={feriado} />
          <Typography sx={TEXTO_OCULTO}>Não há chamadas pendentes nesta data.</Typography>
        </>
      ) : carregando ? (
        <Skeleton variant="rounded" width="100%" height={64} />
      ) : (
        <>
          <Stack spacing={1}>
            <Typography
              aria-hidden="true"
              variant="h3"
              component="p"
              sx={{
                fontFamily: FAMILIA_DISPLAY,
                fontSize: 30,
                lineHeight: 1.15,
                fontVariantNumeric: "tabular-nums",
                fontWeight: 700,
                color: "text.primary",
              }}
            >
              {progresso}%
            </Typography>
            <BarraProgresso
              valor={progresso}
              rotulo="Alunos com chamada salva"
              descricao={esperados > 0 ? contagem : "Nenhum aluno ativo cadastrado"}
              descritoPor={esperados > 0 ? descricaoId : undefined}
              testId="cobertura-preenchida"
            />
            <Typography id={descricaoId} sx={TEXTO_OCULTO}>
              {turmas
                .map((item) => `${item.turma.rotulo}: ${item.concluida ? "concluída" : "pendente"}`)
                .join("; ")}
            </Typography>
            {esperados > 0 && (
              <Typography variant="caption" color="text.secondary">
                {contagem}
              </Typography>
            )}
            {esperados === 0 ? (
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                Sem alunos
              </Typography>
            ) : null}
          </Stack>
          {esperados > 0 && turmasPendentes.length > 0 && (
            <Accordion
              disableGutters
              elevation={0}
              sx={{
                "&:before": { display: "none" },
                backgroundColor: "transparent",
              }}
            >
              <AccordionSummary
                expandIcon={<Simbolo nome="keyboard_arrow_down" />}
                sx={{ px: 0.5, minHeight: TOKENS_LAYOUT.alvoToque }}
              >
                <Stack direction="row" spacing={0.75} sx={{ alignItems: "center", minWidth: 0 }}>
                  <Simbolo nome="schedule" tamanho={16} />
                  <Typography variant="caption" sx={{ color: "falta.texto" }}>
                    {turmasPendentes.length}{" "}
                    {turmasPendentes.length === 1 ? "turma pendente" : "turmas pendentes"}
                  </Typography>
                </Stack>
              </AccordionSummary>
              <AccordionDetails sx={{ px: 0.5, pt: 0, mb: 0 }}>
                <Box
                  component="ul"
                  sx={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 0.75,
                    listStyle: "none",
                    m: 0,
                    p: 0,
                  }}
                >
                  {turmasPendentes.map((turma) => (
                    <Box
                      component="li"
                      key={turma.id}
                      sx={(theme) => ({
                        px: 1,
                        py: 0.5,
                        borderRadius: 1,
                        backgroundColor: theme.vars.palette.falta.fraco,
                        color: theme.vars.palette.falta.texto,
                        fontSize: "0.75rem",
                        fontWeight: 500,
                      })}
                    >
                      {turma.rotulo}
                    </Box>
                  ))}
                </Box>
              </AccordionDetails>
            </Accordion>
          )}
        </>
      )}
    </Stack>
  );
}
