"use client";

// Folha "Mais" mobile: navegação por grupo em lista ou grade, cartão de contexto e rascunhos.
import { useId, useRef, useState, type TouchEvent } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Fade from "@mui/material/Fade";
import { useDialogoNativo } from "@/components/ui/mui/dialogo-nativo";
import Grid from "@mui/material/Grid";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import type { Theme } from "@mui/material/styles";
import type { Identidade } from "@/domain/usuarios";
import { MenuConta, type AcaoConta } from "@/components/conta/menu-conta";
import { useAnimacoesDaInterface } from "@/theme/animacoes-da-interface";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, raio, tipo } from "@/theme/sistema";
import { Logotipo } from "@/components/ui/mui/logotipo";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { GrupoOpcoes } from "@/components/ui/mui/grupo-opcoes";
import { usePreferenciaFolhaMais, type PreferenciaFolhaMais } from "./preferencia-folha-mais";
import { juntarGruposUnitarios } from "./contexto-folha-mais";
import type {
  CartaoContextoFolha,
  ContextoFolhaMais,
  DestinoFolhaMais,
  ItemFolhaMais,
} from "./contexto-folha-mais";

interface Props {
  aberto: boolean;
  onFechar: () => void;
  onEscolher: (destino: DestinoFolhaMais) => void;
  usuario: Identidade;
  online: boolean;
  contexto: ContextoFolhaMais;
  saindo?: boolean;
  onAcaoConta?: (acao: AcaoConta, gatilho: HTMLElement | null) => void;
  /** Chamado quando a transição de saída termina; o shell devolve o foco nesse momento. */
  onFechado?: (porPonteiro: boolean) => void;
}

const OPCOES_LAYOUT = [
  { valor: "lista", rotulo: "Lista" },
  { valor: "grade", rotulo: "Grade" },
] as const;

const OPCOES_COLUNAS = [
  { valor: "2", rotulo: "2" },
  { valor: "3", rotulo: "3" },
] as const;

const TITULO_CARTAO: Record<CartaoContextoFolha["tipo"], string> = {
  rascunho: "pending_actions",
  "chamada-hoje": "checklist",
  feriado: "event",
};

function tonsDoCartao(tipo: CartaoContextoFolha["tipo"]) {
  return (tema: Theme) => {
    if (tipo === "rascunho") {
      return {
        backgroundColor: "#FEF3C7",
        color: "#78350F",
        borderColor: "#FDE68A",
        ...tema.applyStyles("dark", {
          backgroundColor: "#382A08",
          color: "#FDE68A",
          borderColor: "#78350F",
        }),
      };
    }
    if (tipo === "feriado") {
      return {
        backgroundColor: "#DBEAFE",
        color: "#1E3A8A",
        borderColor: "#BFDBFE",
        ...tema.applyStyles("dark", {
          backgroundColor: "#172554",
          color: "#BFDBFE",
          borderColor: "#1E40AF",
        }),
      };
    }
    return {
      backgroundColor: "#D9F9E1",
      color: "#1B3626",
      borderColor: "#B9EACB",
      ...tema.applyStyles("dark", {
        backgroundColor: "#314D3C",
        color: "#D9F9E1",
        borderColor: "#496553",
      }),
    };
  };
}

