// Customizações de componentes do tema, adaptadas dos templates oficiais
// shared-theme e dashboard do MUI v9.5.0, sem nenhum pacote Pro.
import type { KeyboardEvent } from "react";
import { alpha, type Components, type Theme } from "@mui/material/styles";
import { buttonBaseClasses } from "@mui/material/ButtonBase";
import { chipClasses } from "@mui/material/Chip";
import { inputBaseClasses } from "@mui/material/InputBase";
import { listItemButtonClasses } from "@mui/material/ListItemButton";
import { menuItemClasses } from "@mui/material/MenuItem";
import { outlinedInputClasses } from "@mui/material/OutlinedInput";
import { selectClasses } from "@mui/material/Select";
import { svgIconClasses } from "@mui/material/SvgIcon";
import { switchClasses } from "@mui/material/Switch";
import { tabClasses } from "@mui/material/Tab";
import { toggleButtonClasses } from "@mui/material/ToggleButton";
import { toggleButtonGroupClasses } from "@mui/material/ToggleButtonGroup";
import { axisClasses, chartsGridClasses, legendClasses } from "@mui/x-charts";
import type { ChartsComponents } from "@mui/x-charts/themeAugmentation";
import {
  monthCalendarClasses,
  pickerDayClasses,
  pickersOutlinedInputClasses,
  yearCalendarClasses,
} from "@mui/x-date-pickers";
import type { PickerComponents } from "@mui/x-date-pickers/themeAugmentation";
import { azul, brand, cinza, laranja, verde, vermelho } from "./paleta";
import { RAIOS, TOKENS_LAYOUT } from "./layout";
import { obterRaizFlutuante } from "./camada-modal";
import { cor } from "./sistema";
import { ESPACO_PALAVRAS_PEQUENO } from "./tipografia";
import { elementoSimbolo, iconeSimbolo } from "@/components/ui/mui/simbolo";

const ANEL_FOCO = (tema: Theme) =>
  `${TOKENS_LAYOUT.campo.foco}px solid ${tema.vars.palette.primary.main}`;
/** Em cores forçadas, o anel usa a cor de destaque do sistema e fica mais espesso. */
const ANEL_FOCO_FORCADO = "3px solid Highlight";

