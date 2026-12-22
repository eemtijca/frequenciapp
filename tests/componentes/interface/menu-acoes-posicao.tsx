// Monta menus reais junto de uma barra inferior e de um trilho sintéticos para medir a posição.
import { createRoot } from "react-dom/client";
import Box from "@mui/material/Box";
import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider } from "@mui/material/styles";
import { MenuAcoesLinha } from "@/components/ui/mui/menu-acoes-linha";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { tema } from "@/theme/tema";

const acoes = [
  { chave: "editar", rotulo: "Editar", icone: "edit", executar: () => {} },
  { chave: "remover", rotulo: "Remover", icone: "delete", perigo: true, executar: () => {} },
];

const raiz = document.getElementById("root");
if (!raiz) throw new Error("Raiz da fixture ausente");
createRoot(raiz).render(
  <ThemeProvider theme={tema} defaultMode="light" disableTransitionOnChange>
    <CssBaseline enableColorScheme />
    <Box
      component="nav"
      aria-label="Trilho lateral"
      data-testid="trilho"
      sx={{
        display: { xs: "none", lg: "block" },
        position: "fixed",
        inset: "0 auto 0 0",
        width: `${TOKENS_LAYOUT.gaveta}px`,
        zIndex: 1100,
        bgcolor: "background.paper",
      }}
    />
    <Box
      component="nav"
      aria-label="Barra inferior"
      data-testid="barra"
      sx={{
        display: { xs: "block", lg: "none" },
        position: "fixed",
        inset: "auto 0 0 0",
        height: `${TOKENS_LAYOUT.barra.inferior}px`,
        zIndex: 1100,
        bgcolor: "background.paper",
      }}
    />
    <Box sx={{ ml: { lg: `${TOKENS_LAYOUT.gaveta}px` }, minHeight: "100vh" }}>
      <Box
        sx={{
          display: { xs: "block", lg: "none" },
          position: "fixed",
          left: 24,
          bottom: `${TOKENS_LAYOUT.barra.inferior + 102}px`,
          width: TOKENS_LAYOUT.alvoToque,
          height: TOKENS_LAYOUT.alvoToque,
        }}
      >
        <MenuAcoesLinha rotulo="Ações móveis" itens={acoes} />
      </Box>
      <Box
        sx={{
          display: { xs: "none", lg: "block" },
          position: "fixed",
          top: 160,
          left: `${TOKENS_LAYOUT.gaveta + 24}px`,
          width: TOKENS_LAYOUT.alvoToque,
          height: TOKENS_LAYOUT.alvoToque,
        }}
      >
        <MenuAcoesLinha rotulo="Ações da aula" alinhamento="esquerda" itens={acoes} />
      </Box>
    </Box>
  </ThemeProvider>,
);
