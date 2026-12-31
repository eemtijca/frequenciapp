// Marca do aplicativo no topo do menu lateral.
import Box from "@mui/material/Box";
import { Logotipo } from "@/components/ui/mui/logotipo";
import { cor, espaco, familia, tipo } from "@/theme/sistema";

/** Logotipo de 36 px e nome em título grande, no topo do menu lateral. */
export function MarcaTrilho() {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: espaco.md,
        px: espaco.sm,
        py: espaco.xs,
        flexShrink: 0,
      }}
    >
      <Logotipo tamanho={36} raio={12} alt="" />
      <Box
        component="span"
        sx={{ ...tipo.tituloGrande, fontFamily: familia.display, color: cor.naSuperficie }}
      >
        FrequenciApp
      </Box>
    </Box>
  );
}
