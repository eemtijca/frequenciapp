"use client";

// Entrada responsiva com identidade visual e formulário de autenticação compartilhado.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import Box from "@mui/material/Box";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import Link from "@mui/material/Link";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { Alerta } from "@/components/ui/mui/alerta";
import { Botao } from "@/components/ui/mui/botao";
import { Campo } from "@/components/ui/mui/campo";
import { CampoSenha } from "@/components/ui/mui/campo-senha";
import { Logotipo } from "@/components/ui/mui/logotipo";
import { SeletorTema } from "@/components/ui/mui/seletor-tema";
import { AlertaCompacto, type VarianteEstado } from "@/components/ui/mui/tela-estado";
import { CampoTexto } from "@/components/ui/mui/text-field";
import DialogoSobre from "@/components/dialogo-sobre";
import { pedir, corpoJson, ErroApi } from "@/lib/api-cliente";
import { useAcaoUnica } from "@/lib/use-acao-unica";
import { useAvisoDeExpiracao, useTransicaoDeEntrada } from "./transicao-sessao";
import { ROTA_PRIVACIDADE } from "@/lib/rotas-publicas";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, familia, raio, sombraSoNoClaro, tipo } from "@/theme/sistema";
import { Simbolo } from "../ui/mui/simbolo";

const CHAVE_EMAIL = "frequenciapp:email";
const CHAVE_AVISO = "frequenciapp:aviso-entrada";
const TEXTO_RASCUNHO_LOCAL =
  "Sem conexão, as marcações podem ficar como rascunho nesta aba. Quando a conexão voltar, confira e salve a chamada.";

const DESTAQUES = [
  {
    icone: "touch_app",
    titulo: "Chamada em poucos toques",
    texto:
      "Todos os alunos começam presentes. Marque apenas quem faltou, escolha o motivo e salve.",
  },
  {
    icone: "analytics",
    titulo: "Resumo diário e semanal",
    texto:
      "Cobertura das turmas, taxa de infrequência e registros pendentes na Seduc em um painel único.",
  },
  {
    icone: "wifi_off",
    titulo: "Rascunho local sem internet",
    texto: TEXTO_RASCUNHO_LOCAL,
  },
] as const;

const LINK_DISCRETO = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minHeight: TOKENS_LAYOUT.alvoToque,
  minWidth: TOKENS_LAYOUT.alvoToque,
  color: cor.naSuperficieVariante,
  ...tipo.corpoPequeno,
  textDecoration: "none",
  // Sem o fio decorativo do tema: na referência os atalhos são texto simples.
  "&::before": { display: "none" },
  "&:hover": { color: cor.primaria, textDecoration: "underline" },
} as const;

function MarcaEntrada() {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: "12px" }}>
      <Logotipo tamanho={40} raio={12} alt="" prioridade />
      <Box>
        <Typography
          component="p"
          sx={{ ...tipo.tituloGrande, fontFamily: familia.display, color: "inherit" }}
        >
          FrequenciApp
        </Typography>
        <Typography
          component="p"
          sx={(tema) => ({
            ...tipo.rotuloPequeno,
            color: "#D9F9E1",
            ...tema.applyStyles("dark", { color: cor.primaria }),
          })}
        >
          Gestão Escolar · Seduc
        </Typography>
      </Box>
    </Box>
  );
}

interface Props {
  /** URL do índice para agentes de IA, montada a partir da requisição. */
  urlIndiceAgentes: string;
}