const inputs: Components<Theme> = {
  MuiButtonBase: {
    defaultProps: {
      disableTouchRipple: true,
      disableRipple: true,
    },
    styleOverrides: {
      root: ({ theme }) => ({
        boxSizing: "border-box",
        transition: theme.transitions.create(["background-color", "border-color", "color"], {
          duration: 100,
        }),
        [`&.${buttonBaseClasses.focusVisible}`]: {
          outline: ANEL_FOCO(theme),
          outlineOffset: 2,
          "@media (forced-colors: active)": { outline: ANEL_FOCO_FORCADO },
        },
        "&[data-dia]:focus-visible": {
          outline: ANEL_FOCO(theme),
          outlineOffset: 2,
          "@media (forced-colors: active)": { outline: ANEL_FOCO_FORCADO },
        },
      }),
    },
  },
  MuiButton: {
    styleOverrides: {
      root: ({ theme }) => ({
        boxShadow: "none",
        borderRadius: theme.shape.borderRadius,
        textTransform: "none",
        fontWeight: theme.typography.fontWeightMedium,
        variants: [
          {
            props: { size: "small" },
            style: { height: TOKENS_LAYOUT.botao.pequeno, padding: "8px 12px" },
          },
          {
            props: { size: "medium" },
            style: { height: TOKENS_LAYOUT.botao.medio, padding: "8px 16px" },
          },
          {
            props: { color: "inherit", variant: "contained" },
            style: {
              color: cinza[800],
              backgroundColor: cinza[100],
              border: `1px solid ${theme.vars.palette.bordaControle}`,
              "&:hover": { backgroundColor: cinza[200], boxShadow: "none" },
              "&:active": { backgroundColor: cinza[300] },
              ...theme.applyStyles("dark", {
                color: cinza[50],
                backgroundColor: cinza[800],
                "&:hover": { backgroundColor: cinza[700] },
                "&:active": { backgroundColor: cinza[600] },
              }),
              "&.Mui-disabled": {
                background: `${theme.vars.palette.action.disabledBackground} !important`,
                border: `1px solid ${theme.vars.palette.action.disabledBackground} !important`,
                color: theme.vars.palette.text.disabled,
                boxShadow: "none",
              },
            },
          },
          {
            props: ({ color, variant }) =>
              variant === "contained" && (color === "primary" || color === "secondary"),
            style: {
              color: brand[50],
              backgroundColor: brand[700],
              backgroundImage: "none",
              border: `1px solid ${brand[600]}`,
              boxShadow: "none",
              "&:hover": { backgroundColor: brand[800], boxShadow: "none" },
              "&:active": { backgroundColor: brand[900] },
            },
          },
          {
            props: { color: "error", variant: "contained" },
            style: {
              color: vermelho[50],
              backgroundColor: vermelho[400],
              border: `1px solid ${vermelho[400]}`,
              "&:hover": { backgroundColor: vermelho[500], boxShadow: "none" },
              "&:active": { backgroundColor: vermelho[600] },
              ...theme.applyStyles("dark", {
                backgroundColor: vermelho[500],
                borderColor: vermelho[500],
                "&:hover": { backgroundColor: vermelho[600] },
                "&:active": { backgroundColor: vermelho[700] },
              }),
            },
          },
          {
            props: { variant: "outlined" },
            style: {
              color: theme.vars.palette.text.primary,
              border: `1px solid ${theme.vars.palette.bordaControle}`,
              backgroundColor: alpha(cinza[50], 0.3),
              "&:hover": {
                backgroundColor: cinza[100],
                borderColor: cinza[300],
              },
              "&:active": { backgroundColor: cinza[200] },
              ...theme.applyStyles("dark", {
                backgroundColor: cinza[800],
                borderColor: cinza[700],
                "&:hover": {
                  backgroundColor: cinza[900],
                  borderColor: cinza[600],
                },
                "&:active": { backgroundColor: cinza[900] },
              }),
            },
          },
          {
            props: { color: "secondary", variant: "outlined" },
            style: {
              color: brand[700],
              border: `1px solid ${brand[200]}`,
              backgroundColor: brand[50],
              "&:hover": {
                backgroundColor: brand[100],
                borderColor: brand[400],
              },
              "&:active": { backgroundColor: alpha(brand[200], 0.7) },
              ...theme.applyStyles("dark", {
                color: brand[50],
                borderColor: brand[900],
                backgroundColor: alpha(brand[900], 0.3),
                "&:hover": {
                  borderColor: brand[700],
                  backgroundColor: alpha(brand[900], 0.6),
                },
                "&:active": { backgroundColor: alpha(brand[900], 0.5) },
              }),
            },
          },
          {
            props: { variant: "text" },
            style: {
              color: cinza[600],
              "&:hover": { backgroundColor: cinza[100] },
              "&:active": { backgroundColor: cinza[200] },
              ...theme.applyStyles("dark", {
                color: cinza[50],
                "&:hover": { backgroundColor: cinza[700] },
                "&:active": { backgroundColor: alpha(cinza[700], 0.7) },
              }),
            },
          },
          {
            props: { color: "secondary", variant: "text" },
            style: {
              color: brand[700],
              "&:hover": { backgroundColor: alpha(brand[100], 0.5) },
              "&:active": { backgroundColor: alpha(brand[200], 0.7) },
              ...theme.applyStyles("dark", {
                color: brand[100],
                "&:hover": { backgroundColor: alpha(brand[900], 0.5) },
                "&:active": { backgroundColor: alpha(brand[900], 0.3) },
              }),
            },
          },
        ],
      }),
    },
  },
  MuiIconButton: {
    styleOverrides: {
      root: ({ theme }) => ({
        boxShadow: "none",
        borderRadius: theme.shape.borderRadius,
        color: theme.vars.palette.text.primary,
        border: "1px solid transparent",
        backgroundColor: "transparent",
        "&:hover": {
          backgroundColor: theme.vars.palette.action.hover,
          borderColor: "transparent",
        },
        "&:active": { backgroundColor: theme.vars.palette.action.selected },
        variants: [
          {
            props: { size: "small" },
            style: {
              width: TOKENS_LAYOUT.botao.pequeno,
              height: TOKENS_LAYOUT.botao.pequeno,
              padding: 4,
              [`& .${svgIconClasses.root}`]: { fontSize: "1rem" },
            },
          },
          {
            props: { size: "medium" },
            style: {
              width: TOKENS_LAYOUT.botao.medio,
              height: TOKENS_LAYOUT.botao.medio,
              minWidth: 44,
              minHeight: 44,
            },
          },
        ],
      }),
    },
  },
  MuiToggleButtonGroup: {
    styleOverrides: {
      root: ({ theme }) => ({
        borderRadius: RAIOS.dialogo,
        boxShadow: `0 4px 16px ${alpha(cinza[400], 0.2)}`,
        [`& .${toggleButtonGroupClasses.selected}`]: { color: brand[600] },
        ...theme.applyStyles("dark", {
          [`& .${toggleButtonGroupClasses.selected}`]: { color: "#fff" },
          boxShadow: `0 4px 16px ${alpha(brand[700], 0.5)}`,
        }),
      }),
    },
  },
  MuiToggleButton: {
    styleOverrides: {
      root: ({ theme }) => ({
        minHeight: TOKENS_LAYOUT.alvoToque,
        padding: "12px 16px",
        textTransform: "none",
        borderRadius: RAIOS.dialogo,
        fontWeight: 500,
        ...theme.applyStyles("dark", {
          color: cinza[400],
          boxShadow: "0 4px 16px rgba(0, 0, 0, 0.5)",
          [`&.${toggleButtonClasses.selected}`]: { color: brand[300] },
        }),
      }),
    },
  },
  MuiInputBase: {
    styleOverrides: {
      root: { border: "none" },
      input: ({ theme }) => ({
        "&::placeholder": {
          opacity: 1,
          color: theme.vars.palette.text.secondary,
        },
      }),
    },
  },
  MuiOutlinedInput: {
    styleOverrides: {
      root: ({ theme }) => ({
        minHeight: TOKENS_LAYOUT.campo.medio,
        borderRadius: TOKENS_LAYOUT.campo.raio,
        backgroundColor: theme.vars.palette.background.paper,
        [`& .${outlinedInputClasses.notchedOutline}`]: {
          borderColor: theme.vars.palette.bordaControle,
          borderRadius: TOKENS_LAYOUT.campo.raio,
        },
        "&:hover:not(.Mui-error, .Mui-focused, .Mui-disabled) .MuiOutlinedInput-notchedOutline": {
          borderColor: cinza[600],
        },
        [`&.${outlinedInputClasses.focused}`]: {
          outline: ANEL_FOCO(theme),
          outlineOffset: 2,
          [`& .${outlinedInputClasses.notchedOutline}`]: {
            borderColor: theme.vars.palette.primary.main,
            borderWidth: 1,
          },
        },
        [`&.${outlinedInputClasses.error}`]: {
          [`& .${outlinedInputClasses.notchedOutline}`]: {
            borderColor: theme.vars.palette.error.main,
          },
        },
        // No claro, action.disabled coincide com o fio do controle; o desabilitado recua.
        [`&.${outlinedInputClasses.disabled} .${outlinedInputClasses.notchedOutline}`]: {
          borderColor: cinza[300],
        },
        "&.MuiInputBase-multiline": { height: "auto", padding: 0 },
        [`&.${inputBaseClasses.sizeSmall} .${outlinedInputClasses.input}`]: {
          paddingBlock: "7px",
        },
        // Em telas de toque, a caixa inteira vira alvo de 48 dp; com ponteiro fino, vale a medida da referência.
        // O próprio controle (entrada ou combobox) chega a 48 px; a borda fica por fora.
        "@media (pointer: coarse)": {
          "&&:not(.MuiInputBase-multiline)": { minHeight: TOKENS_LAYOUT.alvoToque },
          [`&&:not(.MuiInputBase-multiline) .${outlinedInputClasses.input}`]: {
            paddingBlock: "13px",
          },
        },
        ...theme.applyStyles("dark", {
          "&:hover:not(.Mui-error, .Mui-focused, .Mui-disabled) .MuiOutlinedInput-notchedOutline": {
            borderColor: cinza[400],
          },
          [`&.${outlinedInputClasses.error} .${outlinedInputClasses.notchedOutline}`]: {
            borderColor: theme.vars.palette.error.light,
          },
          // O escuro preserva o fio desabilitado padrão do MUI, já distinto do controle.
          [`&.${outlinedInputClasses.disabled} .${outlinedInputClasses.notchedOutline}`]: {
            borderColor: theme.vars.palette.action.disabled,
          },
        }),
        variants: [
          {
            props: { size: "small" },
            style: { minHeight: TOKENS_LAYOUT.campo.pequeno },
          },
          {
            props: { size: "medium" },
            style: { minHeight: TOKENS_LAYOUT.campo.medio },
          },
        ],
      }),
      input: ({ theme }) => ({
        padding: "8px 12px",
        ...theme.typography.body1,
      }),
      notchedOutline: { borderWidth: 1 },
    },
  },
  MuiInputAdornment: {
    styleOverrides: {
      root: ({ theme }) => ({
        color: theme.vars.palette.grey[500],
        ...theme.applyStyles("dark", { color: theme.vars.palette.grey[400] }),
      }),
    },
  },
  MuiFormLabel: {
    styleOverrides: {
      root: ({ theme }) => ({
        ...theme.typography.caption,
        fontWeight: 600,
        "&:not(.MuiInputLabel-root)": { marginBottom: 8 },
      }),
    },
  },
  MuiInputLabel: {
    styleOverrides: {
      root: ({ theme }) => ({
        color: theme.vars.palette.text.secondary,
      }),
    },
  },
  MuiFormHelperText: {
    styleOverrides: {
      root: ({ theme }) => ({
        marginLeft: 0,
        marginRight: 0,
        ...theme.typography.caption,
      }),
    },
  },
  MuiSelect: {
    defaultProps: {
      // Seta para baixo, como nos seletores da referência.
      IconComponent: iconeSimbolo("expand_more"),
    },
    styleOverrides: {
      root: ({ theme }) => ({
        borderRadius: theme.shape.borderRadius,
        [`&.${selectClasses.focused}`]: { outlineOffset: 0 },
        "&:before, &:after": { display: "none" },
      }),
      select: {
        display: "flex",
        alignItems: "center",
        minHeight: 0,
      },
      icon: { color: cinza[500] },
    },
  },
  MuiAutocomplete: {
    defaultProps: {
      clearIcon: elementoSimbolo("close", { tamanho: 20 }),
      popupIcon: elementoSimbolo("expand_more"),
    },
    styleOverrides: {
      // Mesmo recuo do texto, seta e cor do Select, para os dois lado a lado não destoarem.
      // Sem o respiro vertical extra, a altura sai da mesma regra dos demais campos (40 px; 48 no toque).
      root: {
        "& .MuiOutlinedInput-root": { paddingLeft: 12, paddingBlock: 0 },
        "& .MuiOutlinedInput-root .MuiAutocomplete-input": { paddingLeft: 0 },
        // A seta fica a 7 px da borda, como o ícone do Select; os botões de ícone
        // do tema (40 px) afastavam a seta 10 px para dentro.
        "& .MuiOutlinedInput-root .MuiAutocomplete-endAdornment": { right: 7 },
      },
      popupIndicator: {
        color: cinza[500],
        width: "auto",
        height: "auto",
        minWidth: 0,
        minHeight: 0,
        padding: 2,
      },
      clearIndicator: {
        width: "auto",
        height: "auto",
        minWidth: 0,
        minHeight: 0,
        padding: 4,
      },
      paper: ({ theme }) => ({
        marginTop: 4,
        borderRadius: theme.shape.borderRadius,
        border: `1px solid ${theme.vars.palette.divider}`,
        backgroundImage: "none",
        boxShadow: "var(--template-palette-baseShadow)",
      }),
      option: {
        minHeight: TOKENS_LAYOUT.alvoToque,
        borderRadius: 6,
        margin: "2px 6px",
        [`&.${menuItemClasses.selected}`]: {
          backgroundColor: alpha(brand[500], 0.12),
        },
      },
      groupLabel: ({ theme }) => ({
        ...theme.typography.caption,
        color: theme.vars.palette.text.secondary,
      }),
      noOptions: ({ theme }) => ({
        color: theme.vars.palette.text.secondary,
        padding: 16,
      }),
      loading: ({ theme }) => ({
        color: theme.vars.palette.text.secondary,
        padding: 16,
      }),
    },
  },
};

