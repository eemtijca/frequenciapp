"use client";

import { useId } from "react";
import Box from "@mui/material/Box";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { Botao } from "@/components/ui/mui/botao";
import { Campo } from "@/components/ui/mui/campo";
import { CampoSenha } from "@/components/ui/mui/campo-senha";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { AlertaCompacto } from "@/components/ui/mui/tela-estado";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { PAPEIS_CLARO, verde } from "@/theme/paleta";
import { familia, raio } from "@/theme/sistema";

interface Props {
  chave: string;
  onChave: (valor: string) => void;
  persistirDados: boolean;
  onPersistirDados: (valor: boolean) => void;
  prontoLocal: boolean;
  entrando: boolean;
  erro: string;
  onEntrar: () => void;
}

// Ilustração da área de análises. Não representa dados da escola nem aparece no leitor de tela.
function IlustracaoAnalises() {
  return (
    <Box
      aria-hidden="true"
      sx={{
        display: { xs: "none", md: "block" },
        width: "100%",
        maxWidth: 380,
        mx: "auto",
        color: "inherit",
        "& svg": { width: "100%", height: "auto", display: "block" },
      }}
    >
      <svg viewBox="0 0 360 164" focusable="false">
        <path d="M13 22H347M13 58H347M13 94H347M13 130H347" stroke="currentColor" opacity=".24" />
        <g fill="currentColor" opacity=".24">
          <rect x="28" y="108" width="34" height="34" rx="5" />
          <rect x="82" y="88" width="34" height="54" rx="5" />
          <rect x="136" y="98" width="34" height="44" rx="5" />
          <rect x="190" y="65" width="34" height="77" rx="5" />
          <rect x="244" y="49" width="34" height="93" rx="5" />
          <rect x="298" y="32" width="34" height="110" rx="5" />
        </g>
        <path
          d="M45 91L99 64L153 78L207 48L261 57L315 21"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinejoin="round"
        />
        <g fill="currentColor">
          <circle cx="45" cy="91" r="4" />
          <circle cx="99" cy="64" r="4" />
          <circle cx="153" cy="78" r="4" />
          <circle cx="207" cy="48" r="4" />
          <circle cx="261" cy="57" r="4" />
          <circle cx="315" cy="21" r="6" />
        </g>
        <circle cx="315" cy="21" r="12" fill="none" stroke="currentColor" opacity=".6" />
      </svg>
    </Box>
  );
}

