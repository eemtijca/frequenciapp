// Itens, grupos e retorno do trilho lateral nos níveis principal, de Gestão e de Configurações.
import { Fragment, useLayoutEffect, useRef, type ElementType, type ReactNode } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import { ESTILO_ALVO_TOQUE } from "@/components/ui/mui/alvo-toque";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, raio, tabular, tipo, transicaoCores, truncar } from "@/theme/sistema";
import {
  CADASTROS_GESTAO,
  CATEGORIAS_CONFIGURACOES,
  type CadastroGestao,
  type DestinoConfiguracoes,
  type DestinoGestao,
} from "@/components/gestao/destinos-gestao";
import { Simbolo, iconeSimbolo } from "../ui/mui/simbolo";

/** Lista vertical dos itens de um grupo, com 4 px entre eles. */
export const ESTILO_LISTA_GAVETA = {
  display: "flex",
  flexDirection: "column",
  gap: espaco.xs,
  listStyle: "none",
  m: 0,
  p: 0,
} as const;

type OpcaoGavetaProps = {
  rotulo: string;
  icone?: ElementType;
  /** Nome do glifo; alternativa a `icone` quando o item usa o preenchimento do ativo. */
  simbolo?: string;
  indicador?: ElementType;
  atual?: boolean;
  destacado?: boolean;
  pendente?: boolean;
  /** Contagem em selo âmbar à direita, para pendências do destino. */
  contador?: number;
  expandido?: boolean;
  controla?: string;
  foco?: "voltar" | "gestao" | "configuracoes" | "relatorios";
} & (
  | { onEscolher: () => void; novaAba?: never }
  | { onEscolher?: never; novaAba: { href: string; rotulo: string } }
);

/**
 * Item do trilho: ícone de 18 px e rótulo em corpo médio; o atual ganha a pílula
 * tonal, rótulo em negrito e o glifo preenchido.
 */
export function OpcaoGaveta({
  rotulo,
  icone: Icone,
  simbolo,
  indicador: Indicador,
  atual = false,
  destacado = atual,
  pendente,
  contador,
  expandido,
  controla,
  foco,
  onEscolher,
  novaAba,
}: OpcaoGavetaProps) {
  const icone = simbolo ? (
    <Simbolo nome={simbolo} tamanho={18} peso={600} preenchido={destacado} />
  ) : Icone ? (
    <Icone fontSize={18} />
  ) : null;
  const temFim = Boolean(Indicador) || pendente || (contador ?? 0) > 0;
  return (
    <Box
      component={novaAba ? "a" : "button"}
      type={novaAba ? undefined : "button"}
      href={novaAba?.href}
      target={novaAba ? "_blank" : undefined}
      rel={novaAba ? "noopener" : undefined}
      data-foco-gaveta={foco}
      aria-label={novaAba?.rotulo ?? (pendente ? `${rotulo} Alterações não salvas` : undefined)}
      aria-current={atual ? "page" : undefined}
      aria-expanded={expandido}
      aria-controls={controla}
      onClick={onEscolher}
      sx={{
        display: "flex",
        alignItems: "center",
        justifyContent: temFim ? "space-between" : "flex-start",
        gap: espaco.md,
        width: "100%",
        minHeight: TOKENS_LAYOUT.alvoToque,
        boxSizing: "border-box",
        px: espaco.md,
        py: espaco.sm,
        border: 0,
        borderRadius: raio.padrao,
        textAlign: "left",
        textDecoration: "none",
        cursor: "pointer",
        ...(destacado
          ? {
              ...tipo.rotuloGrande,
              bgcolor: cor.secundariaContainer,
              color: cor.naSecundariaContainer,
            }
          : {
              ...tipo.corpoMedio,
              bgcolor: "transparent",
              color: cor.naSuperficieVariante,
              ...transicaoCores,
              "@media (hover: hover)": {
                "&:hover": { bgcolor: cor.fundoRealce, color: cor.naSuperficie },
              },
            }),
        "@media (forced-colors: active)": {
          ...(destacado ? { borderInlineStart: "3px solid Highlight" } : {}),
        },
      }}
    >
      {temFim ? (
        <Box
          component="span"
          sx={{ display: "flex", alignItems: "center", gap: espaco.md, minWidth: 0 }}
        >
          {icone}
          <Box component="span" sx={truncar}>
            {rotulo}
          </Box>
        </Box>
      ) : (
        <>
          {icone}
          <Box component="span" sx={truncar}>
            {rotulo}
          </Box>
        </>
      )}
      {pendente ? (
        <Box
          component="span"
          aria-hidden="true"
          sx={{
            width: 8,
            height: 8,
            borderRadius: raio.pilula,
            bgcolor: cor.erro,
            flexShrink: 0,
            "@media (forced-colors: active)": { bgcolor: "CanvasText" },
          }}
        />
      ) : (contador ?? 0) > 0 ? (
        <Box
          component="span"
          sx={{
            px: espaco.sm,
            py: "2px",
            borderRadius: raio.pilula,
            bgcolor: cor.aviso,
            color: cor.naAviso,
            ...tipo.rotuloPequeno,
            ...tabular,
            flexShrink: 0,
          }}
        >
          {contador}
        </Box>
      ) : null}
      {Indicador && !pendente ? <Indicador aria-hidden="true" fontSize={15} /> : null}
    </Box>
  );
}

