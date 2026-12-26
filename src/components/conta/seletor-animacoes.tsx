"use client";

// Controles segmentados de aparência e acionador de animações da interface.
import { useId, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import Box from "@mui/material/Box";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import { useColorScheme, type SxProps, type Theme } from "@mui/material/styles";
import { BotaoIcone } from "@/components/ui/mui/botao";
import { NIVEIS_ZOOM, useZoomDaTela } from "@/components/layout/preferencia-zoom";
import { useAnimacoesDaInterface } from "@/theme/animacoes-da-interface";
import type { ModoAnimacoes } from "@/theme/preferencia-animacoes";
import { cor, espaco, noEscuro, raio, tipo, transicaoCores } from "@/theme/sistema";
import { Simbolo } from "../ui/mui/simbolo";

const ROTULO = "Animações da interface";
const OPCOES = [
  { valor: "sistema", rotulo: "Sistema" },
  { valor: "ativadas", rotulo: "Ativadas" },
  { valor: "desativadas", rotulo: "Desativadas" },
] as const satisfies readonly { valor: ModoAnimacoes; rotulo: string }[];

type ModoTema = "system" | "light" | "dark";
const OPCOES_TEMA = [
  { valor: "system", rotulo: "Sistema" },
  { valor: "light", rotulo: "Claro" },
  { valor: "dark", rotulo: "Escuro" },
] as const satisfies readonly { valor: ModoTema; rotulo: string }[];

/** Ampla: rótulo médio e segmentos de 32 px (folha do celular); compacta: menu do desktop. */
export type VarianteSegmentado = "ampla" | "compacta";

interface ControleSegmentadoProps<T extends string | number> {
  rotulo: string;
  opcoes: readonly { valor: T; rotulo: string }[];
  valor: T | null;
  onEscolher: (valor: T) => void;
  variante: VarianteSegmentado;
}

/** Move o foco entre os segmentos com as setas laterais, como num grupo de opções. */
function aoTeclarSegmento(evento: KeyboardEvent<HTMLElement>) {
  if (evento.key !== "ArrowLeft" && evento.key !== "ArrowRight") return;
  const grupo = evento.currentTarget.parentElement;
  const segmentos = grupo ? Array.from(grupo.querySelectorAll<HTMLElement>("[data-segmento]")) : [];
  const atual = segmentos.indexOf(evento.currentTarget);
  if (atual < 0) return;
  evento.preventDefault();
  evento.stopPropagation();
  const passo = evento.key === "ArrowRight" ? 1 : -1;
  segmentos[(atual + passo + segmentos.length) % segmentos.length]?.focus();
}

/**
 * Opções exclusivas em trilho tonal, com o segmento escolhido na cor primária.
 * Cada segmento é um item de menu de opção, dentro do menu da conta.
 */
function ControleSegmentado<T extends string | number>({
  rotulo,
  opcoes,
  valor,
  onEscolher,
  variante,
}: ControleSegmentadoProps<T>) {
  const idRotulo = useId();
  const ampla = variante === "ampla";
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: ampla ? espaco.sm : espaco.xs }}>
      <Box
        component="span"
        id={idRotulo}
        sx={{ ...(ampla ? tipo.rotuloMedio : tipo.rotuloPequeno), color: cor.naSuperficieVariante }}
      >
        {rotulo}
      </Box>
      <Box
        component="ul"
        role="group"
        aria-labelledby={idRotulo}
        sx={{
          display: "grid",
          gridTemplateColumns: `repeat(${opcoes.length}, minmax(0, 1fr))`,
          gap: espaco.xs,
          p: espaco.xs,
          m: 0,
          listStyle: "none",
          borderRadius: raio.md,
          bgcolor: cor.fundoNeutro,
          ...(ampla ? {} : { [noEscuro]: { bgcolor: cor.containerMinimo } }),
        }}
      >
        {opcoes.map((opcao) => {
          const escolhido = opcao.valor === valor;
          return (
            <MenuItem
              component="li"
              key={opcao.valor}
              role="menuitemradio"
              selected={escolhido}
              data-segmento=""
              aria-checked={escolhido}
              onClick={() => onEscolher(opcao.valor)}
              onKeyDown={aoTeclarSegmento}
              sx={{
                "&&": { minHeight: ampla ? 32 : 24, height: ampla ? 32 : 24, py: 0 },
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                py: ampla ? espaco.sm : espaco.xs,
                px: ampla ? 0 : espaco.xs,
                borderRadius: raio.padrao,
                ...(ampla ? tipo.rotuloMedio : tipo.rotuloPequeno),
                textAlign: "center",
                cursor: "pointer",
                userSelect: "none",
                ...transicaoCores,
                "&.Mui-selected, &.Mui-selected:hover": {
                  bgcolor: cor.primaria,
                  color: cor.naPrimaria,
                },
                ...(escolhido
                  ? { bgcolor: cor.primaria, color: cor.naPrimaria }
                  : {
                      bgcolor: "transparent",
                      color: cor.naSuperficieVariante,
                      "@media (hover: hover)": { "&:hover": { color: cor.naSuperficie } },
                    }),
                "&:focus-visible": { outline: `2px solid ${cor.primaria}`, outlineOffset: "1px" },
                "@media (forced-colors: active)": {
                  border: escolhido ? "2px solid Highlight" : "1px solid ButtonText",
                },
              }}
            >
              {opcao.rotulo}
            </MenuItem>
          );
        })}
      </Box>
    </Box>
  );
}

