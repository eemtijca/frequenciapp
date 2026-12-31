// Proporção entre faltas sem justificativa, justificadas e presenças, em uma barra fina.
import Box from "@mui/material/Box";
import { cor, raio } from "@/theme/sistema";

interface Props {
  semJustificativa: number;
  justificadas: number;
  presentes: number;
}

export function BarraMarcas({ semJustificativa, justificadas, presentes }: Props) {
  return (
    <Box
      role="img"
      aria-label={`${semJustificativa} ${semJustificativa === 1 ? "falta" : "faltas"} sem justificativa, ${justificadas} ${justificadas === 1 ? "justificada" : "justificadas"} e ${presentes} ${presentes === 1 ? "presente" : "presentes"}`}
      sx={{
        display: "flex",
        gap: "2px",
        height: 6,
        overflow: "hidden",
        borderRadius: raio.pilula,
        bgcolor: cor.fundoTrilha,
        "& > span": { flexBasis: 0 },
        "@media (forced-colors: active)": { border: "1px solid CanvasText" },
      }}
    >
      {(
        [
          [semJustificativa, "falta.main"],
          [justificadas, "justificada.main"],
          [presentes, "primary.main"],
        ] as const
      ).map(([valor, fundo]) =>
        valor > 0 ? (
          <Box
            key={fundo}
            component="span"
            sx={{ flexGrow: valor, bgcolor: fundo, borderRadius: "2px" }}
          />
        ) : null,
      )}
    </Box>
  );
}