const dataDisplay: Components<Theme> = {
  MuiList: {
    styleOverrides: {
      root: { padding: 8, display: "flex", flexDirection: "column", gap: 0 },
    },
  },
  MuiListItem: {
    styleOverrides: {
      root: ({ theme }) => ({
        minHeight: TOKENS_LAYOUT.lista.umaLinha,
        [`& .${svgIconClasses.root}`]: {
          width: "1rem",
          height: "1rem",
          color: theme.vars.palette.text.secondary,
        },
      }),
    },
  },
  MuiListItemButton: {
    styleOverrides: {
      root: ({ theme }) => ({
        minHeight: TOKENS_LAYOUT.navegacao,
        borderRadius: theme.shape.borderRadius,
        gap: 8,
        opacity: 0.92,
        [`&.${listItemButtonClasses.selected}`]: {
          opacity: 1,
          backgroundColor: "#D9F9E1",
          "&:hover": { backgroundColor: "#C9F2D4" },
        },
        ...theme.applyStyles("dark", {
          [`&.${listItemButtonClasses.selected}`]: {
            backgroundColor: "#314D3C",
            "&:hover": { backgroundColor: "#3A5A46" },
          },
        }),
      }),
    },
  },
  MuiListItemIcon: {
    styleOverrides: {
      root: { minWidth: 0 },
    },
  },
  MuiListItemText: {
    styleOverrides: {
      primary: ({ theme }) => ({
        ...theme.typography.body2,
        fontWeight: 500,
      }),
      secondary: ({ theme }) => ({
        ...theme.typography.caption,
      }),
    },
  },
  MuiListSubheader: {
    styleOverrides: {
      root: ({ theme }) => ({
        backgroundColor: "transparent",
        padding: "4px 8px",
        ...theme.typography.caption,
        fontWeight: 500,
      }),
    },
  },
  MuiChip: {
    defaultProps: { size: "small" },
    styleOverrides: {
      root: ({ theme }) => ({
        height: 32,
        border: "1px solid",
        borderRadius: RAIOS.pilula,
        [`& .${chipClasses.label}`]: {
          fontWeight: 600,
          fontSize: theme.typography.caption.fontSize,
          // Mesmo acréscimo entre palavras dos papéis pequenos: em 12 px e peso 600,
          // "Sem conexão" parecia uma palavra só.
          wordSpacing: ESPACO_PALAVRAS_PEQUENO,
          paddingLeft: 10,
          paddingRight: 10,
        },
        variants: [
          {
            props: { color: "default" },
            style: {
              borderColor: "#C4C7C2",
              backgroundColor: "#F1F5EF",
              [`& .${chipClasses.label}`]: { color: "#3F4942" },
              [`& .${chipClasses.icon}`]: { color: "#3F4942" },
              ...theme.applyStyles("dark", {
                borderColor: "#3F4942",
                backgroundColor: "#1C211D",
                [`& .${chipClasses.label}`]: { color: "#BFC9C0" },
                [`& .${chipClasses.icon}`]: { color: "#BFC9C0" },
              }),
            },
          },
          {
            props: { color: "success" },
            style: {
              borderColor: verde[200],
              backgroundColor: verde[100],
              [`& .${chipClasses.label}`]: { color: verde[800] },
              [`& .${chipClasses.icon}`]: { color: verde[700] },
              ...theme.applyStyles("dark", {
                borderColor: verde[800],
                backgroundColor: verde[900],
                [`& .${chipClasses.label}`]: { color: verde[200] },
                [`& .${chipClasses.icon}`]: { color: verde[400] },
              }),
            },
          },
          {
            props: { color: "error" },
            style: {
              borderColor: vermelho[200],
              backgroundColor: vermelho[100],
              [`& .${chipClasses.label}`]: { color: vermelho[800] },
              [`& .${chipClasses.icon}`]: { color: vermelho[600] },
              ...theme.applyStyles("dark", {
                borderColor: vermelho[800],
                backgroundColor: vermelho[900],
                [`& .${chipClasses.label}`]: { color: vermelho[200] },
                [`& .${chipClasses.icon}`]: { color: vermelho[300] },
              }),
            },
          },
          {
            props: { color: "warning" },
            style: {
              borderColor: laranja[200],
              backgroundColor: laranja[100],
              [`& .${chipClasses.label}`]: { color: laranja[800] },
              [`& .${chipClasses.icon}`]: { color: laranja[700] },
              ...theme.applyStyles("dark", {
                borderColor: laranja[800],
                backgroundColor: laranja[900],
                [`& .${chipClasses.label}`]: { color: laranja[200] },
                [`& .${chipClasses.icon}`]: { color: laranja[300] },
              }),
            },
          },
          {
            props: { color: "info" },
            style: {
              borderColor: azul[200],
              backgroundColor: azul[100],
              [`& .${chipClasses.label}`]: { color: azul[800] },
              [`& .${chipClasses.icon}`]: { color: azul[600] },
              ...theme.applyStyles("dark", {
                borderColor: azul[800],
                backgroundColor: azul[900],
                [`& .${chipClasses.label}`]: { color: azul[200] },
                [`& .${chipClasses.icon}`]: { color: azul[300] },
              }),
            },
          },
          {
            props: { color: "primary" },
            style: {
              borderColor: brand[200],
              backgroundColor: brand[100],
              [`& .${chipClasses.label}`]: { color: brand[700] },
              ...theme.applyStyles("dark", {
                borderColor: brand[800],
                backgroundColor: brand[900],
                [`& .${chipClasses.label}`]: { color: brand[200] },
              }),
            },
          },
          {
            props: { color: "secondary" },
            style: {
              borderColor: brand[200],
              backgroundColor: brand[50],
              [`& .${chipClasses.label}`]: { color: brand[700] },
              ...theme.applyStyles("dark", {
                borderColor: brand[800],
                backgroundColor: brand[900],
                [`& .${chipClasses.label}`]: { color: brand[200] },
              }),
            },
          },
          {
            props: { size: "small" },
            style: {
              height: 24,
              [`& .${chipClasses.label}`]: { fontSize: theme.typography.caption.fontSize },
              [`& .${svgIconClasses.root}`]: { fontSize: 14 },
            },
          },
        ],
      }),
    },
  },
  MuiTable: {
    styleOverrides: {
      root: { borderCollapse: "separate", borderSpacing: 0 },
    },
  },
  MuiTableHead: {
    styleOverrides: {
      root: ({ theme }) => ({
        "& .MuiTableCell-root": {
          height: TOKENS_LAYOUT.tabela.cabecalho,
          color: theme.vars.palette.text.secondary,
          backgroundColor: "#F1F5EF",
          fontWeight: 600,
          whiteSpace: "nowrap",
        },
        ...theme.applyStyles("dark", {
          "& .MuiTableCell-root": { backgroundColor: "#181D19" },
        }),
      }),
    },
  },
  MuiTableBody: {
    styleOverrides: {
      root: {
        "& .MuiTableRow-root": { height: TOKENS_LAYOUT.tabela.linha },
      },
    },
  },
  MuiTableRow: {
    styleOverrides: {
      root: ({ theme }) => {
        const camada = (cor: string) => ({ backgroundImage: `linear-gradient(${cor}, ${cor})` });
        // O realce pinta as células por cima do fundo de cada uma: a coluna fixa, opaca,
        // acompanha o resto da linha em vez de destoar dela.
        return {
          ".MuiTableBody-root > &:hover > .MuiTableCell-root": camada(
            theme.vars.palette.action.hover,
          ),
          // O MUI pinta a própria linha com hover e seleção; aqui a cor fica só nas células.
          "&.MuiTableRow-hover:hover, &.Mui-selected, &.Mui-selected:hover": {
            backgroundColor: "transparent",
          },
          "&.Mui-selected > .MuiTableCell-root": camada(theme.vars.palette.action.selected),
        };
      },
    },
  },
  MuiTableCell: {
    styleOverrides: {
      root: ({ theme }) => ({
        // No celular a célula segue a margem de 16 px da página. Só a variável muda por faixa,
        // para o padding próprio de cada tabela, inclusive o das compactas, prevalecer.
        "--tabela-padding-lateral": `${TOKENS_LAYOUT.tabela.padding}px`,
        [theme.breakpoints.down("sm")]: {
          "--tabela-padding-lateral": `${TOKENS_LAYOUT.tabela.paddingCelular}px`,
        },
        paddingBlock: TOKENS_LAYOUT.tabela.paddingVertical,
        paddingInline: "var(--tabela-padding-lateral)",
        borderBottom: `1px solid ${theme.vars.palette.divider}`,
        fontSize: theme.typography.body1.fontSize,
        lineHeight: 1.45,
      }),
      head: { fontWeight: 600, paddingBlock: TOKENS_LAYOUT.tabela.paddingCabecalho },
      sizeSmall: { padding: "8px 12px" },
    },
  },
  MuiTablePagination: {
    styleOverrides: {
      toolbar: { minHeight: TOKENS_LAYOUT.tabela.cabecalho },
      actions: {
        display: "flex",
        gap: 8,
        marginRight: 6,
      },
    },
  },
  MuiIcon: {
    defaultProps: { fontSize: "small" },
    styleOverrides: {
      root: {
        variants: [{ props: { fontSize: "small" }, style: { fontSize: "1rem" } }],
      },
    },
  },
  MuiSkeleton: {
    styleOverrides: {
      root: ({ theme }) => ({
        borderRadius: theme.shape.borderRadius,
        backgroundColor: theme.vars.palette.action.hover,
      }),
    },
  },
};