export default function TelaLogin({ urlIndiceAgentes }: Props) {
  const { prepararEntrada, autenticando } = useTransicaoDeEntrada();
  const formulario = useRef<HTMLFormElement>(null);
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [lembrar, setLembrar] = useState(true);
  const [erro, setErro] = useState("");
  const [erroVariante, setErroVariante] = useState<VarianteEstado | null>(null);
  const expirou = useAvisoDeExpiracao();
  const [avisoEntrada, setAvisoEntrada] = useState<VarianteEstado | null>(
    expirou ? "sessao_expirada" : null,
  );
  const [sobreAberto, setSobreAberto] = useState(false);

  // A leitura única após a hidratação evita divergência do servidor (ADR 047).
  useEffect(() => {
    try {
      const salvo = window.localStorage.getItem(CHAVE_EMAIL);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- leitura única do armazenamento local (ADR 047)
      if (salvo) setEmail(salvo);
    } catch {
      // Sem armazenamento local: segue sem lembrar.
    }
  }, []);

  useEffect(() => {
    try {
      if (window.sessionStorage.getItem(CHAVE_AVISO) === "sessao_expirada") {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- consumo único do armazenamento da sessão (ADR 047)
        setAvisoEntrada("sessao_expirada");
        window.sessionStorage.removeItem(CHAVE_AVISO);
      }
    } catch {
      // Sem armazenamento local: segue sem o aviso.
    }
  }, []);

  const { executando: enviando, executar: entrar } = useAcaoUnica(async () => {
    const finalizarEntrada = prepararEntrada?.();
    if (prepararEntrada && !finalizarEntrada) return;
    setErro("");
    setErroVariante(null);
    try {
      const { usuario } = await pedir<{ usuario?: { id?: unknown } }>(
        "/api/auth/entrar",
        corpoJson({ login: email, senha, lembrar }),
      );
      if (typeof usuario?.id !== "string" || !usuario.id)
        throw new Error("Identidade não confirmada.");
      try {
        if (lembrar) window.localStorage.setItem(CHAVE_EMAIL, email.trim().toLowerCase());
        else window.localStorage.removeItem(CHAVE_EMAIL);
      } catch {
        // Sem armazenamento local: o login continua.
      }
      finalizarEntrada?.(usuario.id);
    } catch (excecao) {
      finalizarEntrada?.();
      const mensagem =
        excecao instanceof ErroApi ? excecao.message : "Não foi possível entrar. Tente novamente.";
      setErro(mensagem);
      const status = excecao instanceof ErroApi ? excecao.status : 0;
      setErroVariante(status === 403 ? "conta_desativada" : status === 429 ? "limite" : null);
    }
  });

  useLayoutEffect(() => {
    if (!erro || enviando) return;
    const campo = formulario.current?.elements.namedItem("password");
    if (campo instanceof HTMLInputElement) campo.focus();
  }, [erro, enviando]);

  function submeter(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    void entrar();
  }

  if (autenticando) return null;

  return (
    <Box
      sx={{
        minHeight: "100dvh",
        display: { xs: "flex", lg: "grid" },
        flexDirection: "column",
        gridTemplateColumns: { lg: "1fr 1fr" },
        bgcolor: cor.fundoPagina,
        color: cor.naSuperficie,
      }}
    >
      <Box
        component="header"
        sx={(tema) => ({
          display: { xs: "block", lg: "none" },
          position: "relative",
          px: "24px",
          pt: "calc(28px + env(safe-area-inset-top, 0px))",
          pb: "32px",
          borderRadius: "0 0 24px 24px",
          bgcolor: cor.primariaContainer,
          color: "#FFFFFF",
          ...tema.applyStyles("dark", {
            bgcolor: cor.containerBaixo,
            color: cor.naSuperficie,
            borderBottom: `1px solid ${cor.contornoVariante}`,
          }),
        })}
      >
        <MarcaEntrada />
        <Typography component="h1" sx={{ ...tipo.destaqueMovel, mt: "16px", textWrap: "balance" }}>
          A frequência da escola em um só lugar.
        </Typography>
        <Typography
          sx={(tema) => ({
            ...tipo.corpoMedio,
            mt: "4px",
            color: "#D9F9E1",
            // No escuro, a coluna estreita da referência; o equilíbrio evita uma palavra
            // sozinha na segunda linha.
            textWrap: "balance",
            ...tema.applyStyles("dark", { color: cor.naSuperficieVariante, maxWidth: "250px" }),
          })}
        >
          Registro rápido em sala, mesmo sem internet.
        </Typography>
      </Box>

      <Box
        component="aside"
        sx={(tema) => ({
          display: { xs: "none", lg: "flex" },
          flexDirection: "column",
          minWidth: 0,
          p: "48px",
          bgcolor: cor.primariaContainer,
          color: "#FFFFFF",
          ...tema.applyStyles("dark", {
            bgcolor: cor.containerBaixo,
            color: cor.naSuperficie,
            borderRight: `1px solid ${cor.contornoVariante}`,
          }),
        })}
      >
        <Box
          sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 2 }}
        >
          <MarcaEntrada />
          <Box
            sx={(tema) => ({
              display: "flex",
              alignItems: "center",
              gap: "4px",
              px: "12px",
              py: "4px",
              borderRadius: raio.pilula,
              bgcolor: "rgba(255,255,255,0.15)",
              color: "#FFFFFF",
              ...tipo.rotuloPequeno,
              ...tema.applyStyles("dark", {
                bgcolor: cor.container,
                color: cor.naSuperficie,
                border: `1px solid ${cor.contornoVariante}`,
              }),
            })}
          >
            <Simbolo nome="offline_pin" tamanho={14} /> Rascunho local offline
          </Box>
        </Box>
        <Box sx={{ my: "auto", py: "32px", maxWidth: 512 }}>
          <Typography component="h1" sx={{ ...tipo.destaque, textWrap: "balance" }}>
            A frequência da escola em um só lugar.
          </Typography>
          <Typography
            sx={(tema) => ({
              ...tipo.corpoGrande,
              mt: "12px",
              color: "#D9F9E1",
              ...tema.applyStyles("dark", { color: cor.naSuperficieVariante }),
            })}
          >
            Chamada rápida em sala, controle de saídas e acompanhamento de pendências da Seduc para
            toda a equipe.
          </Typography>
          <Stack component="ul" spacing={1.5} sx={{ listStyle: "none", m: 0, mt: "24px", p: 0 }}>
            {DESTAQUES.map(({ icone, titulo, texto }) => (
              <Box
                component="li"
                key={titulo}
                sx={(tema) => ({
                  display: "flex",
                  alignItems: "flex-start",
                  gap: "16px",
                  p: "16px",
                  borderRadius: raio.lg,
                  bgcolor: "rgba(0,82,50,0.6)",
                  border: "1px solid rgba(138,215,169,0.25)",
                  ...tema.applyStyles("dark", {
                    bgcolor: cor.container,
                    borderColor: cor.contornoVariante,
                  }),
                })}
              >
                <Box
                  sx={(tema) => ({
                    display: "grid",
                    placeItems: "center",
                    width: 40,
                    height: 40,
                    flexShrink: 0,
                    borderRadius: raio.md,
                    bgcolor: "rgba(255,255,255,0.15)",
                    color: "#FFFFFF",
                    ...tema.applyStyles("dark", {
                      bgcolor: cor.secundariaContainer,
                      color: cor.naSecundariaContainer,
                    }),
                  })}
                >
                  <Simbolo nome={icone} tamanho={18} />
                </Box>
                <Box>
                  <Typography component="h2" sx={tipo.tituloMedio}>
                    {titulo}
                  </Typography>
                  <Typography
                    sx={(tema) => ({
                      ...tipo.corpoMedio,
                      mt: "4px",
                      color: "#D9F9E1",
                      ...tema.applyStyles("dark", { color: cor.naSuperficieVariante }),
                    })}
                  >
                    {texto}
                  </Typography>
                </Box>
              </Box>
            ))}
          </Stack>
        </Box>
        <Typography
          component="footer"
          sx={(tema) => ({
            ...tipo.corpoPequeno,
            color: "#D9F9E1",
            ...tema.applyStyles("dark", { color: cor.naSuperficieVariante }),
          })}
        >
          FrequenciApp · Rede Estadual
        </Typography>
      </Box>

      <Box
        sx={{
          position: "absolute",
          top: { xs: "calc(30px + env(safe-area-inset-top, 0px))", lg: "48px" },
          right: { xs: "24px", lg: "48px" },
          zIndex: 2,
        }}
      >
        <SeletorTema
          sx={(tema) => ({
            width: { xs: 36, lg: 40 },
            height: { xs: 36, lg: 40 },
            bgcolor: { xs: "#005232", lg: cor.fundoControle },
            color: { xs: "#FFFFFF", lg: cor.naSuperficie },
            border: "1px solid",
            borderColor: { xs: "transparent", lg: cor.contornoVariante },
            ...tema.applyStyles("dark", {
              bgcolor: cor.container,
              color: cor.naSuperficie,
              borderColor: cor.contornoVariante,
            }),
          })}
        />
      </Box>

      <Box
        component="main"
        sx={{
          position: "relative",
          display: "flex",
          flex: 1,
          flexDirection: "column",
          alignItems: "center",
          justifyContent: { lg: "center" },
          px: { xs: "16px", lg: "48px" },
          pb: { xs: "calc(24px + env(safe-area-inset-bottom, 0px))", lg: "48px" },
          pt: { lg: "48px" },
          mt: { xs: "-16px", lg: 0 },
        }}
      >
        <Paper
          component="section"
          aria-labelledby="titulo-entrada"
          variant="outlined"
          sx={{
            width: "100%",
            maxWidth: 448,
            p: { xs: "24px", lg: "32px" },
            borderRadius: raio.lg,
            bgcolor: cor.fundoCartao,
            borderColor: cor.contornoVariante,
            ...sombraSoNoClaro,
          }}
        >
          <Box sx={{ display: { xs: "none", lg: "block" }, mb: "24px" }}>
            <Typography id="titulo-entrada" component="h2" sx={tipo.mancheteGrande}>
              Acessar painel
            </Typography>
            <Typography sx={{ ...tipo.corpoMedio, mt: "4px", color: cor.naSuperficieVariante }}>
              Entre com e-mail institucional ou identificador da turma.
            </Typography>
          </Box>
          {avisoEntrada ? (
            <Box sx={{ mb: "16px" }}>
              <AlertaCompacto variante={avisoEntrada} tamanho="linha" />
            </Box>
          ) : null}
          <Box
            component="form"
            ref={formulario}
            onSubmit={submeter}
            sx={{
              display: "flex",
              flexDirection: "column",
              gap: "16px",
              "& .MuiFormControl-root > .MuiStack-root": { mb: "4px" },
              "& .MuiFormLabel-root": { ...tipo.rotuloMedio, color: cor.naSuperficie },
              "& .MuiOutlinedInput-root": { minHeight: 46, bgcolor: cor.fundoCampo },
              "& .MuiOutlinedInput-input": { ...tipo.corpoMedio, py: "13px", px: "12px" },
            }}
          >
            <Campo id="email" rotulo="E-mail ou identificador">
              <CampoTexto
                id="email"
                valor={email}
                onValor={(valor) => {
                  setEmail(valor);
                  if (erro) setErro("");
                }}
                name="email"
                autoComplete="username"
                required
                placeholder="ana@escola.br ou 3a-maria"
                erro={erro || undefined}
              />
            </Campo>
            <Campo id="senha" rotulo="Senha">
              <CampoSenha
                id="senha"
                valor={senha}
                onValor={(valor) => {
                  setSenha(valor);
                  if (erro) setErro("");
                }}
                name="password"
                autoComplete="current-password"
                required
                placeholder="Sua senha de acesso"
                erro={erro || undefined}
              />
            </Campo>
            <FormControlLabel
              control={
                <Checkbox
                  name="lembrar"
                  checked={lembrar}
                  onChange={(evento) => setLembrar(evento.target.checked)}
                  icon={<Simbolo nome="radio_button_unchecked" tamanho={18} />}
                  checkedIcon={<Simbolo nome="check_circle" tamanho={18} preenchido />}
                  sx={{ p: 0, mr: "8px" }}
                />
              }
              label="Manter conectado neste dispositivo"
              sx={{
                minHeight: { xs: 44, lg: 24 },
                mx: 0,
                my: { xs: "-8px", lg: 0 },
                "& .MuiFormControlLabel-label": tipo.corpoMedio,
                "&:has(:focus-visible)": { outline: `2px solid ${cor.primaria}`, outlineOffset: 2 },
              }}
            />
            {erro ? (
              erroVariante ? (
                <AlertaCompacto variante={erroVariante} descricao={erro} tamanho="linha" />
              ) : (
                <Alerta id="erro-entrada" severity="error" role="alert">
                  {erro}
                </Alerta>
              )
            ) : null}
            <Botao
              type="submit"
              variante="principal"
              tamanho="grande"
              carregando={enviando}
              larguraTotal
              sx={{ minHeight: { xs: 44, lg: 42 }, height: { xs: 44, lg: 42 } }}
            >
              Entrar no sistema <Simbolo nome="arrow_forward" tamanho={18} />
            </Botao>
          </Box>
          <Box
            component="nav"
            aria-label="Projeto e ferramentas"
            sx={{
              display: { xs: "none", lg: "flex" },
              flexWrap: "wrap",
              justifyContent: "center",
              // Uma linha só, como na referência: cinco atalhos com 16 px entre eles.
              columnGap: "16px",
              mt: "24px",
              pt: "8px",
              borderTop: `1px solid ${cor.contornoVariante}`,
            }}
          >
            <Link href="/bi" target="_blank" rel="noopener noreferrer" sx={LINK_DISCRETO}>
              FrequenciBI
            </Link>
            <Link
              href="https://github.com/eemtijca/frequenciapp"
              target="_blank"
              rel="noopener noreferrer"
              sx={LINK_DISCRETO}
            >
              GitHub
            </Link>
            <Link href="/api/docs" target="_blank" rel="noopener noreferrer" sx={LINK_DISCRETO}>
              API
            </Link>
            <Link
              component="button"
              type="button"
              onClick={() => setSobreAberto(true)}
              sx={LINK_DISCRETO}
            >
              Sobre
            </Link>
            <Link href={ROTA_PRIVACIDADE} aria-label="Política de privacidade" sx={LINK_DISCRETO}>
              Privacidade
            </Link>
          </Box>
          <Link href={urlIndiceAgentes} hidden aria-hidden="true" tabIndex={-1}>
            llms.txt
          </Link>
          <DialogoSobre aberto={sobreAberto} onAbrir={setSobreAberto} />
        </Paper>
        <Paper
          variant="outlined"
          sx={{
            display: { xs: "flex", lg: "none" },
            width: "100%",
            maxWidth: 448,
            p: "16px",
            mt: "16px",
            gap: "12px",
            alignItems: "center",
            borderRadius: raio.lg,
            bgcolor: cor.containerBaixo,
            borderColor: cor.contornoVariante,
          }}
        >
          <Simbolo nome="offline_pin" tamanho={22} sx={{ color: cor.primaria, flexShrink: 0 }} />
          <Box>
            <Typography sx={tipo.tituloMedio}>Rascunho local offline</Typography>
            <Typography sx={{ ...tipo.corpoPequeno, color: cor.naSuperficieVariante }}>
              {TEXTO_RASCUNHO_LOCAL}
            </Typography>
          </Box>
        </Paper>
        <Box
          component="nav"
          aria-label="Projeto e ferramentas"
          sx={{
            display: { xs: "flex", lg: "none" },
            width: "100%",
            maxWidth: 448,
            justifyContent: "center",
            flexWrap: "wrap",
            columnGap: "12px",
            mt: "8px",
          }}
        >
          <Link href="/bi" target="_blank" rel="noopener noreferrer" sx={LINK_DISCRETO}>
            FrequenciBI
          </Link>
          <Link href="/api/docs" target="_blank" rel="noopener noreferrer" sx={LINK_DISCRETO}>
            API
          </Link>
          <Link
            component="button"
            type="button"
            onClick={() => setSobreAberto(true)}
            sx={LINK_DISCRETO}
          >
            Sobre
          </Link>
          <Link href={ROTA_PRIVACIDADE} aria-label="Política de privacidade" sx={LINK_DISCRETO}>
            Privacidade
          </Link>
        </Box>
      </Box>
    </Box>
  );
}
