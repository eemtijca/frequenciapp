// Dados a conferir antes de confirmar: um rótulo e um valor por linha.
import Box from "@mui/material/Box";
import { cor, espaco, raio, tabular, tipo } from "@/theme/sistema";

/** Itens sem valor não aparecem. */
export function ListaDados({
  itens,
}: {
  itens: [rotulo: string, valor: string | false | null | undefined][];
}) {
  return (
    <Box
      component="dl"
      sx={{
        m: 0,
        px: espaco.md,
        border: `1px solid ${cor.contornoVariante}`,
        borderRadius: raio.md,
        bgcolor: cor.fundoRealce,
      }}
    >
      {itens.map(([rotulo, valor]) =>
        valor ? (
          <Box
            key={rotulo}
            sx={{
              display: "grid",
              gridTemplateColumns: "6.5rem minmax(0, 1fr)",
              gap: espaco.md,
              py: espaco.sm,
              "& + &": { borderTop: `1px solid ${cor.contornoVariante}` },
              ...tipo.corpoMedio,
              ...tabular,
            }}
          >
            <Box component="dt" sx={{ color: cor.naSuperficieVariante }}>
              {rotulo}
            </Box>
            <Box component="dd" sx={{ m: 0, fontWeight: 500, overflowWrap: "anywhere" }}>
              {valor}
            </Box>
          </Box>
        ) : null,
      )}
    </Box>
  );
}
