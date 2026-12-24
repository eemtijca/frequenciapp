"use client";

// Configuração dos botões exibidos na barra inferior móvel para cada classe da equipe.
import { useState } from "react";
import Box from "@mui/material/Box";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import {
  BARRA_INFERIOR_PADRAO,
  barraDoPapelEhPadrao,
  barraInferiorEhPadrao,
  DESTINOS_PERMITIDOS_POR_PAPEL,
  MAX_BOTOES_BARRA_INFERIOR,
  METADADOS_DESTINO_BARRA,
  type ConfiguracaoBarraInferior,
  type DestinoBarraInferior,
} from "@/domain/barra-inferior";
import type { Configuracoes } from "@/domain/frequencia";
import { PAPEIS_DA_EQUIPE, rotuloDePapel, type PapelDaEquipe } from "@/domain/usuarios";
import { Acordeao } from "@/components/ui/mui/acordeao";
import { Botao, BotaoIcone } from "@/components/ui/mui/botao";
import { GrupoOpcoes } from "@/components/ui/mui/grupo-opcoes";
import { Selo } from "@/components/ui/mui/selo";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { TOKENS_LAYOUT } from "@/theme/layout";

interface Props {
  configuracoes: Configuracoes;
  disabled?: boolean;
  onMudar: (barraInferior: ConfiguracaoBarraInferior) => void;
}

const OPCOES_CLASSE = PAPEIS_DA_EQUIPE.map((papel) => ({
  valor: papel,
  rotulo: rotuloDePapel(papel),
}));

function recursoDesligado(
  destino: DestinoBarraInferior,
  configuracoes: Configuracoes,
): string | null {
  const condicional = METADADOS_DESTINO_BARRA[destino].recursoCondicional;
  if (condicional === "saidaAntecipada" && !configuracoes.saidaAntecipada) {
    return "Saídas e Entradas desligadas";
  }
  if (condicional === "provasNaNavegacao" && !configuracoes.provasNaNavegacao) {
    return "Provas desligadas na navegação";
  }
  return null;
}