const feedback: Components<Theme> = {
  MuiAlert: {
    defaultProps: {
      iconMapping: {
        success: elementoSimbolo("check_circle"),
        error: elementoSimbolo("error"),
        warning: elementoSimbolo("warning"),
        info: elementoSimbolo("info"),
      },
      slots: { closeIcon: iconeSimbolo("close") },
    },
    styleOverrides: {
      root: ({ theme }) => ({
        borderRadius: RAIOS.dialogo,
        alignItems: "center",
        variants: [
          {
            props: { color: "success", variant: "standard" },
            style: {
              backgroundColor: verde[100],
              color: verde[800],
              border: `1px solid ${verde[200]}`,
              "& .MuiAlert-icon": { color: verde[700] },
              ...theme.applyStyles("dark", {
                backgroundColor: verde[900],
                color: verde[200],
                borderColor: verde[800],
                "& .MuiAlert-icon": { color: verde[300] },
              }),
            },
          },
          {
            props: { color: "error", variant: "standard" },
            style: {
              backgroundColor: vermelho[100],
              color: vermelho[800],
              border: `1px solid ${vermelho[200]}`,
              "& .MuiAlert-icon": { color: vermelho[600] },
              ...theme.applyStyles("dark", {
                backgroundColor: vermelho[900],
                color: vermelho[200],
                borderColor: vermelho[800],
                "& .MuiAlert-icon": { color: vermelho[300] },
              }),
            },
          },
          {
            props: { color: "warning", variant: "standard" },
            style: {
              backgroundColor: laranja[100],
              color: laranja[800],
              border: `1px solid ${laranja[200]}`,
              "& .MuiAlert-icon": { color: laranja[700] },
              ...theme.applyStyles("dark", {
                backgroundColor: laranja[900],
                color: laranja[200],
                borderColor: laranja[800],
                "& .MuiAlert-icon": { color: laranja[300] },
              }),
            },
          },
          {
            props: { color: "info", variant: "standard" },
            style: {
              backgroundColor: azul[100],
              color: azul[800],
              border: `1px solid ${azul[200]}`,
              "& .MuiAlert-icon": { color: azul[600] },
              ...theme.applyStyles("dark", {
                backgroundColor: azul[900],
                color: azul[200],
                borderColor: azul[800],
                "& .MuiAlert-icon": { color: azul[300] },
              }),
            },
          },
        ],
      }),
    },
  },
  MuiDialog: {
    styleOverrides: {
      paper: ({ theme }) => ({
        maxWidth: TOKENS_LAYOUT.dialogo.larguraMaxima,
        borderRadius: TOKENS_LAYOUT.dialogo.raio,
        border: `1px solid ${theme.vars.palette.divider}`,
        backgroundImage: "none",
        "&:focus-visible": {
          outline: ANEL_FOCO(theme),
          outlineOffset: 2,
        },
      }),
    },
  },
  MuiDialogTitle: {
    styleOverrides: {
      root: ({ theme }) => ({
        padding: `${TOKENS_LAYOUT.dialogo.padding}px ${TOKENS_LAYOUT.dialogo.padding}px 0`,
        ...theme.typography.h6,
      }),
    },
  },
  MuiDialogContent: {
    styleOverrides: {
      root: {
        padding: TOKENS_LAYOUT.dialogo.padding,
      },
    },
  },
  MuiDialogActions: {
    defaultProps: { disableSpacing: true },
    styleOverrides: {
      root: {
        padding: `0 ${TOKENS_LAYOUT.dialogo.padding}px ${TOKENS_LAYOUT.dialogo.padding}px`,
        // Os botões que não cabem lado a lado descem para a linha seguinte.
        flexWrap: "wrap",
        gap: 8,
      },
    },
  },
  MuiLinearProgress: {
    styleOverrides: {
      root: ({ theme }) => ({
        height: 8,
        borderRadius: 8,
        backgroundColor: cinza[200],
        // No escuro, cinza 800 é a própria cor do cartão e o trilho sumia.
        ...theme.applyStyles("dark", { backgroundColor: cor.containerMaximo }),
      }),
    },
  },
};

