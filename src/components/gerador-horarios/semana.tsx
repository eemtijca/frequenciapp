"use client";

// Dias letivos e faixas de aula. Os intervalos entre tempos ficam livres na grade.
import { Fragment, useState } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { Botao, BotaoIcone } from "@/components/ui/mui/botao";
import { Alerta } from "@/components/ui/mui/alerta";
import { Campo } from "@/components/ui/mui/campo";
import { Dialogo } from "@/components/ui/mui/dialogo";
import { SeletorHorario } from "@/components/ui/mui/seletor-horario";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { DIAS_DA_SEMANA } from "@/domain/horarios-semanais";
import { proximoId } from "@/domain/gerador-horarios/edicao";
import {
  MAX_TEMPOS,
  planoInicial,
  temposEmOrdem,
  type TempoDeAula,
} from "@/domain/gerador-horarios/plano";
import { AcaoEtapa, AcoesEdicao, TituloEtapa, type EditorPlano } from "./elementos";

const manha = planoInicial().tempos;
const tarde = [
  { id: 6, inicio: "13:00", fim: "13:50" },
  { id: 7, inicio: "13:50", fim: "14:40" },
  { id: 8, inicio: "14:55", fim: "15:45" },
  { id: 9, inicio: "15:45", fim: "16:35" },
];

const modelos = [
  { nome: "Manhã", tempos: manha },
  { nome: "Tarde", tempos: tarde },
  { nome: "Integral", tempos: [...manha, ...tarde] },
];

function sugerirNovoTempo(tempos: TempoDeAula[]): TempoDeAula {
  const fimAnterior = tempos.at(-1)?.fim ?? "07:20";
  const inicio =
    fimAnterior === "11:50" ? "13:00" : fimAnterior === "14:40" ? "14:55" : fimAnterior;
  const minutos = Math.min(1439, Number(inicio.slice(0, 2)) * 60 + Number(inicio.slice(3)) + 50);
  const fim = `${String(Math.floor(minutos / 60)).padStart(2, "0")}:${String(minutos % 60).padStart(2, "0")}`;
  return { id: proximoId(tempos), inicio, fim };
}

