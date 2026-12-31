"use client";

// Faltas de cada turma nos dias da semana, com as chamadas que ainda não foram salvas.
import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import { Cartao } from "@/components/ui/mui/cartao";
import { nomeCurtoDaTurma, rotuloDiaPorExtenso, siglaDoDia, type Turma } from "@/domain/frequencia";
import type { DiaDoPainel } from "@/domain/painel";
import {
  ausencias,
  infrequencia,
  nivelInfrequencia,
  type LimiaresInfrequencia,
} from "@/domain/relatorios";
import { contar, rotuloTaxa } from "@/domain/texto";
import { laranja } from "@/theme/paleta";
import {
  cor,
  espaco,
  noEscuro,
  somenteLeitor,
  sombraSoNoClaro,
  tabular,
  tipo,
} from "@/theme/sistema";

const FIO = `1px solid ${cor.contornoVariante}`;

const ACIMA_DO_LIMITE = {
  display: "inline-grid",
  placeItems: "center",
  minWidth: 28,
  height: 26,
  px: "6px",
  borderRadius: "7px",
  bgcolor: laranja[100],
  color: laranja[800],
  [noEscuro]: { bgcolor: laranja[900], color: laranja[200] },
} as const;

const SEM_CHAMADA = {
  display: "block",
  width: 30,
  height: 24,
  mx: "auto",
  border: `1px dashed ${cor.contorno}`,
  borderRadius: "7px",
} as const;

interface Props {
  /** Segunda a sexta, e o sábado quando houver aula. */
  dias: DiaDoPainel[];
  turmas: Turma[];
  diaCorrente: string;
  limiares: LimiaresInfrequencia;
}