const navigation: Components<Theme> = {
  MuiMenuItem: {
    styleOverrides: {
      root: ({ theme }) => ({
        minHeight: TOKENS_LAYOUT.botao.medio,
        [theme.breakpoints.up("sm")]: { minHeight: TOKENS_LAYOUT.alvoToque },
        borderRadius: theme.shape.borderRadius,
        padding: "6px 8px",
        [`&.${menuItemClasses.focusVisible}`]: { backgroundColor: "transparent" },
        [`&.${menuItemClasses.selected}`]: {
          backgroundColor: "#D9F9E1",
          [`&.${menuItemClasses.focusVisible}`]: {
            backgroundColor: "#C9F2D4",
          },
        },
        ...theme.applyStyles("dark", {
          [`&.${menuItemClasses.selected}`]: {
            backgroundColor: "#314D3C",
            [`&.${menuItemClasses.focusVisible}`]: {
              backgroundColor: "#3A5A46",
            },
          },
        }),
      }),
    },
  },
  MuiMenu: {
    styleOverrides: {
      paper: ({ theme }) => ({
        marginTop: 4,
        borderRadius: theme.shape.borderRadius,
        border: `1px solid ${theme.vars.palette.divider}`,
        backgroundImage: "none",
        boxShadow: "var(--template-palette-baseShadow)",
      }),
      list: { padding: 6 },
    },
  },
  MuiLink: {
    defaultProps: { underline: "none" },
    styleOverrides: {
      root: ({ theme }) => ({
        color: theme.vars.palette.text.primary,
        fontWeight: 500,
        position: "relative",
        textDecoration: "none",
        width: "fit-content",
        "&::before": {
          content: '""',
          position: "absolute",
          width: "100%",
          height: "1px",
          bottom: 0,
          left: 0,
          backgroundColor: theme.vars.palette.text.secondary,
          opacity: 0.3,
          transition: "width 0.3s ease, opacity 0.3s ease",
        },
        "&:hover::before": { width: 0 },
        "&:focus-visible": {
          outline: ANEL_FOCO(theme),
          outlineOffset: 4,
          borderRadius: 2,
        },
      }),
    },
  },
  MuiDrawer: {
    styleOverrides: {
      paper: ({ theme }) => ({
        width: TOKENS_LAYOUT.gaveta,
        backgroundColor: "#F1F5EF",
        borderRight: `1px solid ${theme.vars.palette.divider}`,
        ...theme.applyStyles("dark", { backgroundColor: "#181D19" }),
      }),
    },
  },
  MuiAppBar: {
    defaultProps: { elevation: 0 },
    styleOverrides: {
      root: ({ theme }) => ({
        minHeight: TOKENS_LAYOUT.barra.celular,
        backgroundColor: theme.vars.palette.background.paper,
        color: theme.vars.palette.text.primary,
        borderBottom: `1px solid ${theme.vars.palette.divider}`,
        backgroundImage: "none",
        boxShadow: "none",
        "@media (min-width:600px)": { minHeight: TOKENS_LAYOUT.barra.desktop },
      }),
    },
  },
  MuiToolbar: {
    styleOverrides: {
      root: {
        minHeight: TOKENS_LAYOUT.barra.celular,
        paddingLeft: 16,
        paddingRight: 16,
        "@media (min-width:600px)": {
          minHeight: TOKENS_LAYOUT.barra.desktop,
          paddingLeft: 24,
          paddingRight: 24,
        },
      },
    },
  },
  MuiTabs: {
    styleOverrides: {
      root: { minHeight: TOKENS_LAYOUT.alvoToque },
      indicator: ({ theme }) => ({
        height: 3,
        backgroundColor: theme.vars.palette.primary.main,
        ...theme.applyStyles("dark", {
          backgroundColor: theme.vars.palette.primary.main,
        }),
      }),
    },
  },
  MuiTab: {
    styleOverrides: {
      root: ({ theme }) => ({
        minHeight: TOKENS_LAYOUT.alvoToque,
        padding: "8px 12px",
        marginBottom: 8,
        textTransform: "none",
        minWidth: "fit-content",
        color: theme.vars.palette.text.secondary,
        borderRadius: theme.shape.borderRadius,
        border: "1px solid transparent",
        "&:hover": {
          color: theme.vars.palette.text.primary,
          backgroundColor: cinza[100],
          borderColor: cinza[200],
        },
        [`&.${tabClasses.selected}`]: { color: "#005232" },
        ...theme.applyStyles("dark", {
          "&:hover": {
            color: theme.vars.palette.text.primary,
            backgroundColor: cinza[800],
            borderColor: cinza[700],
          },
          [`&.${tabClasses.selected}`]: { color: "#8AD7A9" },
        }),
      }),
    },
  },
};

