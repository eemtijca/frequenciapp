"use client";

// Menu da conta: gatilho no rodapé do trilho (desktop) ou cartão da folha "Mais"
// (celular), com perfil, notificações, senha, Sobre, preferências e saída.
import { useId, useRef, useState, type ReactNode } from "react";
import Box from "@mui/material/Box";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import MenuList from "@mui/material/MenuList";
import type { Identidade } from "@/domain/usuarios";
import { rotuloDePapel, temCapacidade } from "@/domain/usuarios";
import {
  cor,
  espaco,
  familia,
  movimento,
  noEscuro,
  raio,
  sombraSoNoClaro,
  tipo,
  transicaoCores,
  truncar,
} from "@/theme/sistema";
import { useDialogoNativo } from "../ui/mui/dialogo-nativo";
import { Simbolo } from "../ui/mui/simbolo";
import { OpcoesAnimacoes, OpcoesTema, OpcoesZoom } from "./seletor-animacoes";

export type AcaoConta = "notificacoes" | "senha" | "sobre" | "sair";

interface Props {
  usuario: Identidade;
  movel: boolean;
  saindo: boolean;
  onAcao: (acao: AcaoConta, gatilho: HTMLElement | null) => void;
  /** Selo de estado no cartão do celular, como Online ou Offline. */
  estado?: ReactNode;
}

/** Inicial em círculo na cor da marca; o texto acompanha o tamanho do avatar. */
export function AvatarConta({ nome, tamanho }: { nome: string; tamanho: 36 | 40 | 44 | 48 }) {
  const texto =
    tamanho === 48
      ? { ...tipo.tituloGrande, fontFamily: familia.display }
      : tamanho === 36
        ? tipo.rotuloMedio
        : tipo.rotuloGrande;
  return (
    <Box
      component="span"
      aria-hidden="true"
      sx={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: tamanho,
        height: tamanho,
        flexShrink: 0,
        borderRadius: raio.pilula,
        bgcolor: cor.marca,
        color: cor.naMarca,
        ...texto,
      }}
    >
      {nome.trim().slice(0, 1).toUpperCase()}
    </Box>
  );
}

/** Duas linhas de identidade: principal em título médio e secundária em corpo pequeno. */
function Identificacao({
  principal,
  secundaria,
  corPrincipal = cor.naSuperficie,
  corSecundaria = cor.naSuperficieVariante,
}: {
  principal: string;
  secundaria: string;
  corPrincipal?: string;
  corSecundaria?: string;
}) {
  return (
    <Box component="span" sx={{ display: "block", minWidth: 0 }}>
      <Box
        component="span"
        sx={{ display: "block", ...tipo.tituloMedio, color: corPrincipal, ...truncar }}
      >
        {principal}
      </Box>
      <Box
        component="span"
        sx={{ display: "block", ...tipo.corpoPequeno, color: corSecundaria, ...truncar }}
      >
        {secundaria}
      </Box>
    </Box>
  );
}

const FOCO_ITEM = {
  'html[data-foco-teclado="true"] &.Mui-focusVisible, html[data-foco-teclado="true"] &:focus-visible':
    {
      bgcolor: cor.fundoRealce,
      boxShadow: `inset 0 0 0 2px ${cor.primaria}`,
    },
} as const;

/** Item do menu da conta: compacto no desktop e em título médio na folha do celular. */
function ItemConta({
  icone,
  rotulo,
  onClick,
  amplo,
  primeiro,
}: {
  icone: string;
  rotulo: string;
  onClick: () => void;
  amplo: boolean;
  primeiro: boolean;
}) {
  return (
    <MenuItem
      onClick={onClick}
      sx={{
        display: "flex",
        alignItems: "center",
        gap: espaco.md,
        minHeight: amplo ? 44 : 36,
        mt: primeiro ? (amplo ? 0 : espaco.sm) : amplo ? espaco.xs : "2px",
        px: amplo ? espaco.md : espaco.sm,
        py: amplo ? espaco.md : espaco.xs,
        borderRadius: amplo ? raio.md : raio.padrao,
        ...(amplo ? tipo.tituloMedio : tipo.corpoMedio),
        color: cor.naSuperficie,
        whiteSpace: "normal",
        ...transicaoCores,
        "@media (hover: hover)": { "&:hover": { bgcolor: cor.fundoRealce } },
        ...FOCO_ITEM,
      }}
    >
      <Simbolo
        nome={icone}
        tamanho={18}
        peso={600}
        sx={{ color: cor.naSuperficieVariante, flexShrink: 0 }}
      />
      <Box component="span" sx={{ minWidth: 0, ...truncar }}>
        {rotulo}
      </Box>
    </MenuItem>
  );
}

