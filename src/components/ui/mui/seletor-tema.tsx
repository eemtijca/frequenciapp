"use client";

// Seletor de tema com as três opções do Material UI e hidratação segura.
import { useId, useState, useSyncExternalStore } from "react";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import { useColorScheme, type SxProps, type Theme } from "@mui/material/styles";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { BotaoIcone } from "./botao";
import { Simbolo, iconeSimbolo, type ComponenteSimbolo } from "./simbolo";

type ModoTema = "light" | "dark" | "system";

interface OpcaoTema {
  valor: ModoTema;
  rotulo: string;
  Icone: ComponenteSimbolo;
}

const OPCAO_SISTEMA: OpcaoTema = {
  valor: "system",
  rotulo: "Sistema",
  Icone: iconeSimbolo("monitor", { peso: 600 }),
};

const OPCOES: readonly OpcaoTema[] = [
  OPCAO_SISTEMA,
  { valor: "light", rotulo: "Claro", Icone: iconeSimbolo("light_mode", { peso: 600 }) },
  { valor: "dark", rotulo: "Escuro", Icone: iconeSimbolo("dark_mode", { peso: 600 }) },
];

const assinarMontagem = () => () => undefined;
const obterMontado = () => true;
const obterNaoMontado = () => false;

function normalizarModo(valor: string | undefined): ModoTema {
  return valor === "light" || valor === "dark" || valor === "system" ? valor : "system";
}

/** Menu de três opções de tema, com o modo de cor do Material UI como fonte única. */
export function SeletorTema({ sx }: { sx?: SxProps<Theme> }) {
  const { mode, setMode } = useColorScheme();
  const [ancora, setAncora] = useState<HTMLElement | null>(null);
  const idGatilho = useId();
  const idMenu = useId();
  const aberto = ancora !== null;
  // O tema só é conhecido depois da montagem: evita divergência de hidratação.
  const montado = useSyncExternalStore(assinarMontagem, obterMontado, obterNaoMontado);
  const preferencia = montado ? normalizarModo(mode) : "system";
  const atual = OPCOES.find((opcao) => opcao.valor === preferencia) ?? OPCAO_SISTEMA;
  const IconeAtual = atual.Icone;

  return (
    <>
      <BotaoIcone
        id={idGatilho}
        rotulo={montado ? `Tema: ${atual.rotulo}. Alterar tema` : "Alterar tema"}
        icone={<IconeAtual fontSize={18} />}
        variante="neutro"
        tamanho="pequeno"
        aria-haspopup="menu"
        aria-expanded={aberto}
        aria-controls={aberto ? idMenu : undefined}
        onClick={(evento) => setAncora(evento.currentTarget)}
        sx={sx}
      />
      <Menu
        id={idMenu}
        anchorEl={ancora}
        open={aberto}
        onClose={() => setAncora(null)}
        aria-labelledby={idGatilho}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{
          list: {
            role: "radiogroup",
            "aria-label": "Tema do aplicativo",
            sx: { minWidth: 180 },
          },
        }}
      >
        {OPCOES.map(({ valor, rotulo, Icone }) => {
          const ativo = preferencia === valor;
          return (
            <MenuItem
              key={valor}
              role="radio"
              aria-checked={ativo}
              selected={ativo}
              onClick={() => {
                setMode(valor);
                setAncora(null);
              }}
              sx={{ minHeight: TOKENS_LAYOUT.lista.umaLinha }}
            >
              <ListItemIcon>
                <Icone fontSize="small" />
              </ListItemIcon>
              <ListItemText>{rotulo}</ListItemText>
              {ativo ? <Simbolo nome="check" tamanho={18} sx={{ color: "primary.main" }} /> : null}
            </MenuItem>
          );
        })}
      </Menu>
    </>
  );
}
