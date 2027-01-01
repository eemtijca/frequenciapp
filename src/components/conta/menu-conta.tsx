"use client";

// Menu da conta: aberto pelo rodapé do menu lateral no computador ou, no celular, pelo cartão da
// folha "Mais" ou do menu lateral, com os mesmos itens, preferências e saída.
import { useId, useRef, useState, type ReactNode } from "react";
import Box from "@mui/material/Box";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import MenuList from "@mui/material/MenuList";
import type { Identidade } from "@/domain/usuarios";
import { rotuloDePapel, temCapacidade } from "@/domain/usuarios";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, raio, sombraSoNoClaro, tipo, transicaoCores, truncar } from "@/theme/sistema";
import { BotaoIcone } from "../ui/mui/botao";
import { Simbolo } from "../ui/mui/simbolo";
import { SuperficieModal } from "../ui/mui/superficie-modal";
import { PreferenciasAparencia } from "./preferencias-aparencia";

export type AcaoConta = "notificacoes" | "senha" | "sobre" | "sair";

interface Props {
  usuario: Identidade;
  movel: boolean;
  saindo: boolean;
  onAcao: (acao: AcaoConta, gatilho: HTMLElement | null) => void;
  /** Selo de estado no cartão do celular, como Online ou Offline. */
  estado?: ReactNode;
}

const DIVISORIA = `1px solid ${cor.contornoVariante}`;

/** Inicial da pessoa na cor da marca, com duas linhas de identificação ao lado. */
function Pessoa({ nome, linhas }: { nome: string; linhas: readonly [string, string] }) {
  return (
    <Box
      component="span"
      sx={{ display: "flex", flex: 1, alignItems: "center", gap: espaco.md, minWidth: 0 }}
    >
      <Box
        component="span"
        aria-hidden="true"
        sx={{
          display: "grid",
          placeItems: "center",
          width: 40,
          height: 40,
          flexShrink: 0,
          borderRadius: raio.pilula,
          bgcolor: cor.marca,
          color: cor.naMarca,
          ...tipo.rotuloGrande,
        }}
      >
        {nome.trim().slice(0, 1).toUpperCase()}
      </Box>
      <Box component="span" sx={{ display: "grid", minWidth: 0 }}>
        <Box component="span" sx={{ ...tipo.tituloMedio, ...truncar }}>
          {linhas[0]}
        </Box>
        <Box
          component="span"
          sx={{ ...tipo.corpoPequeno, color: cor.naSuperficieVariante, ...truncar }}
        >
          {linhas[1]}
        </Box>
      </Box>
    </Box>
  );
}

const ESTILO_GATILHO = {
  display: "flex",
  alignItems: "center",
  gap: espaco.sm,
  width: "100%",
  textAlign: "left",
  color: cor.naSuperficie,
  ...transicaoCores,
  "@media (hover: hover)": { "&:hover": { bgcolor: cor.fundoRealce } },
} as const;

const ESTILO_ITEM = {
  gap: espaco.md,
  minHeight: TOKENS_LAYOUT.controle.medio,
  px: espaco.sm,
  borderRadius: raio.md,
  ...tipo.corpoGrande,
  "@media (hover: hover)": { "&:hover": { bgcolor: cor.fundoRealce } },
} as const;

/** Os filhos diretos do menu precisam ser itens de lista, por isso a lista sem fragmento. */
function ItensDaConta({
  usuario,
  saindo,
  movel = false,
  acionar,
}: {
  usuario: Identidade;
  saindo: boolean;
  movel?: boolean;
  acionar: (acao: AcaoConta) => void;
}) {
  const itens = [
    { acao: "notificacoes", icone: "notifications", rotulo: "Notificações" },
    { acao: "senha", icone: "key", rotulo: "Trocar senha" },
    { acao: "sobre", icone: "info", rotulo: "Sobre" },
  ] as const;
  return [
    ...itens
      .filter(
        ({ acao }) =>
          acao !== "notificacoes" || temCapacidade(usuario.papel, "receberNotificacoes"),
      )
      .map(({ acao, icone, rotulo }) => (
        <MenuItem key={acao} onClick={() => acionar(acao)} sx={{ "&&": ESTILO_ITEM }}>
          <Simbolo nome={icone} tamanho={20} sx={{ color: cor.naSuperficieVariante }} />
          {rotulo}
        </MenuItem>
      )),
    <Box
      key="preferencias"
      component="li"
      role="presentation"
      sx={{
        my: espaco.sm,
        px: espaco.sm,
        py: espaco.md,
        borderBlock: DIVISORIA,
        listStyle: "none",
      }}
    >
      <PreferenciasAparencia comNavegacao={movel} />
    </Box>,
    <MenuItem
      key="sair"
      onClick={() => acionar("sair")}
      disabled={saindo}
      sx={{ "&&": { ...ESTILO_ITEM, color: cor.erro } }}
    >
      <Simbolo nome="logout" tamanho={20} />
      Sair da conta
    </MenuItem>,
  ];
}