const surfaces: Components<Theme> = {
  MuiAccordion: {
    defaultProps: { elevation: 0, disableGutters: true },
    styleOverrides: {
      root: ({ theme }) => ({
        padding: 4,
        overflow: "clip",
        backgroundColor: theme.vars.palette.background.default,
        border: `1px solid ${theme.vars.palette.divider}`,
        "&:before": { backgroundColor: "transparent" },
        // Só acordeões vizinhos formam grupo; um bloco seguinte de outro tipo não abre a borda.
        borderRadius: theme.shape.borderRadius,
        ".MuiAccordion-root + &": { borderTopLeftRadius: 0, borderTopRightRadius: 0 },
        "&:has(+ .MuiAccordion-root)": {
          borderBottom: "none",
          borderBottomLeftRadius: 0,
          borderBottomRightRadius: 0,
        },
      }),
    },
  },
  MuiAccordionSummary: {
    styleOverrides: {
      root: ({ theme }) => ({
        border: "none",
        borderRadius: theme.shape.borderRadius,
        // Só com ponteiro que paira: no toque, o realce ficava preso depois do toque
        // e parecia uma caixa dentro do cartão.
        "@media (hover: hover)": { "&:hover": { backgroundColor: cinza[50] } },
        "&:focus-visible": { backgroundColor: "transparent" },
        ...theme.applyStyles("dark", {
          "@media (hover: hover)": { "&:hover": { backgroundColor: cinza[800] } },
        }),
      }),
    },
  },
  MuiAccordionDetails: {
    styleOverrides: {
      root: { marginBottom: 20, border: "none" },
    },
  },
  MuiPaper: {
    defaultProps: { elevation: 0 },
    styleOverrides: {
      root: { backgroundImage: "none" },
    },
  },
  MuiCard: {
    styleOverrides: {
      root: ({ theme }) => ({
        // Só a variável muda por faixa, para o `padding` de cada tela prevalecer.
        "--cartao-padding": `${TOKENS_LAYOUT.cartao.paddingCelular}px`,
        [theme.breakpoints.up("sm")]: { "--cartao-padding": `${TOKENS_LAYOUT.cartao.padding}px` },
        padding: "var(--cartao-padding)",
        borderRadius: TOKENS_LAYOUT.cartao.raio,
        backgroundColor: theme.vars.palette.background.paper,
        border: `1px solid ${theme.vars.palette.divider}`,
        boxShadow: "none",
      }),
    },
  },
  MuiCardContent: {
    styleOverrides: {
      root: {
        padding: 0,
        "&:last-child": { paddingBottom: 0 },
      },
    },
  },
  MuiCardHeader: {
    styleOverrides: {
      root: { padding: 0 },
    },
  },
  MuiCardActions: {
    styleOverrides: {
      root: { padding: 0, gap: 8 },
    },
  },
  MuiSwitch: {
    styleOverrides: {
      // Trilho de 44×24 com polegar de 20 px. Só o polegar se move;
      // a área acionável fica contida nos 48×48 px do controle.
      root: {
        width: 48,
        height: TOKENS_LAYOUT.alvoToque,
        padding: "12px 2px",
        overflow: "visible",
      },
      switchBase: ({ theme }) => ({
        top: 0,
        left: 0,
        padding: 14,
        // Desligado, como no Material 3: polegar e contorno do trilho na cor de contorno,
        // com contraste de pelo menos 3:1 sobre o cartão. O polegar claro sobre o
        // trilho cinza ficava abaixo de 1,3:1.
        color: cor.contorno,
        transitionDuration: "120ms",
        "&:hover": { backgroundColor: "transparent" },
        [`& .${switchClasses.input}`]: { left: 0, width: "100%" },
        [`& + .${switchClasses.track}`]: { boxShadow: `inset 0 0 0 2px ${cor.contorno}` },
        [`&.${switchClasses.checked}`]: {
          color: cor.containerMinimo,
          transform: "none",
          [`& .${switchClasses.thumb}`]: { transform: "translateX(10px)" },
          ...theme.applyStyles("dark", { color: cor.naPrimaria }),
          [`& + .${switchClasses.track}`]: {
            backgroundColor: cor.primaria,
            boxShadow: "none",
            opacity: 1,
            border: 0,
          },
          [`&.${switchClasses.disabled} + .${switchClasses.track}`]: {
            opacity: 0.5,
          },
        },
        [`&.${switchClasses.disabled}:not(.${switchClasses.checked})`]: { opacity: 0.6 },
        // O MUI baixa o trilho desligado e desabilitado a 12%, quase sumindo no cartão;
        // metade da opacidade ainda indica o controle, sem parecer disponível.
        [`&.${switchClasses.disabled}:not(.${switchClasses.checked}) + .${switchClasses.track}`]: {
          opacity: 0.5,
        },
        // O anel contorna o trilho inteiro, não só o polegar.
        [`&.${buttonBaseClasses.focusVisible}`]: { outline: "none" },
        [`&.${buttonBaseClasses.focusVisible} + .${switchClasses.track}`]: {
          outline: ANEL_FOCO(theme),
          outlineOffset: 2,
          "@media (forced-colors: active)": { outline: ANEL_FOCO_FORCADO },
        },
      }),
      thumb: {
        width: 20,
        height: 20,
        // Desligado, o polegar encolhe a 16 px para caber dentro do contorno de 2 px.
        transform: "translateX(-10px) scale(0.8)",
        transition: "transform 120ms ease-out",
        boxShadow: "0 1px 3px rgba(0, 0, 0, 0.1), 0 1px 2px -1px rgba(0, 0, 0, 0.1)",
      },
      track: {
        borderRadius: 12,
        backgroundColor: cor.containerMaximo,
        opacity: 1,
        transition: "background-color 120ms ease-out",
      },
    },
  },
  MuiTooltip: {
    defaultProps: { arrow: true },
    styleOverrides: {
      tooltip: ({ theme }) => ({
        borderRadius: 6,
        padding: "8px 12px",
        fontSize: theme.typography.caption.fontSize,
        backgroundColor: cinza[900],
        color: cinza[50],
        ...theme.applyStyles("dark", {
          backgroundColor: cinza[50],
          color: cinza[900],
        }),
      }),
      arrow: ({ theme }) => ({
        color: cinza[900],
        ...theme.applyStyles("dark", { color: cinza[50] }),
      }),
    },
  },
  MuiDivider: {
    styleOverrides: {
      root: ({ theme }) => ({ borderColor: theme.vars.palette.divider }),
    },
  },
};