export function FolhaMais({
  aberto,
  onFechar,
  onEscolher,
  usuario,
  online,
  contexto,
  saindo = false,
  onAcaoConta,
  onFechado,
}: Props) {
  const tituloId = useId();
  const { animacoesAtivas } = useAnimacoesDaInterface();
  const { preferencia, definir } = usePreferenciaFolhaMais();
  const emGrade = preferencia.layout === "grade";
  const grupos = emGrade ? juntarGruposUnitarios(contexto.grupos) : contexto.grupos;
  const inicioArrasto = useRef<number | null>(null);
  const [arrastando, setArrastando] = useState(false);
  const [deslocamento, setDeslocamento] = useState(0);
  const {
    ref: refDialogo,
    montado,
    visivel,
    aoTeclar,
  } = useDialogoNativo({
    aberto,
    onFechar,
    onFechado,
    devolverFoco: false,
    focoInicial: (dialogo) => dialogo.querySelector<HTMLElement>("[data-fechar-folha]"),
  });

  function acionar(destino: DestinoFolhaMais) {
    if ("externa" in destino) {
      window.open(destino.externa, "_blank", "noopener,noreferrer");
      onFechar();
      return;
    }
    onEscolher(destino);
  }

  function aoTocarInicio(evento: TouchEvent<HTMLElement>) {
    inicioArrasto.current = evento.touches[0]?.clientY ?? null;
    setArrastando(true);
  }

  function aoTocarMover(evento: TouchEvent<HTMLElement>) {
    const inicio = inicioArrasto.current;
    const atual = evento.touches[0]?.clientY;
    if (inicio === null || atual === undefined) return;
    setDeslocamento(Math.max(0, atual - inicio));
  }

  function aoTocarFim() {
    const deveFechar = deslocamento > 90;
    inicioArrasto.current = null;
    setArrastando(false);
    setDeslocamento(0);
    if (deveFechar) onFechar();
  }

  const cartao = contexto.cartao;

  return montado ? (
    <Box
      component="dialog"
      ref={refDialogo}
      closedby="closerequest"
      aria-labelledby={tituloId}
      aria-modal="true"
      onKeyDown={aoTeclar}
      onClick={(evento) => {
        if (evento.target === evento.currentTarget) onFechar();
      }}
      sx={{
        position: "fixed",
        inset: 0,
        m: 0,
        p: 0,
        border: 0,
        width: "100%",
        height: "100%",
        maxWidth: "none",
        maxHeight: "none",
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-end",
        bgcolor: visivel ? "rgba(0, 0, 0, 0.5)" : "transparent",
        transition: animacoesAtivas ? "background-color 150ms ease" : "none",
        "&::backdrop": { background: "transparent" },
        "&:not([open])": { display: "none" },
      }}
    >
      <Box
        sx={{
          display: "flex",
          flexDirection: "column",
          width: "100%",
          maxHeight: "92dvh",
          borderRadius: "24px 24px 0 0",
          bgcolor: "background.default",
          overflow: "hidden",
          minHeight: 0,
          transform:
            deslocamento > 0
              ? `translateY(${deslocamento}px)`
              : visivel
                ? "translateY(0)"
                : "translateY(100%)",
          transition:
            arrastando || !animacoesAtivas ? "none" : "transform 150ms cubic-bezier(.2, 0, 0, 1)",
        }}
      >
        <Box
          onTouchStart={aoTocarInicio}
          onTouchMove={aoTocarMover}
          onTouchEnd={aoTocarFim}
          onTouchCancel={aoTocarFim}
          sx={{ touchAction: "none", flexShrink: 0, px: 2, pt: 1.5, pb: 1 }}
        >
          <Box
            aria-hidden="true"
            sx={{
              width: 40,
              height: 4,
              borderRadius: 999,
              bgcolor: "divider",
              mx: "auto",
              mb: 1.5,
            }}
          />
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
            <Logotipo tamanho={28} alt="" />
            <Typography id={tituloId} component="h2" variant="h2" sx={{ flex: 1, minWidth: 0 }}>
              Mais
            </Typography>
            {/* Atualizar, notificações e tema ficam no cabeçalho do app, sem duplicação aqui. */}
            <IconButton
              aria-label="Fechar menu"
              data-fechar-folha=""
              onClick={onFechar}
              sx={{ width: TOKENS_LAYOUT.alvoToque, height: TOKENS_LAYOUT.alvoToque }}
            >
              <Simbolo nome="close" tamanho={22} />
            </IconButton>
          </Box>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {contexto.dataRotulo}
          </Typography>
        </Box>

        <Box
          sx={{
            overflowY: "auto",
            overscrollBehavior: "contain",
            minHeight: 0,
            flex: 1,
            px: 2,
            pt: 1,
            pb: 2,
            paddingBottom: "max(16px, env(safe-area-inset-bottom, 0px))",
          }}
        >
          <MenuConta
            usuario={usuario}
            movel
            saindo={saindo}
            onAcao={(acao, gatilho) => onAcaoConta?.(acao, gatilho)}
            estado={
              <Box
                component="span"
                sx={{
                  display: "inline-flex",
                  alignItems: "center",
                  borderRadius: raio.pilula,
                  px: "8px",
                  py: "2px",
                  ...tipo.rotuloPequeno,
                  bgcolor: online ? cor.presente : cor.aviso,
                  color: online ? cor.naPresente : cor.naAviso,
                }}
              >
                {online ? "Online" : "Offline"}
                {contexto.atualizadoRotulo ? (
                  <span className="leitura-assistiva">{`, ${contexto.atualizadoRotulo}`}</span>
                ) : null}
              </Box>
            }
          />

          {cartao && (
            <Box
              component={cartao.tipo === "feriado" ? "div" : (ButtonBase as never)}
              {...(cartao.tipo !== "feriado"
                ? {
                    type: "button",
                    onClick: () => acionar(cartao.destino),
                    "aria-label": `${cartao.titulo}. ${cartao.texto}`,
                  }
                : { role: "status" })}
              sx={[
                {
                  display: "flex",
                  alignItems: "center",
                  gap: 1.5,
                  width: "100%",
                  textAlign: "left",
                  mt: 2,
                  p: 2,
                  borderRadius: "16px",
                  border: "1px solid",
                },
                tonsDoCartao(cartao.tipo),
              ]}
            >
              <Simbolo nome={TITULO_CARTAO[cartao.tipo]} tamanho={24} />
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Typography variant="subtitle1" sx={{ color: "inherit" }}>
                  {cartao.titulo}
                </Typography>
                <Typography variant="body2" sx={{ color: "inherit", opacity: 0.85 }}>
                  {cartao.texto}
                </Typography>
              </Box>
              {cartao.tipo !== "feriado" && (
                <Simbolo
                  nome="chevron_right"
                  tamanho={20}
                  sx={{ color: "inherit", flexShrink: 0 }}
                />
              )}
            </Box>
          )}

          <Box
            sx={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              gap: 1,
              mt: 2,
            }}
          >
            <Box>
              <Typography
                variant="caption"
                color="text.secondary"
                component="p"
                aria-hidden="true"
                sx={{ px: 1, mb: 0.5 }}
              >
                Layout
              </Typography>
              <GrupoOpcoes
                rotulo="Layout do menu"
                valor={preferencia.layout}
                opcoes={OPCOES_LAYOUT}
                onValor={(layout) => definir({ layout })}
              />
            </Box>
            {emGrade && (
              <Box>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  component="p"
                  aria-hidden="true"
                  sx={{ px: 1, mb: 0.5 }}
                >
                  Colunas
                </Typography>
                <GrupoOpcoes
                  rotulo="Colunas da grade"
                  valor={preferencia.colunas === 2 ? "2" : "3"}
                  opcoes={OPCOES_COLUNAS}
                  onValor={(colunas) => definir({ colunas: colunas === "2" ? 2 : 3 })}
                />
              </Box>
            )}
          </Box>

          {grupos.map((grupo, indiceGrupo) => (
            <Fade
              key={grupo.titulo}
              in={aberto}
              timeout={animacoesAtivas ? 220 : 0}
              style={{ transitionDelay: animacoesAtivas ? `${indiceGrupo * 45}ms` : "0ms" }}
            >
              <Box component="section" aria-label={grupo.titulo} sx={{ mt: 2 }}>
                <Typography variant="overline" color="text.secondary" sx={{ px: 1 }}>
                  {grupo.titulo}
                </Typography>
                <Grid
                  container
                  columns={emGrade ? preferencia.colunas : 1}
                  spacing={emGrade ? 1 : 0.5}
                  sx={{
                    mt: 0.75,
                    // Na lista a seção é um painel só; na grade cada destino é um cartão, e as
                    // colunas ficam alinhadas de uma seção para a outra.
                    ...(!emGrade && {
                      p: 0.5,
                      border: 1,
                      borderColor: "divider",
                      borderRadius: "16px",
                      bgcolor: "background.paper",
                    }),
                  }}
                >
                  {grupo.itens.map((item) => (
                    <Grid key={JSON.stringify(item.destino)} size={1}>
                      <ItemFolha item={item} preferencia={preferencia} aoEscolher={acionar} />
                    </Grid>
                  ))}
                </Grid>
              </Box>
            </Fade>
          ))}

          {cartao?.tipo !== "rascunho" && (
            <Box
              sx={(tema) => ({
                display: "flex",
                alignItems: "center",
                gap: 1.5,
                mt: 2.5,
                p: 2,
                borderRadius: "16px",
                border: "1px solid",
                borderColor: tema.vars.palette.divider,
                backgroundColor: "#F1F5EF",
                color: "text.secondary",
                ...tema.applyStyles("dark", { backgroundColor: "#181D19" }),
              })}
            >
              <Simbolo
                nome={contexto.rascunhosPendentes ? "pending_actions" : "offline_pin"}
                tamanho={22}
                sx={{
                  color: contexto.rascunhosPendentes ? "alerta.main" : "secondary.main",
                  flexShrink: 0,
                }}
              />
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="subtitle2" sx={{ color: "text.primary" }}>
                  Rascunhos locais
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {contexto.textoRascunhos}
                </Typography>
              </Box>
            </Box>
          )}
        </Box>
      </Box>
    </Box>
  ) : null;
}

