// Escolhas da folha mensal no diálogo de download: alcance, mês aberto e dias
// letivos sem chamada.
import Box from "@mui/material/Box";
import Checkbox from "@mui/material/Checkbox";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormLabel from "@mui/material/FormLabel";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { diaEMes } from "@/domain/folha-mensal";

export type AlcanceDaFolha = "turma" | "todas";

export interface AvisoDaTurma {
  turma: string;
  semChamada: boolean;
  diasSemChamada: string[];
}

interface Props {
  periodo: string;
  turma: string;
  alcance: AlcanceDaFolha;
  onAlcance: (alcance: AlcanceDaFolha) => void;
  mesAberto: boolean;
  confirmado: boolean;
  onConfirmado: (confirmado: boolean) => void;
  avisos: AvisoDaTurma[];
  desabilitado: boolean;
}

export default function OpcoesFolhaMensal({
  periodo,
  turma,
  alcance,
  onAlcance,
  mesAberto,
  confirmado,
  onConfirmado,
  avisos,
  desabilitado,
}: Props) {
  return (
    <Stack spacing={1}>
      <FormControl
        component="fieldset"
        disabled={desabilitado}
        sx={{ border: 0, m: 0, p: 0, minWidth: 0 }}
      >
        <FormLabel component="legend">Folha de {periodo}</FormLabel>
        <RadioGroup
          value={alcance}
          onChange={(evento) => onAlcance(evento.target.value === "todas" ? "todas" : "turma")}
        >
          <FormControlLabel value="turma" control={<Radio />} label={`Esta turma (${turma})`} />
          <FormControlLabel value="todas" control={<Radio />} label="Todas as turmas" />
        </RadioGroup>
      </FormControl>
      {avisos.length > 0 ? (
        <Box>
          <Typography variant="body2">Dias letivos sem chamada não viram coluna.</Typography>
          <Box
            component="ul"
            aria-label="Turmas com dia letivo sem chamada"
            tabIndex={0}
            sx={{ m: 0, pl: 2.5, maxHeight: 120, overflowY: "auto" }}
          >
            {avisos.map((aviso) => (
              <Typography component="li" variant="caption" key={aviso.turma}>
                {aviso.turma}:{" "}
                {aviso.semChamada
                  ? "sem chamada no mês, fica sem folha"
                  : aviso.diasSemChamada.map(diaEMes).join(", ")}
              </Typography>
            ))}
          </Box>
        </Box>
      ) : null}
      {mesAberto ? (
        <FormControlLabel
          control={
            <Checkbox
              checked={confirmado}
              disabled={desabilitado}
              onChange={(evento) => onConfirmado(evento.target.checked)}
            />
          }
          label="O mês ainda está aberto. Gerar a folha parcial."
        />
      ) : null}
    </Stack>
  );
}