const chartsCustomizations: ChartsComponents<Theme> = {
  MuiChartsAxis: {
    styleOverrides: {
      root: ({ theme }) => ({
        [`& .${axisClasses.line}`]: { stroke: cinza[300] },
        [`& .${axisClasses.tick}`]: { stroke: cinza[300] },
        [`& .${axisClasses.tickLabel}`]: { fill: cinza[500], fontWeight: 500 },
        ...theme.applyStyles("dark", {
          [`& .${axisClasses.line}`]: { stroke: cinza[700] },
          [`& .${axisClasses.tick}`]: { stroke: cinza[700] },
          [`& .${axisClasses.tickLabel}`]: { fill: cinza[300], fontWeight: 500 },
        }),
      }),
    },
  },
  MuiChartsTooltip: {
    styleOverrides: {
      mark: ({ theme }) => ({
        boxShadow: "none",
        border: `1px solid ${theme.vars.palette.divider}`,
      }),
      table: ({ theme }) => ({
        border: `1px solid ${theme.vars.palette.divider}`,
        borderRadius: theme.shape.borderRadius,
        background: theme.vars.palette.background.paper,
      }),
    },
  },
  MuiChartsLegend: {
    styleOverrides: {
      root: {
        [`& .${legendClasses.mark}`]: { ry: 6 },
      },
    },
  },
  MuiChartsGrid: {
    styleOverrides: {
      root: ({ theme }) => ({
        [`& .${chartsGridClasses.line}`]: {
          stroke: cinza[200],
          strokeDasharray: "4 2",
          strokeWidth: 0.8,
        },
        ...theme.applyStyles("dark", {
          [`& .${chartsGridClasses.line}`]: {
            stroke: cinza[700],
            strokeDasharray: "4 2",
            strokeWidth: 0.8,
          },
        }),
      }),
    },
  },
};

