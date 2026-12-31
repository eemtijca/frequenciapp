"use client";

// Menu único de aparência para a tela do diretor.
import { useId, useState } from "react";
import Box from "@mui/material/Box";
import Menu from "@mui/material/Menu";
import type { SxProps, Theme } from "@mui/material/styles";
import { BotaoIcone } from "@/components/ui/mui/botao";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { espaco } from "@/theme/sistema";
import { PreferenciasAparencia } from "./preferencias-aparencia";

export function SeletorAparencia({ sx }: { sx?: SxProps<Theme> }) {
  const [ancora, setAncora] = useState<HTMLElement | null>(null);
  const id = useId();
  const aberto = ancora !== null;

  return (
    <>
      <BotaoIcone
        rotulo="Aparência"
        title="Aparência"
        variante="texto"
        icone={<Simbolo nome="palette" />}
        aria-haspopup="menu"
        aria-expanded={aberto}
        aria-controls={aberto ? id : undefined}
        onClick={(evento) => setAncora(evento.currentTarget)}
        sx={sx}
      />
      <Menu
        variant="menu"
        anchorEl={ancora}
        open={aberto}
        onClose={() => setAncora(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{ list: { id, "aria-label": "Aparência", sx: { p: 0 } } }}
      >
        <Box
          component="li"
          role="presentation"
          sx={{ width: "min(288px, calc(100vw - 32px))", p: espaco.md }}
        >
          <PreferenciasAparencia />
        </Box>
      </Menu>
    </>
  );
}