export function Semana({
  plano,
  onAjustar,
  onContinuar,
}: EditorPlano & { onContinuar: () => void }) {
  const tempos = temposEmOrdem(plano.tempos);
  const [edicao, setEdicao] = useState<TempoDeAula | null>(null);
  const [erro, setErro] = useState("");
  const novo = !tempos.some((t) => t.id === edicao?.id);
  function editar(tempo: TempoDeAula) {
    setErro("");
    setEdicao(tempo);
  }
  function aplicar() {
    if (!edicao) return;
    const novos = novo ? [...tempos, edicao] : tempos.map((t) => (t.id === edicao.id ? edicao : t));
    const problema = onAjustar({ tempos: novos });
    if (problema) setErro(problema);
    else setEdicao(null);
  }
  return (
    <Stack sx={{ gap: 2.5 }}>
      <TituloEtapa
        titulo="Semana letiva"
        descricao="Defina os dias e os horários comuns às turmas. As pausas entre aulas são reservadas para intervalos."
      />
      <Stack sx={{ gap: 1 }}>
        <Typography variant="subtitle2" component="h3">
          Dias de aula
        </Typography>
        <Box
          role="group"
          aria-label="Dias de aula"
          sx={{
            display: "grid",
            gridTemplateColumns: "repeat(6,minmax(0,1fr))",
            gap: { xs: 0.5, sm: 1 },
            maxWidth: 500,
          }}
        >
          {DIAS_DA_SEMANA.filter((d) => d.valor !== 7).map((dia) => {
            const ativo = plano.dias.includes(dia.valor);
            return (
              <Botao
                key={dia.valor}
                variante={ativo ? "principal" : "contorno"}
                aria-pressed={ativo}
                aria-label={dia.rotulo}
                sx={{ minWidth: 0, px: 0.25 }}
                disabled={ativo && plano.dias.length === 1}
                onClick={() =>
                  onAjustar({
                    dias: ativo
                      ? plano.dias.filter((d) => d !== dia.valor)
                      : [...plano.dias, dia.valor],
                  })
                }
              >
                {dia.abreviacao}
              </Botao>
            );
          })}
        </Box>
      </Stack>
      <Stack sx={{ gap: 1 }}>
        <Typography variant="subtitle2" component="h3">
          Tempos de aula
        </Typography>
        <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap", alignItems: "center" }}>
          <Typography variant="body2" color="text.secondary">
            Modelos
          </Typography>
          {modelos.map((modelo) => {
            const selecionado =
              modelo.tempos.length === tempos.length &&
              modelo.tempos.every(
                (t, i) => t.inicio === tempos[i]?.inicio && t.fim === tempos[i]?.fim,
              );
            return (
              <Botao
                key={modelo.nome}
                tamanho="pequeno"
                variante={selecionado ? "principal" : "contorno"}
                aria-pressed={selecionado}
                onClick={() => {
                  if (selecionado) return;
                  // Ao trocar de modelo, só horários idênticos reaproveitam o bloqueio já informado.
                  const inicio = proximoId(tempos);
                  onAjustar({
                    tempos: modelo.tempos.map(
                      (t, i) =>
                        tempos.find((a) => a.inicio === t.inicio && a.fim === t.fim) ?? {
                          ...t,
                          id: inicio + i,
                        },
                    ),
                  });
                }}
              >
                {modelo.nome}
              </Botao>
            );
          })}
        </Stack>
        <Box>
          {tempos.map((tempo, i) => {
            const anterior = tempos[i - 1];
            return (
              <Fragment key={tempo.id}>
                {anterior && anterior.fim < tempo.inicio && (
                  <Stack
                    direction="row"
                    sx={{
                      gap: 1,
                      alignItems: "center",
                      py: 0.75,
                      px: 1.5,
                      bgcolor: "action.hover",
                      borderRadius: 1,
                      color: "text.secondary",
                    }}
                  >
                    <Simbolo nome="coffee" tamanho={18} />
                    <Typography variant="caption">
                      Intervalo das {anterior.fim} às {tempo.inicio}
                    </Typography>
                  </Stack>
                )}
                <Stack
                  direction="row"
                  sx={{
                    alignItems: "center",
                    gap: 1,
                    py: 0.5,
                    borderBottom: 1,
                    borderColor: "divider",
                  }}
                >
                  <Typography variant="subtitle2" sx={{ minWidth: { xs: 64, sm: 100 } }}>
                    {i + 1}ª aula
                  </Typography>
                  <Typography variant="body2" sx={{ flex: 1, fontVariantNumeric: "tabular-nums" }}>
                    {tempo.inicio} às {tempo.fim}
                  </Typography>
                  <BotaoIcone
                    variante="texto"
                    rotulo={`Editar ${i + 1}ª aula`}
                    icone={<Simbolo nome="edit" tamanho={20} />}
                    onClick={() => editar(tempo)}
                  />
                  <BotaoIcone
                    variante="texto"
                    rotulo={`Remover ${i + 1}ª aula`}
                    icone={<Simbolo nome="delete" tamanho={20} />}
                    disabled={tempos.length === 1}
                    onClick={() =>
                      onAjustar(
                        { tempos: tempos.filter((t) => t.id !== tempo.id) },
                        `a ${i + 1}ª aula`,
                      )
                    }
                  />
                </Stack>
              </Fragment>
            );
          })}
        </Box>
      </Stack>
      <Stack
        direction={{ xs: "column", sm: "row" }}
        sx={{ alignItems: { sm: "center" }, justifyContent: "space-between", gap: 1 }}
      >
        <AcaoEtapa
          disabled={tempos.length >= MAX_TEMPOS}
          onClick={() => editar(sugerirNovoTempo(tempos))}
        >
          Adicionar tempo
        </AcaoEtapa>
        <Botao
          variante="principal"
          onClick={onContinuar}
          iconeFim={<Simbolo nome="arrow_forward" tamanho={18} />}
        >
          Configurar professores
        </Botao>
      </Stack>
      {edicao && (
        <Dialogo
          aberto
          onFechar={() => setEdicao(null)}
          titulo={novo ? "Adicionar tempo" : "Editar tempo de aula"}
          tamanho="pequeno"
          acoes={<AcoesEdicao onFechar={() => setEdicao(null)} onAplicar={aplicar} />}
        >
          <Stack sx={{ gap: 2 }}>
            <Campo id="gerador-inicio" rotulo="Início">
              <SeletorHorario
                rotuloAcessivel="Início da aula"
                valor={edicao.inicio}
                onValor={(inicio) => setEdicao({ ...edicao, inicio })}
              />
            </Campo>
            <Campo id="gerador-fim" rotulo="Fim">
              <SeletorHorario
                rotuloAcessivel="Fim da aula"
                valor={edicao.fim}
                onValor={(fim) => setEdicao({ ...edicao, fim })}
              />
            </Campo>
            {erro && <Alerta severity="error">{erro}</Alerta>}
          </Stack>
        </Dialogo>
      )}
    </Stack>
  );
}
