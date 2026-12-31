"use client";

// Conexão OAuth e seleção explícita da planilha pelo Google Picker.
import { useEffect, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Link from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { corpoJson, ErroApi, pedir } from "@/lib/api-cliente";
import { useAvisosDaSessao } from "@/lib/avisos";
import { Acordeao } from "@/components/ui/mui/acordeao";
import { ESTILO_ALVO_TOQUE } from "@/components/ui/mui/alvo-toque";
import { Botao } from "@/components/ui/mui/botao";
import { Simbolo } from "../../ui/mui/simbolo";
import { escolherPlanilhaGoogle } from "@/lib/seletor-google";

export function SeletorPlanilhaGoogle({
  finalidade = "FREQUENCIA",
  conectado,
  planilha,
  formularioHorariosVinculado = false,
  mes,
  onAtualizar,
}: {
  finalidade?: "FREQUENCIA" | "SAIDAS" | "PARCIAL";
  conectado: boolean;
  planilha: { id: string; nome: string | null } | null;
  formularioHorariosVinculado?: boolean;
  mes?: string;
  onAtualizar: () => Promise<void> | void;
}) {
  const { avisarErro, avisarInfo, avisarSucesso } = useAvisosDaSessao();
  const [ocupado, setOcupado] = useState(false);
  const emAndamento = useRef(false);

  useEffect(() => {
    const url = new URL(window.location.href);
    const estado = url.searchParams.get("google");
    if (!estado) return;
    const finalidadeDoRetorno = url.searchParams.get("googleFinalidade");
    if (finalidadeDoRetorno && finalidadeDoRetorno !== finalidade) return;
    url.searchParams.delete("google");
    url.searchParams.delete("googleFinalidade");
    window.history.replaceState(null, "", url);
    if (estado === "conectado") avisarSucesso("Conta Google conectada. Escolha a planilha.");
    else if (estado === "reconectado") avisarSucesso("Conta Google reconectada.");
    else if (estado === "erro_reconexao")
      avisarErro(new Error("Não foi possível reconectar."), {
        contexto: "Não foi possível reconectar.",
        descricao: "Confira a conta e o acesso aos arquivos vinculados.",
      });
    else if (estado === "cancelado") avisarInfo("Conexão Google cancelada.");
    else if (estado === "sessao")
      avisarErro(new Error("Sessão expirada."), {
        contexto: "Entre novamente para conectar a conta Google.",
      });
    else
      avisarErro(new Error("Falha na conexão Google."), {
        contexto: "Não foi possível conectar a conta Google.",
      });
  }, [avisarErro, avisarInfo, avisarSucesso, finalidade]);

  async function conectar(reconectar = false) {
    if (emAndamento.current) return;
    emAndamento.current = true;
    setOcupado(true);
    try {
      const dados = await pedir<{ url: string }>(
        "/api/planilha/google/iniciar",
        corpoJson({ finalidade, reconectar, ...(reconectar && mes ? { mes } : {}) }),
      );
      window.location.assign(dados.url);
    } catch (erro) {
      avisarErro(erro, {
        contexto: erro instanceof ErroApi ? erro.message : "Não foi possível conectar ao Google.",
      });
      setOcupado(false);
      emAndamento.current = false;
    }
  }

  async function escolher() {
    if (emAndamento.current) return;
    emAndamento.current = true;
    setOcupado(true);
    try {
      const arquivo = await escolherPlanilhaGoogle(finalidade);
      if (!arquivo) return;
      await pedir("/api/planilha/google/selecionar", corpoJson({ id: arquivo.id, finalidade }));
      avisarSucesso("Planilha escolhida. Confira a estrutura antes de enviar.");
      await onAtualizar();
    } catch (erro) {
      avisarErro(erro, {
        contexto:
          erro instanceof ErroApi ? erro.message : "Não foi possível selecionar a planilha.",
      });
    } finally {
      setOcupado(false);
      emAndamento.current = false;
    }
  }

  return (
    <Box
      sx={(tema) => ({
        display: "flex",
        flexDirection: "column",
        gap: 2,
        padding: 2,
        border: `1px solid ${tema.vars.palette.divider}`,
        borderRadius: 2,
        minWidth: 0,
      })}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: "center", minWidth: 0 }}>
        <Simbolo nome="grid_view" sx={{ color: "primary.main" }} />
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>
            {planilha ? (planilha.nome ?? "Planilha selecionada") : "Nenhuma planilha escolhida"}
          </Typography>
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            {conectado ? "Conta Google conectada" : "Conecte a conta Google da escola."}
          </Typography>
        </Box>
        {planilha ? (
          <Link
            href={`https://docs.google.com/spreadsheets/d/${encodeURIComponent(planilha.id)}/edit`}
            target="_blank"
            rel="noopener noreferrer"
            underline="hover"
            aria-label="Abrir planilha no Google"
            sx={{
              display: "inline-flex",
              alignItems: "center",
              gap: 0.5,
              flexShrink: 0,
              ...ESTILO_ALVO_TOQUE,
            }}
          >
            <Simbolo nome="open_in_new" tamanho={18} />
            Abrir
          </Link>
        ) : null}
      </Stack>
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
        {conectado ? (
          <Botao
            type="button"
            variante="contorno"
            onClick={() => void escolher()}
            disabled={ocupado}
            carregando={ocupado}
            icone={<Simbolo nome="folder_open" />}
          >
            Escolher planilha
          </Botao>
        ) : (
          <Botao
            type="button"
            variante="contorno"
            onClick={() => void conectar()}
            disabled={ocupado}
            carregando={ocupado}
            icone={<Simbolo nome="link" />}
          >
            Conectar conta Google
          </Botao>
        )}
        {conectado && (planilha || formularioHorariosVinculado) ? (
          <Botao
            type="button"
            variante="contorno"
            onClick={() => void conectar(true)}
            disabled={ocupado}
            icone={<Simbolo nome="refresh" />}
          >
            Reconectar conta Google
          </Botao>
        ) : null}
      </Stack>
      <Acordeao
        titulo="Conta e acesso"
        nivelTitulo="h4"
        resumo={
          <Typography component="span" variant="body2" sx={{ color: "text.secondary" }}>
            O acesso é limitado aos arquivos escolhidos.
          </Typography>
        }
      >
        <Stack spacing={1}>
          <Typography variant="body2" sx={{ color: "text.secondary" }}>
            O acesso é limitado aos arquivos escolhidos.
          </Typography>
          {conectado ? (
            <Botao
              type="button"
              variante="contorno"
              onClick={() => void conectar()}
              disabled={ocupado}
              icone={<Simbolo nome="account_circle" />}
              sx={{ alignSelf: "flex-start" }}
            >
              Trocar conta Google
            </Botao>
          ) : null}
        </Stack>
      </Acordeao>
    </Box>
  );
}