export function QuadroDaSemana({ dias, turmas, diaCorrente, limiares }: Props) {
  const colunas = dias.map((leitura) => ({
    ...leitura,
    futuro: leitura.dia > diaCorrente,
    porTurma: new Map(
      leitura.series.flatMap((serie) => serie.turmas).map((item) => [item.turma.id, item]),
    ),
  }));
  const linhas = turmas.filter((turma) => colunas.some(({ porTurma }) => porTurma.has(turma.id)));

  /** O número ou o tracejado que se vê e a frase que o leitor de tela ouve. */
  function celula(coluna: (typeof colunas)[number], turma: Turma): [ReactNode, string] {
    if (coluna.semChamada) return [null, coluna.semChamada];
    if (coluna.futuro) return [null, "ainda sem chamada"];
    const item = coluna.porTurma.get(turma.id);
    // Sem aluno ou fora do período letivo, a turma não era esperada nesse dia.
    if (!item) return [null, "sem chamada prevista"];
    if (!item.salva) return [<Box key="falta" component="span" sx={SEM_CHAMADA} />, "sem chamada"];
    const faltas = ausencias(item.contagem);
    const acima = nivelInfrequencia(infrequencia(item.contagem), limiares) !== "baixa";
    return [
      <Box
        key="faltas"
        component="span"
        sx={
          acima
            ? ACIMA_DO_LIMITE
            : faltas === 0
              ? { fontWeight: 400, color: cor.naSuperficieVariante }
              : undefined
        }
      >
        {faltas}
      </Box>,
      `${contar(faltas, "falta")}${acima ? ", acima do esperado" : ""}`,
    ];
  }

  const motivos = [...new Set(dias.flatMap((leitura) => leitura.semChamada ?? []))];
  const diasDoMotivo = (motivo: string) =>
    dias
      .filter((leitura) => leitura.semChamada === motivo)
      .map(({ dia }) => `${siglaDoDia(dia).toLowerCase()} ${Number(dia.slice(8))}`)
      .join(", ");

  return (
    <Cartao
      component="section"
      aria-label="Faltas da semana por turma"
      sx={{ p: 0, ...sombraSoNoClaro }}
    >
      <Box
        component="table"
        sx={{
          width: "100%",
          tableLayout: "fixed",
          borderSpacing: 0,
          borderCollapse: "separate",
          ...tipo.rotuloGrande,
          letterSpacing: 0,
          ...tabular,
          "& th, & td": {
            position: "relative",
            height: 44,
            px: "2px",
            py: "3px",
            borderBottom: FIO,
            textAlign: "center",
          },
          "& td + td, & thead th + th": { borderLeft: FIO },
          "& [data-hoje]": { bgcolor: cor.fundoRealce },
          "& tbody th": {
            pl: "var(--cartao-padding)",
            textAlign: "left",
            overflowWrap: "anywhere",
          },
        }}
      >
        <colgroup>
          <Box component="col" sx={{ width: { xs: "25%", lg: "20%" } }} />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">
              <Box component="span" sx={somenteLeitor}>
                Turma
              </Box>
            </th>
            {colunas.map(({ dia }) => (
              <Box
                key={dia}
                component="th"
                scope="col"
                data-hoje={dia === diaCorrente || undefined}
                sx={{ "&&": { height: 58 }, ...tipo.corpoPequeno, fontWeight: 500 }}
              >
                <Box component="span" sx={somenteLeitor}>
                  {rotuloDiaPorExtenso(dia)}
                </Box>
                <Box component="span" aria-hidden="true" sx={{ color: cor.naSuperficieVariante }}>
                  {siglaDoDia(dia)}
                </Box>
                <Box
                  component="span"
                  aria-hidden="true"
                  sx={{
                    display: "grid",
                    placeItems: "center",
                    width: 28,
                    height: 28,
                    mt: "1px",
                    mx: "auto",
                    borderRadius: "50%",
                    ...tipo.tituloMedio,
                    ...(dia === diaCorrente && { bgcolor: cor.primaria, color: cor.naPrimaria }),
                  }}
                >
                  {Number(dia.slice(8))}
                </Box>
              </Box>
            ))}
          </tr>
        </thead>
        <tbody>
          {linhas.map((turma) => (
            <tr key={turma.id}>
              <th scope="row">{nomeCurtoDaTurma(turma)}</th>
              {colunas.map((coluna) => {
                const [desenho, fala] = celula(coluna, turma);
                return (
                  <td key={coluna.dia} data-hoje={coluna.dia === diaCorrente || undefined}>
                    <span aria-hidden="true">{desenho}</span>
                    <Box component="span" sx={somenteLeitor}>
                      {fala}
                    </Box>
                  </td>
                );
              })}
            </tr>
          ))}
          <Box
            component="tr"
            sx={{
              bgcolor: cor.fundoRealce,
              color: cor.naSuperficieVariante,
              "& > *": { ...tipo.rotuloMedio, letterSpacing: 0 },
            }}
          >
            <th scope="row">Escola</th>
            {colunas.map(({ dia, contagem }) => (
              <td key={dia}>
                {contagem.registrados > 0 ? rotuloTaxa(infrequencia(contagem)) : null}
              </td>
            ))}
          </Box>
        </tbody>
      </Box>
      <Box
        sx={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "6px 16px",
          px: "var(--cartao-padding)",
          py: espaco.md,
          ...tipo.corpoPequeno,
          color: cor.naSuperficieVariante,
          "& > span": { display: "inline-flex", alignItems: "center", gap: "7px" },
        }}
      >
        <span>Faltas em cada chamada</span>
        <span>
          <Box
            component="span"
            aria-hidden="true"
            sx={{
              ...ACIMA_DO_LIMITE,
              minWidth: 22,
              height: 20,
              px: "5px",
              borderRadius: "6px",
              fontWeight: 600,
            }}
          >
            4
          </Box>
          mais de {Math.round(limiares.atencao * 100)}% da turma
        </span>
        <span>
          <Box
            component="span"
            aria-hidden="true"
            sx={{ ...SEM_CHAMADA, width: 22, height: 18, mx: 0, borderRadius: "6px" }}
          />
          sem chamada
        </span>
        {motivos.map((motivo) => (
          <span key={motivo}>{`${motivo} (${diasDoMotivo(motivo)})`}</span>
        ))}
      </Box>
    </Cartao>
  );
}