/** Rótulo de grupo do trilho, em caixa alta e rótulo pequeno. */
export function RotuloGrupoGaveta({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <Box
      component="span"
      id={id}
      sx={{
        display: "block",
        px: espaco.md,
        ...tipo.rotuloPequeno,
        color: cor.naSuperficieVariante,
        textTransform: "uppercase",
      }}
    >
      {children}
    </Box>
  );
}

/** Grupo rotulado de itens do trilho: rótulo e lista com 4 px entre os itens. */
export function GrupoGaveta({ rotulo, children }: { rotulo?: string; children: ReactNode }) {
  return (
    <Box component="li" sx={{ display: "flex", flexDirection: "column", gap: espaco.xs }}>
      {rotulo ? <RotuloGrupoGaveta>{rotulo}</RotuloGrupoGaveta> : null}
      <Box component="ul" sx={ESTILO_LISTA_GAVETA}>
        {children}
      </Box>
    </Box>
  );
}

/** Item de lista do trilho, sem marcador nem recuo. */
export function ItemGaveta({ children }: { children: ReactNode }) {
  return (
    <Box component="li" sx={{ listStyle: "none" }}>
      {children}
    </Box>
  );
}

/** Retorno de nível do trilho: botão contornado com seta, acima dos grupos. */
export function VoltarGaveta({ rotulo, onVoltar }: { rotulo: string; onVoltar: () => void }) {
  return (
    <Box component="li" sx={{ listStyle: "none" }}>
      <Box
        component="button"
        type="button"
        data-foco-gaveta="voltar"
        onClick={onVoltar}
        sx={{
          display: "flex",
          alignItems: "center",
          gap: espaco.sm,
          width: "100%",
          minHeight: TOKENS_LAYOUT.alvoToque,
          px: espaco.md,
          py: espaco.sm,
          borderRadius: raio.padrao,
          border: `1px solid ${cor.contornoVariante}`,
          bgcolor: cor.containerBaixo,
          color: cor.naSuperficie,
          ...tipo.rotuloMedio,
          textAlign: "left",
          ...transicaoCores,
          "@media (hover: hover)": { "&:hover": { bgcolor: cor.container } },
        }}
      >
        <Simbolo nome="arrow_back" tamanho={15} peso={600} />
        <Box component="span">{rotulo}</Box>
      </Box>
    </Box>
  );
}

const ICONES_CADASTROS: Record<CadastroGestao, string> = {
  series: "school",
  turmas: "groups",
  alunos: "group",
  equipe: "badge",
  diretores: "admin_panel_settings",
};
const ICONES_SECOES: Record<DestinoConfiguracoes, string> = {
  geral: "tune",
  frequencia: "monitoring",
  calendario: "event",
  cadastros: "list_alt",
  aulas: "schedule",
  almoco: "restaurant",
  provas: "assignment",
  planilhas: "table_view",
  diretores: "admin_panel_settings",
  notificacoes: "notifications_active",
  bi: "key",
  dados: "database",
};
const cadastros: CadastroGestao[] = ["series", "turmas", "alunos", "equipe", "diretores"];

export function OpcoesGestao({
  atual,
  pendente,
  onCadastro,
  onConfiguracoes,
  onVoltar,
}: {
  atual: DestinoGestao | null;
  pendente: boolean;
  onCadastro: (cadastro: CadastroGestao) => void;
  onConfiguracoes: () => void;
  onVoltar: () => void;
}) {
  return (
    <>
      <VoltarGaveta rotulo="Voltar ao menu principal" onVoltar={onVoltar} />
      <GrupoGaveta rotulo="Cadastros">
        {cadastros.map((cadastro) => (
          <ItemGaveta key={cadastro}>
            <OpcaoGaveta
              rotulo={CADASTROS_GESTAO[cadastro]}
              simbolo={ICONES_CADASTROS[cadastro]}
              atual={cadastro === atual}
              onEscolher={() => onCadastro(cadastro)}
            />
          </ItemGaveta>
        ))}
      </GrupoGaveta>
      <GrupoGaveta rotulo="Sistema">
        <ItemGaveta>
          <OpcaoGaveta
            rotulo="Configurações"
            simbolo="settings"
            indicador={iconeSimbolo("chevron_right", { peso: 600 })}
            foco="configuracoes"
            atual={atual === "configuracoes"}
            pendente={pendente}
            onEscolher={onConfiguracoes}
          />
        </ItemGaveta>
      </GrupoGaveta>
    </>
  );
}

