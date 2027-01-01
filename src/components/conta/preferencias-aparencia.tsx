"use client";

// Tema, animações e tamanho do conteúdo, iguais no menu da conta e na tela do diretor. A conta
// aberta no celular também escolhe a navegação.
import { useId, useSyncExternalStore, type KeyboardEvent } from "react";
import Box from "@mui/material/Box";
import MenuItem from "@mui/material/MenuItem";
import { useColorScheme } from "@mui/material/styles";
import { useNavegacaoDoAparelho } from "@/components/layout/navegacao-do-aparelho";
import { NIVEIS_ZOOM, useZoomDaTela } from "@/components/layout/preferencia-zoom";
import { ESTILO_TRILHO, estiloOpcaoDoTrilho } from "@/components/ui/mui/trilho";
import { useAnimacoesDaInterface } from "@/theme/animacoes-da-interface";
import { cor, espaco, tipo } from "@/theme/sistema";

interface PreferenciaProps<T extends string | number> {
  rotulo: string;
  opcoes: readonly { valor: T; rotulo: string }[];
  valor: T | null;
  onEscolher: (valor: T) => void;
}

/** As setas laterais andam entre as opções do mesmo trilho; as verticais são do menu. */
function aoTeclar(evento: KeyboardEvent<HTMLElement>) {
  const { currentTarget: opcao, key } = evento;
  const trilho = opcao.parentElement;
  const vizinha =
    key === "ArrowRight"
      ? (opcao.nextElementSibling ?? trilho?.firstElementChild)
      : key === "ArrowLeft"
        ? (opcao.previousElementSibling ?? trilho?.lastElementChild)
        : null;
  if (!(vizinha instanceof HTMLElement)) return;
  evento.preventDefault();
  evento.stopPropagation();
  vizinha.focus();
}

function Preferencia<T extends string | number>({
  rotulo,
  opcoes,
  valor,
  onEscolher,
}: PreferenciaProps<T>) {
  const idRotulo = useId();
  return (
    <Box sx={{ display: "grid", gap: espaco.xs }}>
      <Box
        component="span"
        id={idRotulo}
        sx={{ ...tipo.rotuloMedio, color: cor.naSuperficieVariante }}
      >
        {rotulo}
      </Box>
      <Box
        component="ul"
        role="group"
        aria-labelledby={idRotulo}
        sx={{ ...ESTILO_TRILHO, m: 0, listStyle: "none" }}
      >
        {opcoes.map((opcao) => {
          const ligada = opcao.valor === valor;
          return (
            <MenuItem
              key={opcao.valor}
              role="menuitemradio"
              aria-checked={ligada}
              onClick={() => onEscolher(opcao.valor)}
              onKeyDown={aoTeclar}
              sx={{ "&&": { py: 0, ...estiloOpcaoDoTrilho(ligada), ...tipo.rotuloMedio } }}
            >
              {opcao.rotulo}
            </MenuItem>
          );
        })}
      </Box>
    </Box>
  );
}

const TEMAS = [
  { valor: "system", rotulo: "Sistema" },
  { valor: "light", rotulo: "Claro" },
  { valor: "dark", rotulo: "Escuro" },
] as const;

const ANIMACOES = [
  { valor: "sistema", rotulo: "Sistema" },
  { valor: "ativadas", rotulo: "Ativadas" },
  { valor: "desativadas", rotulo: "Desativadas" },
] as const;

const TAMANHOS = NIVEIS_ZOOM.map((nivel) => ({ valor: nivel, rotulo: `${nivel}%` }));

const NAVEGACOES = [
  { valor: "barra", rotulo: "Barra inferior" },
  { valor: "lateral", rotulo: "Menu lateral" },
] as const;

const assinarMontagem = () => () => undefined;

export function PreferenciasAparencia({ comNavegacao = false }: { comNavegacao?: boolean }) {
  const { mode, setMode } = useColorScheme();
  // O tema só é conhecido depois da montagem: evita divergência de hidratação.
  const montado = useSyncExternalStore(
    assinarMontagem,
    () => true,
    () => false,
  );
  const { modo, definirModo } = useAnimacoesDaInterface();
  const { zoom, definirZoom } = useZoomDaTela();
  const { navegacao, definirNavegacao } = useNavegacaoDoAparelho();
  return (
    <Box sx={{ display: "grid", gap: espaco.md }}>
      <Preferencia
        rotulo="Tema"
        opcoes={TEMAS}
        valor={montado ? (mode ?? "system") : null}
        onEscolher={setMode}
      />
      <Preferencia
        rotulo="Animações da interface"
        opcoes={ANIMACOES}
        valor={modo}
        onEscolher={definirModo}
      />
      <Preferencia
        rotulo="Tamanho do conteúdo"
        opcoes={TAMANHOS}
        valor={zoom}
        onEscolher={definirZoom}
      />
      {comNavegacao ? (
        <Preferencia
          rotulo="Navegação"
          opcoes={NAVEGACOES}
          valor={navegacao}
          onEscolher={definirNavegacao}
        />
      ) : null}
    </Box>
  );
}
