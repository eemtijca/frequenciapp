"use client";

// Turma da Chamada: o campo mostra a atual e a janela reúne as turmas por série, com a situação do dia.
import { useMemo, useState } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import { Dialogo } from "@/components/ui/mui/dialogo";
import { GatilhoCampo } from "@/components/ui/mui/gatilho-campo";
import { Simbolo } from "@/components/ui/mui/simbolo";
import type { Turma } from "@/domain/frequencia";
import type { CoberturaDia } from "@/domain/relatorios";
import { contar } from "@/domain/texto";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, raio, tabular, tipo, transicaoCores } from "@/theme/sistema";

export const ID_CAMPO_TURMA = "turma-chamada";

interface Props {
  turmas: Turma[];
  turma: Turma;
  /** O dia da chamada e o que vale para todas as turmas, como um feriado. */
  descricao: string;
  /** Nula no resumo da semana e enquanto as chamadas do dia não chegam. */
  cobertura: CoberturaDia | null;
  /** Dia sem aula prevista: mostra o que já foi salvo, sem cobrar o resto. */
  semPrevisao: boolean;
  disabled: boolean;
  onEscolher: (turmaId: string) => void;
}

function nomeDaSerie(nome: string): string {
  return nome.replace(/^(\d+)[º°]?\s+ano$/i, "$1ª série");
}

export function SeletorTurmaChamada({
  turmas,
  turma,
  descricao,
  cobertura,
  semPrevisao,
  disabled,
  onEscolher,
}: Props) {
  const [aberto, setAberto] = useState(false);
  const series = useMemo(() => {
    const grupos = new Map<string, { nome: string; turmas: Turma[] }>();
    for (const opcao of turmas) {
      const grupo = grupos.get(opcao.serieId) ?? { nome: opcao.serieNome, turmas: [] };
      grupo.turmas.push(opcao);
      grupos.set(opcao.serieId, grupo);
    }
    return [...grupos];
  }, [turmas]);

  function situacaoDe(turmaId: string): string {
    if (!cobertura) return "";
    const item = cobertura.turmas.find((item) => item.turma.id === turmaId);
    if (!item) return "Sem alunos";
    if (item.concluida) return "Salva";
    return semPrevisao ? "" : "Pendente";
  }

  return (
    <>
      <GatilhoCampo
        id={ID_CAMPO_TURMA}
        aria-label={`Turma da chamada: ${turma.rotulo}`}
        aria-expanded={aberto}
        disabled={disabled}
        onClick={() => setAberto(true)}
      >
        {turma.rotulo}
      </GatilhoCampo>
      <Dialogo
        aberto={aberto}
        onFechar={() => setAberto(false)}
        titulo="Escolher a turma"
        descricao={descricao}
      >
        {series.map(([id, serie]) => {
          const nome = nomeDaSerie(serie.nome);
          const previstas = (cobertura?.turmas ?? []).filter((item) => item.turma.serieId === id);
          const salvas = previstas.filter((item) => item.concluida).length;
          return (
            <Box key={id} role="group" aria-label={`Turmas de ${nome}`}>
              <Box
                sx={{
                  display: "flex",
                  alignItems: "baseline",
                  justifyContent: "space-between",
                  gap: espaco.md,
                  pb: espaco.sm,
                }}
              >
                <Box
                  component="h3"
                  sx={{ m: 0, ...tipo.rotuloGrande, color: cor.naSuperficieVariante }}
                >
                  {nome}
                </Box>
                {previstas.length > 0 && !semPrevisao && (
                  <Box
                    component="span"
                    sx={{ ...tipo.corpoPequeno, ...tabular, color: cor.naSuperficieVariante }}
                  >
                    {salvas} de {contar(previstas.length, "salva")}
                  </Box>
                )}
              </Box>
              <Box
                sx={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(88px, 1fr))",
                  gridAutoRows: "1fr",
                  gap: espaco.sm,
                }}
              >
                {serie.turmas.map((opcao) => {
                  const atual = opcao.id === turma.id;
                  const situacao = situacaoDe(opcao.id);
                  return (
                    <ButtonBase
                      key={opcao.id}
                      type="button"
                      aria-pressed={atual}
                      aria-label={situacao ? `${opcao.rotulo}: ${situacao}` : opcao.rotulo}
                      data-autofocus={atual || undefined}
                      onClick={() => {
                        setAberto(false);
                        if (!atual) onEscolher(opcao.id);
                      }}
                      sx={{
                        display: "grid",
                        alignContent: "center",
                        justifyItems: "center",
                        gap: "2px",
                        minWidth: 0,
                        minHeight: 64,
                        p: espaco.sm,
                        border: `1px solid ${atual ? cor.primaria : cor.contornoVariante}`,
                        borderRadius: raio.lg,
                        bgcolor: atual ? cor.primaria : cor.fundoCartao,
                        color: atual ? cor.naPrimaria : cor.naSuperficie,
                        ...transicaoCores,
                        "@media (hover: hover)": {
                          "&:hover": { bgcolor: atual ? cor.primaria : cor.fundoRealce },
                        },
                        "&.Mui-focusVisible": {
                          outline: `${TOKENS_LAYOUT.controle.foco}px solid ${cor.primaria}`,
                          outlineOffset: 2,
                        },
                        "@media (forced-colors: active)": {
                          borderColor: atual ? "Highlight" : "ButtonText",
                        },
                      }}
                    >
                      <Box
                        component="span"
                        sx={{ maxWidth: "100%", overflowWrap: "anywhere", ...tipo.tituloGrande }}
                      >
                        {opcao.nome}
                      </Box>
                      {situacao && (
                        <Box
                          component="span"
                          sx={{
                            display: "flex",
                            alignItems: "center",
                            gap: espaco.xs,
                            ...tipo.corpoPequeno,
                            color: atual
                              ? "inherit"
                              : situacao === "Salva"
                                ? cor.primaria
                                : cor.naSuperficieVariante,
                          }}
                        >
                          {situacao === "Salva" && <Simbolo nome="check" tamanho={16} peso={600} />}
                          {situacao}
                        </Box>
                      )}
                    </ButtonBase>
                  );
                })}
              </Box>
            </Box>
          );
        })}
      </Dialogo>
    </>
  );
}
