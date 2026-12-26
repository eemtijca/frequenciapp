// Marca do aplicativo no topo do trilho lateral e na barra superior do celular.
import Box from "@mui/material/Box";
import { Logotipo } from "@/components/ui/mui/logotipo";
import { cor, espaco, familia, tipo, truncar } from "@/theme/sistema";

/** Logotipo de 36 px e nome em título grande, no topo do trilho. */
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

/** Logotipo de 32 px e título da barra do celular. */
export function MarcaCompacta({ titulo = "FrequenciApp" }: { titulo?: string }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: espaco.sm, minWidth: 0 }}>
      <Logotipo tamanho={32} raio={12} alt="" />
      <Box
        component="p"
        sx={{
          ...tipo.tituloGrande,
          fontFamily: familia.display,
          color: cor.naSuperficie,
          ...truncar,
          "@media (max-width:359.95px)": { fontSize: tipo.tituloMedio.fontSize },
        }}
      >
        {titulo}
      </Box>
    </Box>
  );
}
