"use client";

// Menu lateral: os destinos em níveis (principal, Relatórios, Gestão e Configurações) e a conta
// no rodapé. A troca de nível não renderiza as telas.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Box from "@mui/material/Box";
import { CATEGORIAS_CONFIGURACOES } from "@/components/gestao/destinos-gestao";
import {
  CATALOGO_BI,
  CATALOGO_CADASTROS,
  CATALOGO_CONFIGURACOES,
  CATALOGO_RELATORIOS,
  CATALOGO_VISOES,
  type DestinoNavegacao,
  type DestinoRelatorios,
  type EntradaCatalogo,
} from "@/components/layout/catalogo-destinos";
import { MarcaTrilho } from "@/components/layout/marca";
import { Simbolo } from "@/components/ui/mui/simbolo";
import type { DestinoBarraInferior } from "@/domain/barra-inferior";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, movimento, raio, tipo, transicaoCores, truncar } from "@/theme/sistema";

type Nivel = "principal" | "relatorios" | "gestao" | "configuracoes";

interface Opcao {
  rotulo: string;
  icone: string;
  atual?: boolean;
  /** Há alterações não salvas no destino. */
  pendente?: boolean;
  /** O item abre outro nível do menu, uma tela ou uma página em outra aba. */
  abre: { nivel: Nivel } | { destino: DestinoNavegacao } | { href: string };
}

export interface PropsDoMenu {
  visoes: readonly DestinoBarraInferior[];
  /** Relatórios mostrados; sem a lista, todos. */
  relatorios?: readonly DestinoRelatorios[];
  comBi: boolean;
  /** Tela aberta, com a seção dela em Relatórios, Gestão e Configurações. */
  atual: DestinoNavegacao;
  pendentes: readonly DestinoBarraInferior[];
  onEscolher: (destino: DestinoNavegacao) => void;
  conta: ReactNode;
}

const GRUPOS_PRINCIPAIS: { rotulo: string; visoes: DestinoBarraInferior[] }[] = [
  { rotulo: "Diário", visoes: ["painel", "chamada", "chamada-parcial", "saidas"] },
  { rotulo: "Acadêmico", visoes: ["horarios", "gerador-horarios", "provas", "alunos"] },
  { rotulo: "Análise", visoes: ["relatorios"] },
  { rotulo: "Gestão", visoes: ["gestao"] },
];

/** Nível acima de cada um, com o texto do botão que volta para ele. */
const VOLTAS: Record<Exclude<Nivel, "principal">, { rotulo: string; nivel: Nivel }> = {
  relatorios: { rotulo: "Voltar ao menu principal", nivel: "principal" },
  gestao: { rotulo: "Voltar ao menu principal", nivel: "principal" },
  configuracoes: { rotulo: "Voltar para Gestão", nivel: "gestao" },
};

const chaves = <T extends string>(objeto: Record<T, unknown>) => Object.keys(objeto) as T[];

function nivelDaTela({ visao, configuracao }: DestinoNavegacao): Nivel {
  if (visao === "gestao") return configuracao ? "configuracoes" : "gestao";
  return visao === "relatorios" ? "relatorios" : "principal";
}