export function OpcoesConfiguracoes({
  atual,
  onEscolher,
  onVoltar,
}: {
  atual: DestinoConfiguracoes | null;
  onEscolher: (destino: DestinoConfiguracoes) => void;
  onVoltar: () => void;
}) {
  return (
    <>
      <VoltarGaveta rotulo="Voltar para Gestão" onVoltar={onVoltar} />
      {CATEGORIAS_CONFIGURACOES.map((categoria) => {
        const rotuloGrupo =
          categoria.valor === "planilhas"
            ? "Integrações"
            : categoria.valor === "dados"
              ? "Sistema"
              : categoria.rotulo;
        const secoes =
          "secoes" in categoria
            ? categoria.secoes
            : [{ valor: categoria.valor, rotulo: categoria.rotulo }];
        return (
          <Fragment key={categoria.valor}>
            <GrupoGaveta rotulo={rotuloGrupo}>
              {secoes.map((secao) => (
                <ItemGaveta key={secao.valor}>
                  <OpcaoGaveta
                    rotulo={secao.rotulo}
                    simbolo={ICONES_SECOES[secao.valor]}
                    atual={atual === secao.valor}
                    onEscolher={() => onEscolher(secao.valor)}
                  />
                </ItemGaveta>
              ))}
            </GrupoGaveta>
          </Fragment>
        );
      })}
    </>
  );
}

/** Revela a opção e sua margem de foco rolando só a faixa, nunca o documento. */
function revelarGuiaDeConfiguracoes(faixa: HTMLElement, guia: HTMLElement) {
  if (!faixa.clientWidth || faixa.scrollWidth <= faixa.clientWidth) return;

  const area = faixa.getBoundingClientRect();
  const destino = guia.getBoundingClientRect();
  const margemFoco = 4;
  if (destino.left < area.left + margemFoco) {
    faixa.scrollLeft += Math.floor(destino.left - area.left - margemFoco);
  } else if (destino.right > area.right - margemFoco) {
    faixa.scrollLeft += Math.ceil(destino.right - area.right + margemFoco);
  }
}

/** Atalhos roláveis para as mesmas seções que o trilho oferece no desktop. */
export function NavegacaoConfiguracoesMovel({
  atual,
  onEscolher,
}: {
  atual: DestinoConfiguracoes;
  onEscolher: (destino: DestinoConfiguracoes) => void;
}) {
  const navegacaoRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const navegacao = navegacaoRef.current;
    const ativo = navegacao?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!navegacao || !ativo) return;

    const revelarAtivo = () => revelarGuiaDeConfiguracoes(navegacao, ativo);

    revelarAtivo();
    const observador = new ResizeObserver(revelarAtivo);
    observador.observe(navegacao);
    observador.observe(ativo);
    return () => observador.disconnect();
  }, [atual]);

  const secoes = CATEGORIAS_CONFIGURACOES.flatMap<{ valor: DestinoConfiguracoes; rotulo: string }>(
    (categoria) => ("secoes" in categoria ? [...categoria.secoes] : [categoria]),
  );
  return (
    <Box
      ref={navegacaoRef}
      component="nav"
      aria-label="Seções de configurações"
      data-imprimir-ocultar=""
      sx={{
        display: { xs: "flex", lg: "none" },
        flexShrink: 0,
        overflowX: "auto",
        overscrollBehaviorX: "contain",
        scrollbarWidth: "thin",
        alignItems: "center",
        // Pílulas da referência; a faixa de 48 px garante o alvo de toque.
        px: espaco.lg,
        py: "10px",
        gap: espaco.xs,
        bgcolor: cor.fundoCartao,
        borderBottom: `1px solid ${cor.contornoVariante}`,
      }}
    >
      {secoes.map(({ valor, rotulo }) => (
        <ButtonBase
          key={valor}
          type="button"
          aria-current={valor === atual ? "page" : undefined}
          onFocus={(evento) => {
            const faixa = navegacaoRef.current;
            if (faixa && evento.currentTarget.matches(":focus-visible")) {
              revelarGuiaDeConfiguracoes(faixa, evento.currentTarget);
            }
          }}
          onClick={() => onEscolher(valor)}
          sx={{
            ...tipo.rotuloMedio,
            ...ESTILO_ALVO_TOQUE,
            flexShrink: 0,
            px: espaco.md,
            py: "6px",
            borderRadius: raio.pilula,
            bgcolor: valor === atual ? cor.primaria : cor.container,
            color: valor === atual ? cor.naPrimaria : cor.naSuperficieVariante,
            ...transicaoCores,
            "&:focus-visible": { outlineOffset: "2px" },
            "@media (forced-colors: active)": {
              border: "1px solid ButtonText",
              ...(valor === atual ? { borderColor: "Highlight", borderWidth: 2 } : {}),
            },
          }}
        >
          {valor === "geral" ? "Escola" : rotulo}
        </ButtonBase>
      ))}
    </Box>
  );
}
