"use client";

// Topo da lista da Chamada: contagem do dia, proporção e, no Resumo, quem mostrar.
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import { Botao } from "@/components/ui/mui/botao";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { publicarAltura } from "@/lib/publicar-altura";
import { TOKENS_LAYOUT } from "@/theme/layout";
import { cor, espaco, raio, tabular, tipo, transicaoCores } from "@/theme/sistema";

export type FiltroChamada = "todos" | "faltas" | "justificadas" | "presentes";

export interface ContagemChamada extends Record<FiltroChamada, number> {
  /** Faltas em só uma parte das aulas do dia. */
  parciais: number;
}

const FILTROS: [FiltroChamada, string][] = [
  ["todos", "Todos"],
  ["faltas", "Faltas"],
  ["justificadas", "Justificadas"],
  ["presentes", "Presentes"],
];

interface Props {
  contagem: ContagemChamada;
  /** Quem a lista mostra; nulo com o Resumo fechado. */
  filtro: FiltroChamada | null;
  onFiltro: (filtro: FiltroChamada | null) => void;
}

const publicarAlturaDoTopo = (topo: HTMLElement | null) =>
  topo ? publicarAltura(topo, "--altura-topo-preso") : undefined;

/** As faltas da contagem incluem as justificadas, como no restante do aplicativo. */
export function textoDaContagem({ presentes, faltas, parciais }: ContagemChamada): string {
  const partes = [`${presentes} ${presentes === 1 ? "presente" : "presentes"}`];
  if (faltas > 0) partes.push(`${faltas} ${faltas === 1 ? "falta" : "faltas"}`);
  if (parciais > 0) partes.push(`${parciais} em parte das aulas`);
  return partes.join(", ");
}

export function ResumoChamada({ contagem, filtro, onFiltro }: Props) {
  const aberto = filtro !== null;
  const semJustificativa = contagem.faltas - contagem.justificadas;
  return (
    <>
      <Box
        ref={publicarAlturaDoTopo}
        sx={{
          position: "sticky",
          top: 0,
          zIndex: 3,
          display: "flex",
          alignItems: "center",
          gap: espaco.md,
          px: { xs: espaco.lg, md: "20px" },
          py: espaco.md,
          borderBottom: `1px solid ${cor.contornoVariante}`,
          bgcolor: cor.fundoRealce,
        }}
      >
        <Box sx={{ flex: 1, minWidth: 0, display: "grid", gap: espaco.sm }}>
          <Box component="p" sx={{ m: 0, ...tipo.tituloMedio, ...tabular }}>
            {textoDaContagem(contagem)}
          </Box>
          <Box
            role="img"
            aria-label={`${semJustificativa} ${semJustificativa === 1 ? "falta" : "faltas"} sem justificativa, ${contagem.justificadas} ${contagem.justificadas === 1 ? "justificada" : "justificadas"} e ${contagem.presentes} ${contagem.presentes === 1 ? "presente" : "presentes"}`}
            sx={{
              display: "flex",
              gap: "2px",
              height: 6,
              overflow: "hidden",
              borderRadius: raio.pilula,
              bgcolor: cor.fundoTrilha,
              "& > span": { flexBasis: 0 },
              "@media (forced-colors: active)": { border: "1px solid CanvasText" },
            }}
          >
            {(
              [
                [semJustificativa, "falta.main"],
                [contagem.justificadas, "justificada.main"],
                [contagem.presentes, "primary.main"],
              ] as const
            ).map(([valor, fundo]) =>
              valor > 0 ? (
                <Box
                  key={fundo}
                  component="span"
                  sx={{ flexGrow: valor, bgcolor: fundo, borderRadius: "2px" }}
                />
              ) : null,
            )}
          </Box>
        </Box>
        <Botao
          tamanho="medio"
          aria-expanded={aberto}
          onClick={() => onFiltro(aberto ? null : "faltas")}
          iconeFim={
            <Simbolo
              nome="keyboard_arrow_down"
              tamanho={18}
              sx={{ transform: aberto ? "rotate(180deg)" : "none", transition: "transform 150ms" }}
            />
          }
          sx={{ minHeight: TOKENS_LAYOUT.botao.pequeno, ...tipo.rotuloGrande }}
        >
          Resumo
        </Botao>
      </Box>

      {aberto && (
        <Box sx={{ p: "10px 12px", borderBottom: `1px solid ${cor.contornoVariante}` }}>
          <Box
            role="group"
            aria-label="Mostrar na lista"
            sx={{
              display: "grid",
              gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
              gap: "2px",
              maxWidth: 480,
              p: espaco.xs,
              borderRadius: raio.lg,
              bgcolor: cor.fundoNeutro,
            }}
          >
            {FILTROS.map(([valor, rotulo]) => {
              const escolhido = valor === filtro;
              return (
                <ButtonBase
                  key={valor}
                  type="button"
                  aria-pressed={escolhido}
                  onClick={() => onFiltro(valor)}
                  sx={{
                    display: "grid",
                    alignContent: "center",
                    minWidth: 0,
                    minHeight: 56,
                    px: "2px",
                    borderRadius: raio.md,
                    bgcolor: escolhido ? cor.primaria : "transparent",
                    color: escolhido ? cor.naPrimaria : cor.naSuperficie,
                    ...transicaoCores,
                    "@media (forced-colors: active)": {
                      border: `1px solid ${escolhido ? "Highlight" : "ButtonText"}`,
                    },
                  }}
                >
                  <Box component="span" sx={{ ...tipo.rotuloMedio, letterSpacing: 0 }}>
                    {rotulo}
                  </Box>
                  <Box component="span" sx={{ ...tipo.tituloGrande, ...tabular }}>
                    {contagem[valor]}
                  </Box>
                </ButtonBase>
              );
            })}
          </Box>
        </Box>
      )}
    </>
  );
}