function gruposDoNivel(
  nivel: Nivel,
  { visoes, relatorios, comBi, atual, pendentes }: PropsDoMenu,
): { rotulo: string; opcoes: Opcao[] }[] {
  const opcao = ({ titulo, icone }: EntradaCatalogo, resto: Omit<Opcao, "rotulo" | "icone">) => ({
    rotulo: titulo,
    icone,
    ...resto,
  });
  if (nivel === "relatorios") {
    return [
      {
        rotulo: "Relatórios",
        opcoes: (relatorios ?? chaves(CATALOGO_RELATORIOS)).map((relatorio) =>
          opcao(CATALOGO_RELATORIOS[relatorio], {
            atual: atual.relatorio === relatorio,
            abre: { destino: { visao: "relatorios", relatorio } },
          }),
        ),
      },
    ];
  }
  if (nivel === "gestao") {
    return [
      {
        rotulo: "Cadastros",
        opcoes: chaves(CATALOGO_CADASTROS).map((cadastro) =>
          opcao(CATALOGO_CADASTROS[cadastro], {
            atual: atual.cadastro === cadastro,
            abre: { destino: { visao: "gestao", cadastro } },
          }),
        ),
      },
      {
        rotulo: "Sistema",
        opcoes: [
          {
            rotulo: "Configurações",
            icone: "settings",
            atual: atual.configuracao !== undefined,
            pendente: pendentes.includes("gestao"),
            abre: { nivel: "configuracoes" },
          },
        ],
      },
    ];
  }
  if (nivel === "configuracoes") {
    return CATEGORIAS_CONFIGURACOES.map((categoria) => ({
      rotulo:
        categoria.valor === "planilhas"
          ? "Integrações"
          : categoria.valor === "dados"
            ? "Sistema"
            : categoria.rotulo,
      opcoes: ("secoes" in categoria ? [...categoria.secoes] : [categoria]).map(({ valor }) =>
        opcao(CATALOGO_CONFIGURACOES[valor], {
          atual: atual.configuracao === valor,
          abre: { destino: { visao: "gestao", configuracao: valor } },
        }),
      ),
    }));
  }
  return GRUPOS_PRINCIPAIS.map((grupo) => ({
    rotulo: grupo.rotulo,
    opcoes: [
      ...grupo.visoes
        .filter((visao) => visoes.includes(visao))
        .map((visao) =>
          opcao(CATALOGO_VISOES[visao], {
            atual: atual.visao === visao,
            pendente: pendentes.includes(visao),
            abre:
              visao === "relatorios" || visao === "gestao"
                ? { nivel: visao }
                : { destino: { visao } },
          }),
        ),
      ...(comBi && grupo.rotulo === "Análise"
        ? [opcao(CATALOGO_BI, { abre: { href: "/bi" } })]
        : []),
    ],
  })).filter((grupo) => grupo.opcoes.length > 0);
}

const ESTILO_ITEM = {
  boxSizing: "border-box",
  display: "flex",
  alignItems: "center",
  gap: espaco.md,
  width: "100%",
  minHeight: TOKENS_LAYOUT.alvoToque,
  px: espaco.md,
  py: espaco.sm,
  border: 0,
  borderRadius: raio.lg,
  ...tipo.corpoGrande,
  fontWeight: 500,
  textAlign: "left",
  textDecoration: "none",
  cursor: "pointer",
  bgcolor: "transparent",
  color: cor.naSuperficieVariante,
  ...transicaoCores,
  "@media (hover: hover)": { "&:hover": { bgcolor: cor.fundoRealce, color: cor.naSuperficie } },
  '&[aria-current="page"]': {
    fontWeight: 600,
    bgcolor: cor.secundariaContainer,
    color: cor.naSecundariaContainer,
    "@media (forced-colors: active)": { borderInlineStart: "3px solid Highlight" },
  },
} as const;

export function OpcaoMenu({
  opcao,
  onNivel,
  onEscolher,
}: {
  opcao: Opcao;
  onNivel: (nivel: Nivel) => void;
  onEscolher: (destino: DestinoNavegacao) => void;
}) {
  const { rotulo, icone, atual = false, pendente, abre } = opcao;
  const externa = "href" in abre;
  return (
    <Box
      component={externa ? "a" : "button"}
      {...(externa
        ? {
            href: abre.href,
            target: "_blank",
            rel: "noopener",
            "aria-label": `${rotulo}, nova aba`,
          }
        : {
            type: "button",
            "aria-label": pendente ? `${rotulo} Alterações não salvas` : undefined,
            "aria-current": atual ? "page" : undefined,
            onClick: () => ("nivel" in abre ? onNivel(abre.nivel) : onEscolher(abre.destino)),
          })}
      data-nivel={"nivel" in abre ? abre.nivel : undefined}
      sx={ESTILO_ITEM}
    >
      <Simbolo nome={icone} tamanho={20} preenchido={atual} />
      <Box component="span" sx={{ flex: 1, minWidth: 0, ...truncar }}>
        {rotulo}
      </Box>
      {pendente ? (
        <Box
          component="span"
          aria-hidden="true"
          sx={{
            flexShrink: 0,
            width: 8,
            height: 8,
            borderRadius: raio.pilula,
            bgcolor: cor.erro,
            "@media (forced-colors: active)": { bgcolor: "CanvasText" },
          }}
        />
      ) : "nivel" in abre ? (
        <Simbolo nome="chevron_right" tamanho={18} />
      ) : null}
    </Box>
  );
}

const ESTILO_LISTA = { m: 0, p: 0, listStyle: "none" } as const;