export function EntradaBi({
  chave,
  onChave,
  persistirDados,
  onPersistirDados,
  prontoLocal,
  entrando,
  erro,
  onEntrar,
}: Props) {
  const titulo = useId();
  const tituloForm = useId();
  const orientacaoOffline = useId();
  return (
    <Paper
      component="section"
      aria-labelledby={titulo}
      variant="outlined"
      sx={{
        width: "100%",
        maxWidth: 1000,
        alignSelf: "center",
        display: "grid",
        gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "minmax(0, 1fr) minmax(0, 1fr)" },
        borderRadius: raio.xl,
      }}
    >
      <Stack
        spacing={{ xs: 1.5, md: 4 }}
        useFlexGap
        sx={(tema) => ({
          minWidth: 0,
          justifyContent: "space-between",
          p: { xs: 2, sm: 4, lg: 5 },
          borderStartStartRadius: raio.xl,
          borderStartEndRadius: { xs: raio.xl, md: 0 },
          borderEndStartRadius: { xs: 0, md: raio.xl },
          bgcolor: PAPEIS_CLARO.primaria,
          color: verde[50],
          ...tema.applyStyles("dark", { bgcolor: verde[900], color: verde[100] }),
          "@media (forced-colors: active)": {
            bgcolor: "Canvas",
            color: "CanvasText",
            borderInlineEnd: { md: "1px solid CanvasText" },
            borderBlockEnd: { xs: "1px solid CanvasText", md: 0 },
          },
        })}
      >
        <Stack spacing={{ xs: 1, md: 2 }} useFlexGap>
          <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: "center" }}>
            <Box
              sx={{
                width: { xs: 30, md: 40 },
                height: { xs: 30, md: 40 },
                display: "grid",
                placeItems: "center",
                border: "1px solid currentColor",
                borderRadius: raio.padrao,
              }}
            >
              <Simbolo nome="query_stats" tamanho={21} />
            </Box>
            <Typography variant="overline" sx={{ color: "inherit", fontWeight: 700 }}>
              Painéis e relatórios
            </Typography>
          </Stack>
          <Typography
            id={titulo}
            component="h2"
            sx={{
              color: "inherit",
              fontFamily: familia.display,
              fontSize: { xs: "1.5rem", md: "2.375rem", lg: "2.75rem" },
              fontWeight: 700,
              lineHeight: 1.08,
              letterSpacing: "-0.025em",
              maxWidth: "13ch",
            }}
          >
            Abrir análises da escola
          </Typography>
          <Typography variant="body2" sx={{ color: "inherit", maxWidth: "42ch" }}>
            Consulte frequência e movimentações conforme as permissões da sua chave, sem entrar na
            conta do FrequenciApp.
          </Typography>
        </Stack>
        <IlustracaoAnalises />
      </Stack>
      <Stack
        component="form"
        aria-labelledby={tituloForm}
        onSubmit={(evento) => {
          evento.preventDefault();
          onEntrar();
        }}
        spacing={{ xs: 1.5, sm: 2 }}
        useFlexGap
        sx={{ minWidth: 0, p: { xs: 2, sm: 4, lg: 5 } }}
      >
        <Typography
          id={tituloForm}
          component="h3"
          sx={{ fontFamily: familia.display, fontWeight: 700, fontSize: "1.25rem" }}
        >
          Acesso com chave
        </Typography>
        <Campo
          id="chave-bi"
          rotulo="Chave de acesso"
          descricao="Use a chave criada em Gestão › Configurações › Acesso e avisos › FrequenciBI."
        >
          <CampoSenha
            disabled={!prontoLocal}
            valor={chave}
            onValor={onChave}
            rotulosVisibilidade={{
              mostrar: "Mostrar chave de acesso",
              ocultar: "Ocultar chave de acesso",
            }}
            autoComplete="off"
            placeholder="Cole a chave recebida"
            required
          />
        </Campo>
        {erro && <AlertaCompacto variante="dados_invalidos" descricao={erro} tamanho="linha" />}
        <Box sx={{ border: 1, borderColor: "divider", borderRadius: raio.padrao, p: 1.25 }}>
          <FormControlLabel
            control={
              <Checkbox
                checked={persistirDados}
                onChange={(evento) => onPersistirDados(evento.target.checked)}
                slotProps={{ input: { "aria-describedby": orientacaoOffline } }}
              />
            }
            label="Guardar chave e consultas para uso offline neste dispositivo"
            sx={{ alignItems: "center", minHeight: 48, m: 0 }}
          />
          <Stack id={orientacaoOffline} spacing={0.75} useFlexGap sx={{ px: 0.75, pb: 0.5 }}>
            <Typography variant="body2" color="text.secondary">
              Ao marcar, a chave e os dados pessoais ficam neste navegador por até sete dias,
              inclusive offline.
            </Typography>
            <Typography variant="body2" sx={{ fontWeight: 650 }}>
              Em dispositivo compartilhado, deixe desmarcado.
            </Typography>
          </Stack>
        </Box>
        <Botao
          type="submit"
          variante="principal"
          larguraTotal
          iconeFim={<Simbolo nome="arrow_forward" tamanho={18} />}
          sx={{ minHeight: TOKENS_LAYOUT.alvoToque }}
          disabled={entrando || !chave.trim()}
          carregando={entrando}
        >
          Testar e entrar
        </Botao>
        <Typography variant="caption" color="text.secondary">
          Sem marcar, a consulta fica só nesta aba e some ao recarregar. Sair do FrequenciApp remove
          a chave e as consultas guardadas, salvo se o navegador impedir a remoção.
        </Typography>
      </Stack>
    </Paper>
  );
}
