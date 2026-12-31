// Próximas provas bimestrais da turma consultada em Horários, agrupadas por data.
import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { rotuloDataCurta, rotuloDiaSemana } from "@/domain/frequencia";
import {
  provasPorDia,
  proximasProvasDaTurma,
  type ProvaBimestral,
} from "@/domain/provas-bimestrais";
import { comMaiuscula } from "@/domain/texto";
import { Cartao, CartaoCabecalho } from "@/components/ui/mui/cartao";
import { Selo } from "@/components/ui/mui/selo";
import { Simbolo } from "../ui/mui/simbolo";

interface Props {
  provas: readonly ProvaBimestral[];
  turmaId: string | undefined;
  turmaRotulo: string;
  diaCorrente: string;
}

/** Some quando a turma não tem prova de hoje em diante. */
export default function CartaoProvasBimestrais({
  provas,
  turmaId,
  turmaRotulo,
  diaCorrente,
}: Props) {
  const dias = provasPorDia(proximasProvasDaTurma(provas, turmaId, diaCorrente));
  if (dias.length === 0) return null;

  return (
    <Cartao component="section" aria-label={`Provas bimestrais de ${turmaRotulo}`} sx={{ p: 0 }}>
      <CartaoCabecalho titulo="Provas bimestrais" />
      <List disablePadding>
        {dias.map((grupo, indice) => (
          <ListItem
            key={grupo.dia}
            divider={indice < dias.length - 1}
            sx={{ display: "block", px: "var(--cartao-padding)", py: 1 }}
          >
            <Stack
              direction="row"
              spacing={1}
              useFlexGap
              sx={{ alignItems: "center", flexWrap: "wrap" }}
            >
              <Typography component="h3" variant="subtitle2">
                {comMaiuscula(rotuloDiaSemana(grupo.dia))}, {rotuloDataCurta(grupo.dia)}
              </Typography>
              {grupo.dia === diaCorrente ? <Selo rotulo="hoje" tom="sucesso" /> : null}
            </Stack>
            <List disablePadding>
              {grupo.provas.map((prova) => (
                <ListItem
                  key={prova.id}
                  disableGutters
                  sx={{
                    flexDirection: { xs: "column", sm: "row" },
                    alignItems: { xs: "stretch", sm: "baseline" },
                    gap: { xs: 0.5, sm: 2 },
                    py: 0.5,
                  }}
                >
                  <Typography
                    variant="body2"
                    sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}
                  >
                    {prova.disciplina}
                  </Typography>
                  <Stack direction="row" spacing={0.5} sx={{ alignItems: "center", flexShrink: 0 }}>
                    <Simbolo nome="schedule" tamanho={14} sx={{ color: "text.secondary" }} />
                    <Typography
                      variant="caption"
                      sx={{
                        color: "text.secondary",
                        fontVariantNumeric: "tabular-nums",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {prova.inicio} às {prova.fim}
                    </Typography>
                  </Stack>
                </ListItem>
              ))}
            </List>
          </ListItem>
        ))}
      </List>
    </Cartao>
  );
}