export default function SecaoBarraInferior({ configuracoes, disabled = false, onMudar }: Props) {
  const [aberto, setAberto] = useState(false);
  const [papelAtual, setPapelAtual] = useState<PapelDaEquipe>("ADMIN");

  const barra = configuracoes.barraInferior;
  const selecionados = barra[papelAtual];
  const permitidos = DESTINOS_PERMITIDOS_POR_PAPEL[papelAtual];
  const ehPadrao = barraInferiorEhPadrao(barra);
  const papelNoPadrao = barraDoPapelEhPadrao(papelAtual, selecionados);
  const limiteAtingido = selecionados.length >= MAX_BOTOES_BARRA_INFERIOR;
  const nomePapel = rotuloDePapel(papelAtual);

  const visiveisNaPrevia = selecionados.filter(
    (destino) => !recursoDesligado(destino, configuracoes),
  );
  const ocultosNaPrevia = selecionados.filter((destino) =>
    Boolean(recursoDesligado(destino, configuracoes)),
  );

  function atualizarPapel(lista: DestinoBarraInferior[]) {
    onMudar({
      ...barra,
      [papelAtual]: lista,
    });
  }

  function alternarDestino(destino: DestinoBarraInferior, marcado: boolean) {
    if (marcado) {
      if (selecionados.includes(destino) || limiteAtingido) return;
      atualizarPapel([...selecionados, destino]);
      return;
    }
    atualizarPapel(selecionados.filter((item) => item !== destino));
  }

  function mover(indice: number, deslocamento: -1 | 1) {
    const destino = indice + deslocamento;
    if (destino < 0 || destino >= selecionados.length) return;
    const novaLista = [...selecionados];
    const [item] = novaLista.splice(indice, 1);
    if (item) novaLista.splice(destino, 0, item);
    atualizarPapel(novaLista);
  }

  function restaurarPadrao() {
    atualizarPapel([...BARRA_INFERIOR_PADRAO[papelAtual]]);
  }

  return (
    <Box data-secao="config-barra-inferior">
      <Acordeao
        titulo="Barra inferior"
        resumo={
          <>
            <Selo tom={ehPadrao ? "neutro" : "sucesso"}>
              {ehPadrao ? "Padrão" : "Personalizada"}
            </Selo>
            <Selo>{`Até ${MAX_BOTOES_BARRA_INFERIOR} botões por classe`}</Selo>
          </>
        }
        aberto={aberto}
        onChange={setAberto}
      >
        <Stack spacing={2}>
          <Typography variant="body2" color="text.secondary">
            Escolha até {MAX_BOTOES_BARRA_INFERIOR} botões e a ordem exibida na barra inferior do
            celular para cada classe de usuário. O botão Mais permanece fixo ao final.
          </Typography>

          <GrupoOpcoes
            rotulo="Classe de usuário"
            valor={papelAtual}
            opcoes={OPCOES_CLASSE}
            onValor={setPapelAtual}
            disabled={disabled}
          />

          <Stack
            component="section"
            role="region"
            aria-label={`Prévia da barra inferior de ${nomePapel}`}
            spacing={1}
          >
            <Typography variant="subtitle2">Prévia no celular</Typography>
            <Box
              sx={{
                display: "flex",
                border: 1,
                borderColor: "divider",
                borderRadius: 2,
                bgcolor: "background.paper",
                overflow: "hidden",
              }}
            >
              {visiveisNaPrevia.map((destino) => {
                const meta = METADADOS_DESTINO_BARRA[destino];
                return (
                  <Box
                    key={destino}
                    sx={{
                      flex: 1,
                      minWidth: 0,
                      minHeight: TOKENS_LAYOUT.barra.inferior,
                      px: 0.25,
                      py: 0.5,
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 0.25,
                      color: "text.secondary",
                    }}
                  >
                    <Simbolo nome={meta.icone} tamanho={20} />
                    <Typography
                      component="span"
                      sx={{
                        width: "100%",
                        textAlign: "center",
                        fontSize: 11,
                        lineHeight: 1.2,
                        fontWeight: 500,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {meta.rotuloCurto}
                    </Typography>
                  </Box>
                );
              })}
              <Box
                sx={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: TOKENS_LAYOUT.barra.inferior,
                  px: 0.25,
                  py: 0.5,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 0.25,
                  color: "primary.main",
                }}
              >
                <Simbolo nome="apps" tamanho={20} preenchido />
                <Typography
                  component="span"
                  sx={{
                    width: "100%",
                    textAlign: "center",
                    fontSize: 11,
                    lineHeight: 1.2,
                    fontWeight: 600,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  Mais
                </Typography>
              </Box>
            </Box>
            {ocultosNaPrevia.length > 0 ? (
              <Typography variant="caption" color="text.secondary">
                {ocultosNaPrevia.length === 1
                  ? `${METADADOS_DESTINO_BARRA[ocultosNaPrevia[0] ?? "painel"].rotulo} fica oculto enquanto o recurso estiver desligado.`
                  : `${ocultosNaPrevia.map((item) => METADADOS_DESTINO_BARRA[item].rotulo).join(" e ")} ficam ocultos enquanto os recursos estiverem desligados.`}
              </Typography>
            ) : null}
          </Stack>

          <Stack spacing={1}>
            <Stack
              direction={{ xs: "column", sm: "row" }}
              spacing={1}
              sx={{
                alignItems: { xs: "flex-start", sm: "center" },
                justifyContent: "space-between",
              }}
            >
              <Typography variant="subtitle2">
                {`${selecionados.length} de ${MAX_BOTOES_BARRA_INFERIOR} selecionados`}
              </Typography>
              <Botao
                type="button"
                variante="texto"
                tamanho="pequeno"
                disabled={disabled || papelNoPadrao}
                onClick={restaurarPadrao}
                sx={{ minHeight: TOKENS_LAYOUT.alvoToque }}
              >
                Restaurar padrão
              </Botao>
            </Stack>

            {selecionados.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                Nenhum botão selecionado. A barra inferior exibirá apenas o botão Mais.
              </Typography>
            ) : (
              <Box
                component="ol"
                aria-label={`Botões selecionados para ${nomePapel}`}
                sx={{
                  display: "flex",
                  flexDirection: "column",
                  margin: 0,
                  padding: 0,
                  listStyle: "none",
                  border: 1,
                  borderColor: "divider",
                  borderRadius: 2,
                }}
              >
                {selecionados.map((destino, indice) => {
                  const meta = METADADOS_DESTINO_BARRA[destino];
                  const avisoRecurso = recursoDesligado(destino, configuracoes);
                  return (
                    <Stack
                      component="li"
                      key={destino}
                      direction="row"
                      spacing={1}
                      sx={{
                        alignItems: "center",
                        paddingX: { xs: 1, sm: 2 },
                        paddingY: 1,
                        borderBottom: 1,
                        borderColor: "divider",
                        "&:last-of-type": { borderBottom: 0 },
                        minWidth: 0,
                      }}
                    >
                      <Box
                        sx={(tema) => ({
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                          width: 32,
                          height: 32,
                          borderRadius: "50%",
                          border: `1px solid ${tema.vars.palette.divider}`,
                          fontVariantNumeric: "tabular-nums",
                          fontWeight: 600,
                          fontSize: 13,
                        })}
                      >
                        <span aria-hidden="true">{indice + 1}º</span>
                        <Box component="span" sx={ESTILO_SOMENTE_LEITOR}>
                          {indice + 1}º lugar
                        </Box>
                      </Box>
                      <Simbolo nome={meta.icone} tamanho={20} sx={{ flexShrink: 0 }} />
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography
                          variant="body2"
                          sx={{ fontWeight: 600, overflowWrap: "anywhere" }}
                        >
                          {meta.rotulo}
                        </Typography>
                        {avisoRecurso ? (
                          <Typography variant="caption" color="text.secondary">
                            {avisoRecurso}
                          </Typography>
                        ) : meta.rotuloCurto !== meta.rotulo ? (
                          <Typography variant="caption" color="text.secondary">
                            {`Exibido como ${meta.rotuloCurto}`}
                          </Typography>
                        ) : null}
                      </Box>
                      <Stack direction="row" spacing={0} sx={{ flexShrink: 0 }}>
                        <BotaoIcone
                          rotulo={`Subir ${meta.rotulo}`}
                          variante="texto"
                          tamanho="pequeno"
                          disabled={disabled || indice === 0}
                          icone={<Simbolo nome="arrow_upward" />}
                          onClick={() => mover(indice, -1)}
                          sx={ESTILO_ALVO_TOQUE}
                        />
                        <BotaoIcone
                          rotulo={`Descer ${meta.rotulo}`}
                          variante="texto"
                          tamanho="pequeno"
                          disabled={disabled || indice === selecionados.length - 1}
                          icone={<Simbolo nome="arrow_downward" />}
                          onClick={() => mover(indice, 1)}
                          sx={ESTILO_ALVO_TOQUE}
                        />
                        <BotaoIcone
                          rotulo={`Remover ${meta.rotulo} da barra inferior`}
                          variante="texto"
                          tamanho="pequeno"
                          disabled={disabled}
                          icone={<Simbolo nome="delete" />}
                          onClick={() => alternarDestino(destino, false)}
                          sx={(tema) => ({
                            ...ESTILO_ALVO_TOQUE,
                            color: tema.vars.palette.falta.main,
                          })}
                        />
                      </Stack>
                    </Stack>
                  );
                })}
              </Box>
            )}
          </Stack>

          <Box component="fieldset" sx={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <Typography component="legend" variant="subtitle2" sx={{ marginBottom: 1 }}>
              {`Botões disponíveis para ${nomePapel}`}
            </Typography>
            <Stack spacing={1}>
              {permitidos.map((destino) => {
                const meta = METADADOS_DESTINO_BARRA[destino];
                const marcado = selecionados.includes(destino);
                const avisoRecurso = recursoDesligado(destino, configuracoes);
                const detalhe = [
                  meta.rotuloCurto !== meta.rotulo ? `exibido como ${meta.rotuloCurto}` : "",
                  avisoRecurso ? "recurso desligado" : "",
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <FormControlLabel
                    key={destino}
                    control={
                      <Checkbox
                        checked={marcado}
                        disabled={disabled || (!marcado && limiteAtingido)}
                        onChange={(evento) => alternarDestino(destino, evento.target.checked)}
                        slotProps={{
                          input: {
                            "aria-label": `Exibir ${meta.rotulo} na barra inferior de ${nomePapel}`,
                          },
                        }}
                      />
                    }
                    label={
                      <Box
                        component="span"
                        sx={{ display: "inline-flex", flexDirection: "column" }}
                      >
                        <Box
                          component="span"
                          sx={{ display: "inline-flex", alignItems: "center", gap: 1 }}
                        >
                          <Simbolo nome={meta.icone} tamanho={18} />
                          <span>{meta.rotulo}</span>
                        </Box>
                        {detalhe ? (
                          <Typography variant="caption" color="text.secondary">
                            {detalhe}
                          </Typography>
                        ) : null}
                      </Box>
                    }
                    sx={(tema) => ({
                      minHeight: TOKENS_LAYOUT.alvoToque,
                      margin: 0,
                      paddingX: 1,
                      paddingY: 0.5,
                      borderRadius: 2,
                      backgroundColor: `color-mix(in srgb, ${tema.vars.palette.text.primary} 4%, transparent)`,
                    })}
                  />
                );
              })}
            </Stack>
            {limiteAtingido ? (
              <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1 }}>
                Limite de {MAX_BOTOES_BARRA_INFERIOR} botões atingido. Remova um botão para incluir
                outro.
              </Typography>
            ) : null}
          </Box>

          <Acordeao
            titulo="Ajuda"
            nivelTitulo="h4"
            resumo={
              <Typography
                component="span"
                variant="body2"
                sx={{ display: "flex", alignItems: "center", gap: 1 }}
              >
                <Simbolo nome="help" tamanho="1em" />
                Como a barra inferior funciona
              </Typography>
            }
          >
            <Typography variant="body2" color="text.secondary">
              As escolhas valem para toda a escola no celular. Diretores de turma usam tela própria
              sem barra inferior. Telas retiradas da barra continuam acessíveis pelo botão Mais.
              Recursos opcionais desligados continuam salvos na lista e reaparecem quando forem
              ligados novamente.
            </Typography>
          </Acordeao>
        </Stack>
      </Acordeao>
    </Box>
  );
}

const ESTILO_ALVO_TOQUE = {
  width: TOKENS_LAYOUT.alvoToque,
  height: TOKENS_LAYOUT.alvoToque,
  minWidth: TOKENS_LAYOUT.alvoToque,
} as const;

const ESTILO_SOMENTE_LEITOR = {
  position: "absolute",
  width: "1px",
  height: "1px",
  padding: 0,
  margin: "-1px",
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
} as const;
