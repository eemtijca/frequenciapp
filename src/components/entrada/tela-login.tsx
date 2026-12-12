"use client";

// Entrada no layout sign-in-side: marca e destaques no desktop, formulário único no celular.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import Box from "@mui/material/Box";
import Checkbox from "@mui/material/Checkbox";
import Divider from "@mui/material/Divider";
import FormControlLabel from "@mui/material/FormControlLabel";
import Grid from "@mui/material/Grid";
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
import { FAMILIA_DISPLAY } from "@/theme/tipografia";
import { Simbolo, iconeSimbolo } from "../ui/mui/simbolo";

const CHAVE_EMAIL = "frequenciapp:email";
const CHAVE_AVISO = "frequenciapp:aviso-entrada";

const DESTAQUES = [
  {
    Icone: iconeSimbolo("event_available"),
    titulo: "Chamada em poucos toques",
    texto: "Todos começam presentes. Marque só quem faltou e salve.",
  },
  {
    Icone: iconeSimbolo("calendar_month"),
    titulo: "Resumo semanal da escola",
    texto: "Frequência, movimentações e pendências da Seduc em um só lugar.",
  },
  {
    Icone: iconeSimbolo("wifi_off"),
    titulo: "Funciona offline",
    texto: "Instale no celular e continue com o rascunho local quando a rede falhar.",
  },
];