/** Itens, preferências e saída, iguais no popover do desktop e na folha do celular. */
function ConteudoDoMenu({
  usuario,
  saindo,
  amplo,
  acionar,
}: {
  usuario: Identidade;
  saindo: boolean;
  amplo: boolean;
  acionar: (acao: AcaoConta) => void;
}) {
  const notificacoes = temCapacidade(usuario.papel, "receberNotificacoes");
  return [
    notificacoes ? (
      <ItemConta
        key="notificacoes"
        icone="notifications"
        rotulo="Notificações"
        amplo={amplo}
        primeiro
        onClick={() => acionar("notificacoes")}
      />
    ) : null,
    <ItemConta
      key="senha"
      icone="key"
      rotulo="Trocar senha"
      amplo={amplo}
      primeiro={!notificacoes}
      onClick={() => acionar("senha")}
    />,
    <ItemConta
      key="sobre"
      icone="info"
      rotulo="Sobre"
      amplo={amplo}
      primeiro={false}
      onClick={() => acionar("sobre")}
    />,
    <Box
      key="preferencias"
      component="li"
      role="presentation"
      sx={{
        display: "flex",
        flexDirection: "column",
        gap: espaco.md,
        mt: amplo ? espaco.md : espaco.sm,
        pt: amplo ? espaco.md : espaco.sm,
        px: amplo ? 0 : espaco.sm,
        borderTop: `1px solid ${cor.contornoVariante}`,
        listStyle: "none",
      }}
    >
      {amplo ? <OpcoesTema variante="ampla" /> : null}
      <OpcoesAnimacoes variante={amplo ? "ampla" : "compacta"} />
      <OpcoesZoom variante={amplo ? "ampla" : "compacta"} />
    </Box>,
    <Box
      key="separador"
      component="li"
      role="separator"
      sx={{
        mt: amplo ? espaco.md : espaco.sm,
        height: 0,
        borderTop: `1px solid ${cor.contornoVariante}`,
        listStyle: "none",
      }}
    />,
    <MenuItem
      key="sair"
      onClick={() => acionar("sair")}
      disabled={saindo}
      sx={{
        display: "flex",
        alignItems: "center",
        justifyContent: amplo ? "center" : "flex-start",
        gap: amplo ? espaco.sm : espaco.md,
        // Mesmo alvo dos demais itens: 44 px no celular, 36 px no menu do desktop.
        minHeight: amplo ? 44 : 36,
        mt: amplo ? espaco.sm : espaco.xs,
        mb: amplo ? espaco.xs : 0,
        px: espaco.sm,
        py: amplo ? espaco.md : espaco.sm,
        borderRadius: amplo ? raio.md : raio.padrao,
        ...tipo.rotuloGrande,
        ...transicaoCores,
        ...(amplo
          ? {
              bgcolor: cor.erroContainer,
              color: cor.naErroContainer,
              "@media (hover: hover)": { "&:hover": { bgcolor: cor.erro, color: cor.naErro } },
            }
          : {
              color: cor.erro,
              "@media (hover: hover)": { "&:hover": { bgcolor: cor.erroContainer } },
            }),
        'html[data-foco-teclado="true"] &.Mui-focusVisible, html[data-foco-teclado="true"] &:focus-visible':
          {
            boxShadow: `inset 0 0 0 2px ${cor.primaria}`,
          },
      }}
    >
      <Simbolo nome="logout" tamanho={18} peso={600} sx={{ flexShrink: 0 }} />
      <Box component="span">Sair da conta</Box>
    </MenuItem>,
  ];
}

export function MenuConta({ usuario, movel, saindo, onAcao, estado }: Props) {
  return movel ? (
    <MenuContaMovel usuario={usuario} saindo={saindo} onAcao={onAcao} estado={estado} />
  ) : (
    <MenuContaDesktop usuario={usuario} saindo={saindo} onAcao={onAcao} />
  );
}