export function MenuConta({ movel, estado, ...conta }: Props) {
  return movel ? <MenuContaMovel estado={estado} {...conta} /> : <MenuContaDesktop {...conta} />;
}

/** Computador: gatilho no rodapé do menu lateral e popover acima dele. */
function MenuContaDesktop({ usuario, saindo, onAcao }: Omit<Props, "movel" | "estado">) {
  const [ancora, setAncora] = useState<HTMLButtonElement | null>(null);
  const gatilhoRef = useRef<HTMLButtonElement | null>(null);
  const idMenu = useId();
  const aberto = ancora !== null;
  const papel = rotuloDePapel(usuario.papel);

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
          ...ESTILO_GATILHO,
          p: espaco.sm,
          border: 0,
          borderRadius: raio.md,
          bgcolor: aberto ? cor.fundoRealce : "transparent",
        }}
      >
        <Pessoa nome={usuario.nome} linhas={[usuario.nome, papel]} />
        <Simbolo nome="unfold_more" tamanho={18} sx={{ color: cor.naSuperficieVariante }} />
      </Box>
      <Menu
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
              width: 304,
              maxWidth: "calc(100vw - 24px)",
              maxHeight: "calc(100dvh - 16px)",
              p: espaco.md,
              boxSizing: "border-box",
              bgcolor: cor.fundoControle,
              borderRadius: raio.xl,
              boxShadow: "none",
            },
          },
        }}
      >
        <Box
          component="li"
          role="presentation"
          sx={{ display: "flex", px: espaco.sm, pt: espaco.xs, pb: espaco.sm, listStyle: "none" }}
        >
          <Pessoa nome={usuario.nome} linhas={[usuario.email, `${usuario.nome} / ${papel}`]} />
        </Box>
        <ItensDaConta
          usuario={usuario}
          saindo={saindo}
          acionar={(acao) => {
            setAncora(null);
            onAcao(acao, gatilhoRef.current);
          }}
        />
      </Menu>
    </>
  );
}

/** Celular: cartão da conta na folha "Mais" ou no menu lateral, que abre o menu em uma janela. */
function MenuContaMovel({ usuario, saindo, onAcao, estado }: Omit<Props, "movel">) {
  const [aberto, setAberto] = useState(false);
  const gatilhoRef = useRef<HTMLButtonElement | null>(null);
  const pendenteRef = useRef<AcaoConta | null>(null);
  const idMenu = useId();
  const pessoa = (
    <Pessoa
      nome={usuario.nome}
      linhas={[usuario.email, `${usuario.nome} / ${rotuloDePapel(usuario.papel)}`]}
    />
  );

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
          ...ESTILO_GATILHO,
          p: espaco.lg,
          border: DIVISORIA,
          borderRadius: raio.lg,
          bgcolor: cor.fundoCartao,
          ...sombraSoNoClaro,
        }}
      >
        {pessoa}
        {estado ? (
          <Box component="span" id={`${idMenu}-estado`} sx={{ flexShrink: 0 }}>
            {estado}
          </Box>
        ) : null}
        <Simbolo nome="chevron_right" tamanho={20} sx={{ color: cor.naSuperficieVariante }} />
      </Box>
      <SuperficieModal
        aberto={aberto}
        onFechar={() => setAberto(false)}
        // A ação só começa depois que a janela sai, para não disputar o foco com ela.
        onFechado={() => {
          const pendente = pendenteRef.current;
          pendenteRef.current = null;
          if (pendente) onAcao(pendente, gatilhoRef.current);
        }}
        rotulo="Menu do perfil"
        focoInicial={(janela) => janela.querySelector<HTMLElement>('[role="menuitem"]')}
      >
        <Box sx={{ display: "flex", gap: espaco.md, p: espaco.lg, pb: espaco.sm }}>
          {pessoa}
          <BotaoIcone
            rotulo="Fechar menu"
            variante="suave"
            icone={<Simbolo nome="close" />}
            onClick={() => setAberto(false)}
          />
        </Box>
        <MenuList
          id={idMenu}
          aria-label="Conta"
          variant="menu"
          sx={{ px: espaco.sm, pt: 0, pb: espaco.md, outline: "none" }}
        >
          <ItensDaConta
            usuario={usuario}
            saindo={saindo}
            movel
            acionar={(acao) => {
              if (pendenteRef.current) return;
              pendenteRef.current = acao;
              setAberto(false);
            }}
          />
        </MenuList>
      </SuperficieModal>
    </>
  );
}