/** Animações da interface no menu da conta: seguir o sistema, ligar ou desligar. */
export function OpcoesAnimacoes({ variante = "compacta" }: { variante?: VarianteSegmentado }) {
  const { modo, definirModo } = useAnimacoesDaInterface();
  return (
    <ControleSegmentado
      rotulo={ROTULO}
      opcoes={OPCOES}
      valor={modo}
      onEscolher={definirModo}
      variante={variante}
    />
  );
}

const assinarMontagem = () => () => undefined;
const obterMontado = () => true;
const obterNaoMontado = () => false;

/** Tema do aplicativo no formato segmentado, para a folha da conta no celular. */
export function OpcoesTema({ variante = "ampla" }: { variante?: VarianteSegmentado }) {
  const { mode, setMode } = useColorScheme();
  // O tema só é conhecido depois da montagem: evita divergência de hidratação.
  const montado = useSyncExternalStore(assinarMontagem, obterMontado, obterNaoMontado);
  const valor: ModoTema | null = !montado
    ? null
    : mode === "light" || mode === "dark" || mode === "system"
      ? mode
      : "system";
  return (
    <ControleSegmentado
      rotulo="Tema"
      opcoes={OPCOES_TEMA}
      valor={valor}
      onEscolher={setMode}
      variante={variante}
    />
  );
}

const OPCOES_ZOOM = NIVEIS_ZOOM.map((nivel) => ({ valor: nivel, rotulo: `${nivel}%` }));

/** Tamanho do conteúdo no menu da conta e em Minhas turmas. */
export function OpcoesZoom({ variante }: { variante: VarianteSegmentado }) {
  const { zoom, definirZoom } = useZoomDaTela();
  return (
    <ControleSegmentado
      rotulo="Tamanho do conteúdo"
      opcoes={OPCOES_ZOOM}
      valor={zoom}
      onEscolher={definirZoom}
      variante={variante}
    />
  );
}

/** Acionador avulso das animações, usado onde não há menu da conta. */
export function SeletorAnimacoes({ sx }: { sx?: SxProps<Theme> }) {
  const id = useId();
  const [ancora, setAncora] = useState<HTMLElement | null>(null);
  const { modo, definirModo } = useAnimacoesDaInterface();
  const atual = OPCOES.find(({ valor }) => valor === modo)?.rotulo;
  const aberto = ancora !== null;

  return (
    <>
      <BotaoIcone
        rotulo={`${ROTULO}: ${atual}`}
        title={ROTULO}
        icone={<Simbolo nome="animation" tamanho={18} peso={600} />}
        variante="neutro"
        tamanho="pequeno"
        onClick={(evento) => setAncora(evento.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={aberto}
        aria-controls={aberto ? id : undefined}
        sx={sx}
      />
      <Menu
        anchorEl={ancora}
        open={aberto}
        onClose={() => setAncora(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{ list: { id, "aria-label": ROTULO, sx: { minWidth: 192 } } }}
      >
        {OPCOES.map(({ valor, rotulo }) => (
          <MenuItem
            key={valor}
            role="menuitemradio"
            aria-checked={modo === valor}
            selected={modo === valor}
            onClick={() => definirModo(valor)}
          >
            <ListItemText>{rotulo}</ListItemText>
            {modo === valor ? (
              <Simbolo nome="check" tamanho={18} peso={600} sx={{ color: cor.primaria }} />
            ) : null}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