/** Desktop: gatilho no rodapé do trilho e popover ancorado acima dele. */
function MenuContaDesktop({ usuario, saindo, onAcao }: Omit<Props, "movel" | "estado">) {
  const [ancora, setAncora] = useState<HTMLButtonElement | null>(null);
  const gatilhoRef = useRef<HTMLButtonElement | null>(null);
  const idMenu = useId();
  const aberto = ancora !== null;
  const papel = rotuloDePapel(usuario.papel);

  function acionar(acao: AcaoConta) {
    setAncora(null);
    onAcao(acao, gatilhoRef.current);
  }

  return (
    <>
      <Box
        component="button"
        ref={gatilhoRef}
        type="button"
        aria-haspopup="menu"
        aria-label={`Conta de ${usuario.nome}`}
        aria-expanded={aberto}
        aria-controls={aberto ? idMenu : undefined}
        onClick={(evento) => setAncora(evento.currentTarget)}
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: espaco.sm,
          width: "100%",
          p: espaco.sm,
          border: 0,
          borderRadius: raio.padrao,
          textAlign: "left",
          ...transicaoCores,
          ...(aberto
            ? { bgcolor: cor.secundariaContainer, color: cor.naSecundariaContainer }
            : {
                bgcolor: "transparent",
                color: cor.naSuperficie,
                "@media (hover: hover)": { "&:hover": { bgcolor: cor.fundoRealce } },
              }),
        }}
      >
        <Box
          component="span"
          sx={{ display: "flex", alignItems: "center", gap: espaco.md, minWidth: 0 }}
        >
          <AvatarConta nome={usuario.nome} tamanho={36} />
          <Identificacao
            principal={usuario.nome}
            secundaria={papel}
            corPrincipal={aberto ? cor.naSecundariaContainer : cor.naSuperficie}
            corSecundaria={aberto ? cor.naSecundariaContainer : cor.naSuperficieVariante}
          />
        </Box>
        <Simbolo
          nome="unfold_more"
          tamanho={15}
          peso={600}
          sx={{
            flexShrink: 0,
            color: aberto ? cor.naSecundariaContainer : cor.naSuperficieVariante,
          }}
        />
      </Box>
      <Menu
        variant="menu"
        anchorEl={ancora}
        open={aberto}
        onClose={() => setAncora(null)}
        anchorOrigin={{ vertical: "top", horizontal: "left" }}
        transformOrigin={{ vertical: "bottom", horizontal: "left" }}
        marginThreshold={8}
        slotProps={{
          list: { id: idMenu, "aria-label": "Conta", sx: { p: 0 } },
          paper: {
            sx: {
              // O gatilho tem 8 px de respiro no rodapé; o menu fica 8 px acima do rodapé.
              mt: "-25px",
              width: 288,
              maxWidth: "calc(100vw - 24px)",
              maxHeight: "calc(100dvh - 16px)",
              p: espaco.md,
              boxSizing: "border-box",
              bgcolor: cor.fundoControle,
              backgroundImage: "none",
              border: `1px solid ${cor.contornoVariante}`,
              borderRadius: raio.xl,
              boxShadow: "none",
            },
          },
        }}
      >
        <Box
          component="li"
          role="presentation"
          sx={{
            display: "flex",
            alignItems: "center",
            gap: espaco.md,
            px: espaco.sm,
            pt: espaco.xs,
            pb: espaco.md,
            borderBottom: `1px solid ${cor.contornoVariante}`,
            listStyle: "none",
          }}
        >
          <AvatarConta nome={usuario.nome} tamanho={40} />
          <Identificacao principal={usuario.email} secundaria={`${usuario.nome} / ${papel}`} />
        </Box>
        <ConteudoDoMenu usuario={usuario} saindo={saindo} amplo={false} acionar={acionar} />
      </Menu>
    </>
  );
}

