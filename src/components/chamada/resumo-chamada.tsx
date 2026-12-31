"use client";

// Topo da lista da Chamada: contagem do dia, proporção e, no Resumo, quem mostrar.
import Box from "@mui/material/Box";
import { BarraMarcas } from "@/components/ui/mui/barra-marcas";
import { Botao } from "@/components/ui/mui/botao";
import { FaixaBlocos } from "@/components/ui/mui/faixa-blocos";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { publicarAltura } from "@/lib/publicar-altura";
import { cor, espaco, tabular, tipo } from "@/theme/sistema";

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
          <BarraMarcas
            semJustificativa={contagem.faltas - contagem.justificadas}
            justificadas={contagem.justificadas}
            presentes={contagem.presentes}
          />
        </Box>
        <Botao
          tamanho="pequeno"
          aria-expanded={aberto}
          onClick={() => onFiltro(aberto ? null : "faltas")}
          iconeFim={
            <Simbolo
              nome="keyboard_arrow_down"
              tamanho={18}
              sx={{ transform: aberto ? "rotate(180deg)" : "none", transition: "transform 150ms" }}
            />
          }
        >
          Resumo
        </Botao>
      </Box>

      {aberto && (
        <Box sx={{ p: "10px 12px", borderBottom: `1px solid ${cor.contornoVariante}` }}>
          <FaixaBlocos
            rotulo="Mostrar na lista"
            blocos={FILTROS.map(([valor, rotulo]) => ({ valor, rotulo, numero: contagem[valor] }))}
            valor={filtro}
            onValor={onFiltro}
            sx={{ maxWidth: 480 }}
          />
        </Box>
      )}
    </>
  );
}