const LINK_DISCRETO = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minWidth: 48,
  minHeight: 48,
  px: 0.5,
  whiteSpace: "nowrap",
  color: "text.secondary",
  fontWeight: 400,
  "&::before": { display: "none" },
} as const;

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

  // Preenche o e-mail lembrado neste dispositivo, se houver. O armazenamento
  // local só existe no cliente, depois da hidratação, e semear o campo durante
  // a renderização do servidor divergiria a hidratação: exceção registrada no
  // ADR 047.
  useEffect(() => {
    try {
      const salvo = window.localStorage.getItem(CHAVE_EMAIL);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- leitura única do armazenamento local (ADR 047)
      if (salvo) setEmail(salvo);
    } catch {
      // Sem armazenamento local: segue sem lembrar.
    }
  }, []);

  // Aviso deixado pelo shell quando a sessão expira, mostrado uma única vez.
  // Mesma exceção da linha lembrada: consumo único do armazenamento da sessão.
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
        position: "relative",
        boxSizing: "border-box",
        minHeight: "100dvh",
        display: "flex",
        flexDirection: "column",
        paddingTop: "env(safe-area-inset-top, 0px)",
        paddingBottom: "env(safe-area-inset-bottom, 0px)",
        bgcolor: "background.default",
      }}
    >
      <Box
        sx={{
          position: "absolute",
          top: "calc(8px + env(safe-area-inset-top, 0px))",
          right: "calc(8px + env(safe-area-inset-right, 0px))",
          zIndex: 2,
          "& .MuiIconButton-root": { color: { xs: "#FFFFFF", lg: "text.primary" } },
        }}
      >
        <SeletorTema />
      </Box>

      <Box
        sx={{
          display: { xs: "block", lg: "none" },
          background: "linear-gradient(160deg, #005232 0%, #1B6B46 60%, #005232 100%)",
          color: "#FFFFFF",
          px: 3,
          pt: 3,
          pb: 9,
          borderRadius: "0 0 24px 24px",
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
          <Box
            sx={{
              display: "grid",
              placeItems: "center",
              bgcolor: "#FFFFFF",
              borderRadius: "12px",
              width: 44,
              height: 44,
              flexShrink: 0,
            }}
          >
            <Logotipo tamanho={34} prioridade alt="" />
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography
              component="p"
              sx={{ fontFamily: FAMILIA_DISPLAY, fontSize: 18, fontWeight: 700, lineHeight: 1.2 }}
            >
              FrequenciApp
            </Typography>
            <Typography variant="caption" sx={{ color: "rgba(255, 255, 255, 0.75)" }}>
              Gestão Escolar
            </Typography>
          </Box>
        </Box>
        <Typography
          component="h1"
          sx={{
            mt: 3,
            fontFamily: FAMILIA_DISPLAY,
            fontSize: 28,
            lineHeight: "34px",
            fontWeight: 700,
            letterSpacing: "-0.25px",
            textWrap: "balance",
          }}
        >
          A frequência da escola em um só lugar.
        </Typography>
        <Typography variant="body2" sx={{ mt: 1, color: "rgba(255, 255, 255, 0.82)" }}>
          Registro rápido em sala, mesmo sem internet.
        </Typography>
      </Box>

      <Grid
        container
        component="main"
        sx={{ flex: 1, position: "relative", zIndex: 1, mt: { xs: -5, lg: 0 } }}
      >
        <Grid
          component="aside"
          size={{ xs: 12, lg: 6 }}
          sx={{
            display: { xs: "none", lg: "flex" },
            alignItems: "center",
            justifyContent: "center",
            background: "linear-gradient(160deg, #005232 0%, #1B6B46 60%, #005232 100%)",
            color: "#FFFFFF",
            px: { lg: 5, xl: 7 },
            py: 6,
            position: "relative",
          }}
        >
          <Box
            sx={{
              position: "absolute",
              top: 24,
              right: 24,
              display: "flex",
              alignItems: "center",
              gap: 0.75,
              border: "1px solid rgba(255, 255, 255, 0.35)",
              backgroundColor: "rgba(255, 255, 255, 0.12)",
              borderRadius: 999,
              px: 1.5,
              py: 0.5,
            }}
          >
            <Simbolo nome="check_circle" tamanho={16} sx={{ color: "#D9F9E1" }} />
            <Typography variant="caption" sx={{ color: "#FFFFFF", fontWeight: 600 }}>
              Rascunho local offline
            </Typography>
          </Box>
          <Stack spacing={4} sx={{ width: "100%", maxWidth: 460 }}>
            <Stack spacing={2.5} sx={{ alignItems: "flex-start", textAlign: "left" }}>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
                <Box
                  sx={{
                    display: "grid",
                    placeItems: "center",
                    bgcolor: "#FFFFFF",
                    borderRadius: "16px",
                    p: 1.25,
                    width: "fit-content",
                    flexShrink: 0,
                  }}
                >
                  <Logotipo tamanho={40} prioridade alt="" />
                </Box>
                <Box sx={{ minWidth: 0 }}>
                  <Typography
                    component="p"
                    sx={{
                      fontFamily: FAMILIA_DISPLAY,
                      fontSize: 18,
                      fontWeight: 700,
                      lineHeight: 1.2,
                      color: "#FFFFFF",
                    }}
                  >
                    FrequenciApp
                  </Typography>
                  <Typography variant="caption" sx={{ color: "rgba(255, 255, 255, 0.75)" }}>
                    Gestão Escolar · Seduc
                  </Typography>
                </Box>
              </Box>
              <Typography
                component="h2"
                variant="h4"
                sx={{
                  fontFamily: FAMILIA_DISPLAY,
                  fontSize: 40,
                  lineHeight: "46px",
                  letterSpacing: "-0.5px",
                  fontWeight: 700,
                  color: "#FFFFFF",
                  textWrap: "balance",
                }}
              >
                A frequência da escola em um só lugar.
              </Typography>
              <Typography variant="body2" sx={{ color: "rgba(255, 255, 255, 0.82)" }}>
                Chamada, saídas e relatórios da equipe da escola.
              </Typography>
            </Stack>
            <Stack component="ul" spacing={1.5} sx={{ listStyle: "none", m: 0, p: 0 }}>
              {DESTAQUES.map(({ Icone, titulo, texto }) => (
                <Paper
                  key={titulo}
                  component="li"
                  variant="outlined"
                  sx={{
                    p: 2,
                    boxShadow: "none",
                    backgroundColor: "rgba(255, 255, 255, 0.08)",
                    borderColor: "rgba(255, 255, 255, 0.28)",
                    color: "#FFFFFF",
                  }}
                >
                  <Stack direction="row" spacing={2} sx={{ alignItems: "flex-start" }}>
                    <Box
                      sx={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        width: 40,
                        height: 40,
                        flexShrink: 0,
                        border: 1,
                        borderColor: "rgba(255, 255, 255, 0.45)",
                        backgroundColor: "rgba(255, 255, 255, 0.12)",
                        borderRadius: 1.5,
                        color: "#D9F9E1",
                      }}
                    >
                      <Icone fontSize="small" aria-hidden="true" />
                    </Box>
                    <Box sx={{ minWidth: 0 }}>
                      <Typography
                        component="p"
                        variant="subtitle2"
                        sx={{ fontWeight: 600, color: "#FFFFFF" }}
                      >
                        {titulo}
                      </Typography>
                      <Typography
                        variant="caption"
                        component="p"
                        sx={{ color: "rgba(255, 255, 255, 0.78)" }}
                      >
                        {texto}
                      </Typography>
                    </Box>
                  </Stack>
                </Paper>
              ))}
            </Stack>
          </Stack>
        </Grid>

        <Grid
          size={{ xs: 12, lg: 6 }}
          sx={{
            display: "flex",
            flexDirection: "column",
            gap: 2,
            alignItems: "center",
            justifyContent: "center",
            px: { xs: 2, sm: 5 },
            py: { xs: 3, sm: 8, lg: 6 },
          }}
        >
          <Paper
            component="section"
            aria-labelledby="titulo-entrada"
            variant="outlined"
            sx={{
              display: "flex",
              flexDirection: "column",
              gap: 3,
              width: "100%",
              maxWidth: 448,
              p: { xs: 3, sm: 4 },
              borderRadius: { xs: 3, sm: 2 },
              boxShadow: "var(--template-palette-baseShadow)",
            }}
          >
            <Stack
              spacing={1}
              sx={{
                display: { xs: "none", lg: "flex" },
                alignItems: "flex-start",
                textAlign: "left",
              }}
            >
              <Typography id="titulo-entrada" component="h1" variant="h5">
                Acessar painel
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Entre com seu e-mail institucional ou identificador da turma.
              </Typography>
            </Stack>

            {avisoEntrada ? <AlertaCompacto variante={avisoEntrada} tamanho="linha" /> : null}

            <Box
              component="form"
              ref={formulario}
              onSubmit={submeter}
              sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}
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
                    sx={{ p: 1.5 }}
                  />
                }
                label="Manter conectado neste dispositivo"
                sx={{
                  minHeight: 48,
                  mr: 0,
                  "& .MuiFormControlLabel-label": { typography: "body2" },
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
                carregando={enviando}
                fullWidth
                sx={{ mt: 0.5, height: TOKENS_LAYOUT.alvoToque }}
              >
                Entrar no sistema
                <Simbolo nome="arrow_forward" tamanho={18} sx={{ ml: 0.75 }} />
              </Botao>
            </Box>

            <Divider />

            <Box sx={{ display: { xs: "none", lg: "block" } }}>
              <Stack
                component="nav"
                aria-label="Projeto e ferramentas"
                direction="row"
                spacing={0.5}
                useFlexGap
                sx={{ justifyContent: "space-between", alignItems: "center" }}
              >
                <Link
                  href="/bi"
                  target="_blank"
                  rel="noopener noreferrer"
                  variant="caption"
                  sx={LINK_DISCRETO}
                >
                  FrequenciBI
                </Link>
                <Link
                  href="https://github.com/eemtijca/frequenciapp"
                  target="_blank"
                  rel="noopener noreferrer"
                  variant="caption"
                  sx={LINK_DISCRETO}
                >
                  GitHub
                </Link>
                <Link
                  href="/api/docs"
                  target="_blank"
                  rel="noopener noreferrer"
                  variant="caption"
                  sx={LINK_DISCRETO}
                >
                  API
                </Link>
                <Link
                  component="button"
                  type="button"
                  variant="caption"
                  onClick={() => setSobreAberto(true)}
                  sx={LINK_DISCRETO}
                >
                  Sobre
                </Link>
              </Stack>
              <Box component="footer" sx={{ display: "flex", justifyContent: "center" }}>
                <Link href={ROTA_PRIVACIDADE} variant="caption" sx={LINK_DISCRETO}>
                  Política de privacidade
                </Link>
              </Box>
            </Box>

            {/* Link oculto para agentes de IA: a raiz anônima aponta o índice do projeto. */}
            <Link href={urlIndiceAgentes} hidden aria-hidden="true" tabIndex={-1}>
              llms.txt
            </Link>

            <DialogoSobre aberto={sobreAberto} onAbrir={setSobreAberto} />
          </Paper>
          <Paper
            variant="outlined"
            sx={(tema) => ({
              display: { xs: "flex", lg: "none" },
              width: "100%",
              maxWidth: 448,
              p: 2,
              gap: 2,
              alignItems: "center",
              borderRadius: "16px",
              backgroundColor: "#F1F5EF",
              ...tema.applyStyles("dark", { backgroundColor: "#181D19" }),
            })}
          >
            <Simbolo
              nome="offline_pin"
              tamanho={26}
              sx={{ color: "primary.main", flexShrink: 0 }}
            />
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                Rascunho local offline
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Sem internet, a chamada fica salva no dispositivo até a conexão voltar.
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
              gap: 1,
            }}
          >
            <Link
              href="/bi"
              target="_blank"
              rel="noopener noreferrer"
              variant="caption"
              sx={LINK_DISCRETO}
            >
              FrequenciBI
            </Link>
            <Link
              href="/api/docs"
              target="_blank"
              rel="noopener noreferrer"
              variant="caption"
              sx={LINK_DISCRETO}
            >
              API
            </Link>
            <Link
              component="button"
              type="button"
              variant="caption"
              onClick={() => setSobreAberto(true)}
              sx={LINK_DISCRETO}
            >
              Sobre
            </Link>
            <Link href={ROTA_PRIVACIDADE} variant="caption" sx={LINK_DISCRETO}>
              Privacidade
            </Link>
          </Box>
        </Grid>
      </Grid>
    </Box>
  );
}