/** Celular: cartão da conta na folha "Mais" e folha inferior com o menu. */
function MenuContaMovel({ usuario, saindo, onAcao, estado }: Omit<Props, "movel">) {
  const [aberto, setAberto] = useState(false);
  const gatilhoRef = useRef<HTMLButtonElement | null>(null);
  const pendenteRef = useRef<AcaoConta | null>(null);
  const idMenu = useId();
  const papel = rotuloDePapel(usuario.papel);
  const { ref, montado, visivel, animado, aoTeclar } = useDialogoNativo({
    aberto,
    onFechar: () => setAberto(false),
    onFechado: () => {
      const pendente = pendenteRef.current;
      pendenteRef.current = null;
      if (pendente) onAcao(pendente, gatilhoRef.current);
    },
    focoInicial: (dialogo) => dialogo.querySelector<HTMLElement>('[role="menuitem"]'),
  });

  function acionar(acao: AcaoConta) {
    // Entrega a ação somente depois de sair da camada superior.
    if (pendenteRef.current) return;
    pendenteRef.current = acao;
    setAberto(false);
  }

  const transicao = animado
    ? visivel
      ? `${movimento.entrada.duracao} ${movimento.entrada.curva}`
      : `${movimento.saida.duracao} ${movimento.saida.curva}`
    : "0s";

  return (
    <>
      <Box
        component="button"
        ref={gatilhoRef}
        type="button"
        aria-haspopup="menu"
        aria-label={`Conta de ${usuario.nome}`}
        aria-expanded={aberto}
        aria-controls={aberto ? idMenu : undefined}
        aria-describedby={estado ? `${idMenu}-estado` : undefined}
        onClick={() => setAberto(true)}
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: espaco.md,
          width: "100%",
          p: espaco.lg,
          border: `1px solid ${cor.contornoVariante}`,
          borderRadius: raio.lg,
          bgcolor: cor.fundoCartao,
          color: cor.naSuperficie,
          textAlign: "left",
          ...sombraSoNoClaro,
          ...transicaoCores,
          "@media (hover: hover)": { "&:hover": { bgcolor: cor.fundoRealce } },
        }}
      >
        <Box
          component="span"
          sx={{ display: "flex", alignItems: "center", gap: espaco.md, minWidth: 0 }}
        >
          <AvatarConta nome={usuario.nome} tamanho={48} />
          <Identificacao principal={usuario.email} secundaria={`${usuario.nome} / ${papel}`} />
        </Box>
        <Box
          component="span"
          sx={{ display: "flex", alignItems: "center", gap: espaco.xs, flexShrink: 0 }}
        >
          {estado ? (
            <Box component="span" id={`${idMenu}-estado`}>
              {estado}
            </Box>
          ) : null}
          <Simbolo nome="chevron_right" tamanho={24} sx={{ color: cor.naSuperficieVariante }} />
        </Box>
      </Box>
      {montado ? (
        <Box
          component="dialog"
          ref={ref}
          aria-label="Menu do perfil"
          aria-modal="true"
          onKeyDown={aoTeclar}
          onClick={(evento) => {
            // O véu é o próprio diálogo: tocar fora da folha fecha o menu.
            if (evento.target === evento.currentTarget) setAberto(false);
          }}
          sx={{
            position: "fixed",
            inset: 0,
            width: "100%",
            height: "100%",
            maxWidth: "none",
            maxHeight: "none",
            m: 0,
            p: 0,
            border: 0,
            display: "flex",
            flexDirection: "column",
            justifyContent: "flex-end",
            bgcolor: visivel ? "rgba(24, 29, 25, 0.35)" : "rgba(24, 29, 25, 0)",
            [noEscuro]: {
              bgcolor: visivel ? "rgba(11, 15, 12, 0.75)" : "rgba(11, 15, 12, 0)",
            },
            transition: `background-color ${transicao}`,
            overflow: "hidden",
            "&::backdrop": { background: "transparent" },
            "&:not([open])": { display: "none" },
          }}
        >
          <Box
            sx={{
              display: "flex",
              flexDirection: "column",
              gap: espaco.md,
              maxHeight: "calc(100dvh - 24px)",
              overflowY: "auto",
              p: espaco.lg,
              pb: `calc(${espaco.lg} + env(safe-area-inset-bottom, 0px))`,
              bgcolor: cor.fundoCartao,
              color: cor.naSuperficie,
              borderTop: `1px solid ${cor.contornoVariante}`,
              borderRadius: `${raio.xl} ${raio.xl} 0 0`,
              transform: visivel ? "translateY(0)" : "translateY(100%)",
              transition: `transform ${transicao}`,
            }}
          >
            <Box
              aria-hidden="true"
              sx={{
                width: 40,
                height: 4,
                mx: "auto",
                flexShrink: 0,
                borderRadius: raio.pilula,
                bgcolor: cor.contornoVariante,
              }}
            />
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: espaco.md,
                pb: espaco.sm,
                borderBottom: `1px solid ${cor.contornoVariante}`,
              }}
            >
              <Box sx={{ display: "flex", alignItems: "center", gap: espaco.md, minWidth: 0 }}>
                <AvatarConta nome={usuario.nome} tamanho={44} />
                <Identificacao
                  principal={usuario.email}
                  secundaria={`${usuario.nome} / ${papel}`}
                />
              </Box>
              <Box
                component="button"
                type="button"
                aria-label="Fechar menu"
                onClick={() => setAberto(false)}
                sx={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: 36,
                  height: 36,
                  flexShrink: 0,
                  border: 0,
                  borderRadius: raio.pilula,
                  bgcolor: cor.fundoNeutro,
                  color: cor.naSuperficieVariante,
                  ...transicaoCores,
                  "@media (hover: hover)": { "&:hover": { color: cor.naSuperficie } },
                }}
              >
                <Simbolo nome="close" tamanho={18} peso={600} />
              </Box>
            </Box>
            <MenuList id={idMenu} aria-label="Conta" variant="menu" sx={{ p: 0, outline: "none" }}>
              <ConteudoDoMenu usuario={usuario} saindo={saindo} amplo acionar={acionar} />
            </MenuList>
          </Box>
        </Box>
      ) : null}
    </>
  );
}