const datePickersCustomizations: PickerComponents<Theme> = {
  MuiPickerPopper: {
    styleOverrides: {
      paper: ({ theme }) => ({
        marginTop: 4,
        borderRadius: theme.shape.borderRadius,
        border: `1px solid ${theme.vars.palette.divider}`,
        backgroundImage: "none",
        background: theme.vars.palette.background.paper,
        boxShadow: "var(--template-palette-baseShadow)",
        [`& .${menuItemClasses.root}`]: { borderRadius: 6, margin: "0 6px" },
      }),
    },
  },
  // Campos de data e hora na mesma altura de 40 px dos selects e textos ao lado.
  MuiPickersTextField: { defaultProps: { size: "small" } },
  // Data e hora com o mesmo fio, fundo, foco e estado desabilitado do OutlinedInput.
  // O padrão do MUI X usava 23% do texto, mais fraco que os selects vizinhos, e
  // `action.disabled`, que no claro coincide com o fio ativo.
  MuiPickersOutlinedInput: {
    styleOverrides: {
      root: ({ theme }) => ({
        paddingInline: 12,
        borderRadius: TOKENS_LAYOUT.campo.raio,
        backgroundColor: theme.vars.palette.background.paper,
        [`& .${pickersOutlinedInputClasses.notchedOutline}`]: {
          borderColor: theme.vars.palette.bordaControle,
          borderRadius: TOKENS_LAYOUT.campo.raio,
          borderWidth: 1,
        },
        [`&:hover:not(.${pickersOutlinedInputClasses.error}, .${pickersOutlinedInputClasses.focused}, .${pickersOutlinedInputClasses.disabled}) .${pickersOutlinedInputClasses.notchedOutline}`]:
          { borderColor: cinza[600] },
        [`&.${pickersOutlinedInputClasses.focused}`]: {
          outline: ANEL_FOCO(theme),
          outlineOffset: 2,
          [`& .${pickersOutlinedInputClasses.notchedOutline}`]: {
            borderColor: theme.vars.palette.primary.main,
            borderWidth: 1,
          },
        },
        [`&.${pickersOutlinedInputClasses.error} .${pickersOutlinedInputClasses.notchedOutline}`]: {
          borderColor: theme.vars.palette.error.main,
        },
        [`&.${pickersOutlinedInputClasses.disabled} .${pickersOutlinedInputClasses.notchedOutline}`]:
          { borderColor: cinza[300] },
        ...theme.applyStyles("dark", {
          [`&:hover:not(.${pickersOutlinedInputClasses.error}, .${pickersOutlinedInputClasses.focused}, .${pickersOutlinedInputClasses.disabled}) .${pickersOutlinedInputClasses.notchedOutline}`]:
            { borderColor: cinza[400] },
          [`&.${pickersOutlinedInputClasses.error} .${pickersOutlinedInputClasses.notchedOutline}`]:
            { borderColor: theme.vars.palette.error.light },
          [`&.${pickersOutlinedInputClasses.disabled} .${pickersOutlinedInputClasses.notchedOutline}`]:
            { borderColor: theme.vars.palette.action.disabled },
        }),
        "@media (forced-colors: active)": {
          [`&.${pickersOutlinedInputClasses.focused}`]: { outline: ANEL_FOCO_FORCADO },
        },
      }),
    },
  },
  MuiDatePicker: {
    defaultProps: {
      slots: { openPickerIcon: iconeSimbolo("calendar_month"), clearIcon: iconeSimbolo("close") },
    },
  },
  MuiTimePicker: {
    defaultProps: {
      slots: { openPickerIcon: iconeSimbolo("schedule"), clearIcon: iconeSimbolo("close") },
    },
  },
  MuiPickersArrowSwitcher: {
    defaultProps: {
      slots: {
        leftArrowIcon: iconeSimbolo("chevron_left"),
        rightArrowIcon: iconeSimbolo("chevron_right"),
      },
    },
    styleOverrides: {
      spacer: { width: 16 },
      button: ({ theme }) => ({
        backgroundColor: "transparent",
        color: theme.vars.palette.grey[500],
        ...theme.applyStyles("dark", { color: theme.vars.palette.grey[400] }),
      }),
    },
  },
  MuiPickersCalendarHeader: {
    defaultProps: { slots: { switchViewIcon: iconeSimbolo("arrow_drop_down") } },
    styleOverrides: {
      switchViewButton: { padding: 0, border: "none" },
    },
  },
  MuiMonthCalendar: {
    styleOverrides: {
      button: ({ theme }) => ({
        fontSize: theme.typography.body1.fontSize,
        color: theme.vars.palette.grey[600],
        padding: theme.spacing(0.5),
        borderRadius: theme.shape.borderRadius,
        "&:hover": { backgroundColor: theme.vars.palette.action.hover },
        [`&.${monthCalendarClasses.selected}`]: {
          backgroundColor: cinza[700],
          fontWeight: theme.typography.fontWeightMedium,
        },
        "&:focus": {
          outline: ANEL_FOCO(theme),
          outlineOffset: 2,
          backgroundColor: "transparent",
        },
        ...theme.applyStyles("dark", {
          color: theme.vars.palette.grey[300],
          [`&.${monthCalendarClasses.selected}`]: {
            color: theme.vars.palette.common.black,
            backgroundColor: cinza[300],
          },
        }),
      }),
    },
  },
  MuiYearCalendar: {
    styleOverrides: {
      button: ({ theme }) => ({
        fontSize: theme.typography.body1.fontSize,
        color: theme.vars.palette.grey[600],
        padding: theme.spacing(0.5),
        borderRadius: theme.shape.borderRadius,
        height: "fit-content",
        "&:hover": { backgroundColor: theme.vars.palette.action.hover },
        [`&.${yearCalendarClasses.selected}`]: {
          backgroundColor: cinza[700],
          fontWeight: theme.typography.fontWeightMedium,
        },
        "&:focus": {
          outline: ANEL_FOCO(theme),
          outlineOffset: 2,
          backgroundColor: "transparent",
        },
        ...theme.applyStyles("dark", {
          color: theme.vars.palette.grey[300],
          [`&.${yearCalendarClasses.selected}`]: {
            color: theme.vars.palette.common.black,
            backgroundColor: cinza[300],
          },
        }),
      }),
    },
  },
  MuiPickerDay: {
    styleOverrides: {
      root: ({ theme }) => ({
        fontSize: theme.typography.body1.fontSize,
        color: theme.vars.palette.grey[600],
        padding: theme.spacing(0.5),
        borderRadius: theme.shape.borderRadius,
        "&:hover": { backgroundColor: theme.vars.palette.action.hover },
        [`&.${pickerDayClasses.selected}`]: {
          backgroundColor: cinza[700],
          fontWeight: theme.typography.fontWeightMedium,
        },
        "&:focus": {
          outline: ANEL_FOCO(theme),
          outlineOffset: 2,
          backgroundColor: "transparent",
        },
        ...theme.applyStyles("dark", {
          color: theme.vars.palette.grey[300],
          [`&.${pickerDayClasses.selected}`]: {
            color: theme.vars.palette.common.black,
            backgroundColor: cinza[300],
          },
        }),
      }),
    },
  },
};

export const componentes: Components<Theme> = {
  MuiPopper: { defaultProps: { container: obterRaizFlutuante } },
  MuiPopover: {
    defaultProps: {
      container: obterRaizFlutuante,
      slotProps: {
        root: {
          onKeyDown: (evento: KeyboardEvent<HTMLElement>) => {
            // O menu consome Escape antes do diálogo que o contém.
            if (evento.key === "Escape" && evento.currentTarget.closest("dialog:modal")) {
              evento.preventDefault();
            }
          },
        },
      },
    },
  },
  ...inputs,
  ...dataDisplay,
  ...feedback,
  ...navigation,
  ...surfaces,
  ...chartsCustomizations,
  ...datePickersCustomizations,
};