function ItemFolha({
  item,
  preferencia,
  aoEscolher,
}: {
  item: ItemFolhaMais;
  preferencia: PreferenciaFolhaMais;
  aoEscolher: (destino: DestinoFolhaMais) => void;
}) {
  const subtituloId = useId();
  const emGrade = preferencia.layout === "grade";
  // Altura comum dos cartões: no celular com 3 colunas, os textos ocupam até duas linhas.
  const alturaMinima = !emGrade ? 56 : preferencia.colunas === 3 ? { xs: 128, sm: 98 } : 98;
  const externa = "externa" in item.destino ? item.destino.externa : undefined;
  // Na grade o sinal vai ao canto do cartão; na lista, ao fim da linha.
  const posicaoSinal = emGrade ? ({ position: "absolute", top: 8, right: 8 } as const) : {};
  const fundoEmRepouso = (tema: Theme) =>
    emGrade ? tema.vars.palette.background.paper : "transparent";
  return (
    <ButtonBase
      aria-describedby={subtituloId}
      {...(externa
        ? {
            component: "a",
            href: externa,
            target: "_blank",
            rel: "noopener noreferrer",
            "aria-label": `${item.titulo}, nova aba`,
          }
        : {
            type: "button",
            "aria-label": item.pendente
              ? `${item.acessivel ?? item.titulo}. Alterações não salvas`
              : (item.acessivel ?? item.titulo),
            "aria-current": item.ativo ? "page" : undefined,
            onClick: () => aoEscolher(item.destino),
          })}
      sx={(tema) => ({
        position: "relative",
        display: "flex",
        flexDirection: emGrade ? "column" : "row",
        alignItems: emGrade ? "flex-start" : "center",
        justifyContent: "flex-start",
        gap: emGrade ? 1 : 1.5,
        width: "100%",
        height: "100%",
        minHeight: alturaMinima,
        p: 1,
        border: emGrade ? 1 : 0,
        borderColor: item.ativo ? "primary.main" : "divider",
        borderRadius: "12px",
        textAlign: "left",
        color: item.ativo ? "text.primary" : "text.secondary",
        backgroundColor: item.ativo ? "#D9F9E1" : fundoEmRepouso(tema),
        "&:hover": {
          backgroundColor: item.ativo ? "#C9F2D4" : tema.vars.palette.action.hover,
        },
        ...tema.applyStyles("dark", {
          backgroundColor: item.ativo ? "#314D3C" : fundoEmRepouso(tema),
          "&:hover": {
            backgroundColor: item.ativo ? "#3A5A46" : tema.vars.palette.action.hover,
          },
        }),
      })}
    >
      <Box
        sx={(tema) => ({
          width: 40,
          height: 40,
          borderRadius: "12px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
          backgroundColor: item.ativo ? "#FFFFFF" : "#F1F5EF",
          color: item.ativo ? "primary.main" : "secondary.main",
          ...tema.applyStyles("dark", {
            backgroundColor: item.ativo ? "#1C211D" : "#272B28",
            color: item.ativo ? "#8AD7A9" : "#AFCEB8",
          }),
        })}
      >
        <Simbolo nome={item.icone} tamanho={22} preenchido={item.ativo} />
      </Box>
      <Box component="span" sx={{ flex: emGrade ? "none" : 1, width: "100%", minWidth: 0 }}>
        <Box
          component="span"
          sx={{
            ...(emGrade ? tipo.rotuloMedio : tipo.corpoGrande),
            display: "block",
            fontWeight: item.ativo ? 700 : 500,
            color: "text.primary",
          }}
        >
          {item.titulo}
        </Box>
        <Box
          component="span"
          id={subtituloId}
          sx={{
            ...(emGrade ? tipo.rotuloPequeno : tipo.corpoPequeno),
            display: "block",
            fontWeight: 400,
            color: "text.secondary",
          }}
        >
          {item.subtitulo}
        </Box>
      </Box>
      {item.pendente && (
        <Box
          component="span"
          aria-hidden="true"
          sx={{
            ...posicaoSinal,
            width: 8,
            height: 8,
            flexShrink: 0,
            borderRadius: "50%",
            bgcolor: "alerta.main",
          }}
        />
      )}
      {(externa || !emGrade) && (
        <Simbolo
          nome={externa ? "open_in_new" : "chevron_right"}
          tamanho={emGrade ? 14 : 18}
          sx={{ ...posicaoSinal, flexShrink: 0, color: "text.secondary" }}
        />
      )}
    </ButtonBase>
  );
}
