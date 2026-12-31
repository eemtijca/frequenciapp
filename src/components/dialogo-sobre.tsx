"use client";

// Janela institucional: privacidade, projeto, licença e versão do aplicativo.
import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import Link from "@mui/material/Link";
import pacote from "../../package.json";
import { Dialogo } from "@/components/ui/mui/dialogo";
import { Logotipo } from "@/components/ui/mui/logotipo";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { ROTA_PRIVACIDADE } from "@/lib/rotas-publicas";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, raio, tipo } from "@/theme/sistema";

interface Props {
  aberto: boolean;
  onAbrir: (aberto: boolean) => void;
  onDevolverFoco?: () => void;
}

const REPOSITORIO = "https://github.com/eemtijca/frequenciapp";

const DESENVOLVEDORES = [
  { nome: "Emanuel Lázaro", url: "https://github.com/emanuellcs" },
  { nome: "Prof. Josué Cavalcante", url: "https://github.com/wolf9611" },
];

const SALVAGUARDAS = [
  "Acesso por conta e permissão.",
  "Registro de operações administrativas.",
  "Integrações opcionais sob controle da gestão.",
];

function Secao({
  icone,
  titulo,
  children,
}: {
  icone: string;
  titulo: string;
  children: ReactNode;
}) {
  return (
    <Box
      component="section"
      aria-label={titulo}
      sx={{
        display: "grid",
        gap: espaco.sm,
        p: `${espaco.md} ${espaco.lg}`,
        border: `1px solid ${cor.contornoVariante}`,
        borderRadius: raio.lg,
        ...tipo.corpoMedio,
      }}
    >
      <Box
        component="h3"
        sx={{ display: "flex", alignItems: "center", gap: espaco.sm, m: 0, ...tipo.tituloMedio }}
      >
        <Simbolo nome={icone} sx={{ color: cor.primaria }} />
        {titulo}
      </Box>
      {children}
    </Box>
  );
}

function Atalho({ href, children }: { href: string; children: string }) {
  const externo = href.startsWith("http");
  return (
    <Link
      href={href}
      {...(externo && { target: "_blank", rel: "noopener noreferrer" })}
      underline="hover"
      sx={{
        display: "flex",
        alignItems: "center",
        gap: espaco.sm,
        minHeight: TOKENS_LAYOUT.alvoToque,
        ...tipo.rotuloGrande,
        // O fio que o tema põe sob os links ficaria solto na base da área de toque.
        "&::before": { content: "none" },
      }}
    >
      {children}
      {externo && <Simbolo nome="open_in_new" tamanho={18} />}
    </Link>
  );
}

export default function DialogoSobre({ aberto, onAbrir, onDevolverFoco }: Props) {
  return (
    <Dialogo
      aberto={aberto}
      onFechar={() => onAbrir(false)}
      onFechado={onDevolverFoco}
      devolverFoco={!onDevolverFoco}
      titulo="Sobre o FrequenciApp"
      descricao="EEMTI José Cláudio de Araújo"
    >
      <Box sx={{ display: "flex", alignItems: "center", gap: espaco.md, ...tipo.corpoMedio }}>
        <Logotipo tamanho={48} alt="" />
        Chamada, movimentações e indicadores da escola.
      </Box>

      <Secao icone="shield" titulo="Privacidade e LGPD">
        Dados de alunos restritos à equipe da escola, com tratamento conforme a LGPD.
        <Box component="ul" sx={{ m: 0, pl: "20px" }}>
          {SALVAGUARDAS.map((texto) => (
            <li key={texto}>{texto}</li>
          ))}
        </Box>
        Solicitações de dados: gestão da escola.
        <Atalho href={ROTA_PRIVACIDADE}>Como os dados são tratados</Atalho>
      </Secao>

      <Secao icone="code" titulo="Projeto">
        Código aberto mantido pela equipe da escola.
        <Atalho href={REPOSITORIO}>Repositório no GitHub</Atalho>
        <Box sx={{ color: cor.naSuperficieVariante }}>Desenvolvedores</Box>
        <Box sx={{ display: "flex", flexWrap: "wrap", columnGap: espaco.xl }}>
          {DESENVOLVEDORES.map(({ nome, url }) => (
            <Atalho key={url} href={url}>
              {nome}
            </Atalho>
          ))}
        </Box>
      </Secao>

      <Secao icone="gavel" titulo="Licença">
        MIT, com o texto completo no repositório.
        <Atalho href={`${REPOSITORIO}/blob/main/LICENSE`}>Ler a licença</Atalho>
      </Secao>

      <Box component="p" sx={{ m: 0, ...tipo.corpoPequeno, color: cor.naSuperficieVariante }}>
        Versão {pacote.version}
      </Box>
    </Dialogo>
  );
}