/** O que a coluna do computador e a janela do celular mostram igual. */
export function ConteudoDoMenu({
  nivelInicial = "principal",
  marca,
  ...props
}: PropsDoMenu & { nivelInicial?: Nivel; marca?: ReactNode }) {
  const { atual, onEscolher, conta } = props;
  const nivelDaVisao = nivelDaTela(atual);
  const [aberto, setAberto] = useState<{ nivel: Nivel; sentido?: "entrar" | "voltar" }>({
    nivel: nivelInicial,
  });
  // Ao trocar de tela, o menu volta ao nível dela.
  const telaAtual = `${atual.visao}|${nivelDaVisao}`;
  const [tela, setTela] = useState(telaAtual);
  if (tela !== telaAtual) {
    setTela(telaAtual);
    if (aberto.nivel !== nivelDaVisao) setAberto({ nivel: nivelDaVisao });
  }

  const listaRef = useRef<HTMLUListElement>(null);
  const focoRef = useRef("");
  useLayoutEffect(() => {
    if (focoRef.current) listaRef.current?.querySelector<HTMLElement>(focoRef.current)?.focus();
    focoRef.current = "";
  }, [aberto]);
  function mudarNivel(nivel: Nivel, sentido: "entrar" | "voltar") {
    focoRef.current = sentido === "entrar" ? "[data-voltar]" : `[data-nivel="${aberto.nivel}"]`;
    setAberto({ nivel, sentido });
  }

  const volta = aberto.nivel === "principal" ? null : VOLTAS[aberto.nivel];
  return (
    <>
      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          px: espaco.md,
          py: espaco.lg,
          overflowX: "hidden",
          overflowY: "auto",
          overscrollBehavior: "contain",
        }}
      >
        {marca}
        <Box
          component="nav"
          aria-label="Seções do aplicativo"
          sx={{ mt: marca ? espaco.lg : undefined }}
        >
          <Box
            key={aberto.nivel}
            ref={listaRef}
            component="ul"
            sx={{
              ...ESTILO_LISTA,
              display: "flex",
              flexDirection: "column",
              gap: espaco.md,
              "@keyframes entrar-no-nivel": { from: { opacity: 0, translate: "24px 0" } },
              "@keyframes voltar-ao-nivel": { from: { opacity: 0, translate: "-24px 0" } },
              animation:
                aberto.sentido &&
                `${aberto.sentido === "entrar" ? "entrar-no-nivel" : "voltar-ao-nivel"} ${movimento.entrada.duracao} ${movimento.entrada.curva}`,
            }}
          >
            {volta && (
              <li>
                <Box
                  component="button"
                  type="button"
                  data-voltar=""
                  onClick={() => mudarNivel(volta.nivel, "voltar")}
                  sx={{ ...ESTILO_ITEM, ...tipo.corpoMedio }}
                >
                  <Simbolo nome="arrow_back" tamanho={20} />
                  {volta.rotulo}
                </Box>
              </li>
            )}
            {gruposDoNivel(aberto.nivel, props).map((grupo) => (
              <li key={grupo.rotulo}>
                <Box
                  component="span"
                  sx={{
                    display: "block",
                    px: espaco.md,
                    pb: espaco.xs,
                    ...tipo.rotuloMedio,
                    color: cor.naSuperficieVariante,
                  }}
                >
                  {grupo.rotulo}
                </Box>
                <Box component="ul" sx={ESTILO_LISTA}>
                  {grupo.opcoes.map((opcao) => (
                    <li key={opcao.rotulo}>
                      <OpcaoMenu
                        opcao={opcao}
                        onNivel={(nivel) => mudarNivel(nivel, "entrar")}
                        onEscolher={onEscolher}
                      />
                    </li>
                  ))}
                </Box>
              </li>
            ))}
          </Box>
        </Box>
      </Box>
      <Box sx={{ flexShrink: 0, p: espaco.md, borderTop: `1px solid ${cor.contornoVariante}` }}>
        {conta}
      </Box>
    </>
  );
}

/** Coluna fixa, à vista a partir de 1024 px. */
export function MenuLateral(props: PropsDoMenu) {
  return (
    <Box
      component="aside"
      aria-label="Navegação do aplicativo"
      sx={{
        display: { xs: "none", lg: "flex" },
        flexDirection: "column",
        flexShrink: 0,
        boxSizing: "border-box",
        width: TOKENS_LAYOUT.gaveta,
        height: "100%",
        bgcolor: cor.fundoCartao,
        borderRight: `1px solid ${cor.contornoVariante}`,
      }}
    >
      <ConteudoDoMenu {...props} nivelInicial={nivelDaTela(props.atual)} marca={<MarcaTrilho />} />
    </Box>
  );
}
