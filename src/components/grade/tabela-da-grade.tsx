"use client";

// Tabela da Grade: um aluno por linha, um dia por coluna e as somas no fim. As marcas saem de
// atributos `data-` para a tabela inteira usar uma folha de estilo só, e não uma por célula.
import { useLayoutEffect, useRef } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import { CORES_DAS_MARCAS } from "@/components/relatorios/cores-das-marcas";
import { rotuloDataCurta, siglaDoDia, type LinhaGrade, type Marca } from "@/domain/frequencia";
import { useArrasteHorizontal } from "@/lib/use-arraste-horizontal";
import { cor, espaco, raio, somenteLeitor, tabular, tipo, veuDoPonteiro } from "@/theme/sistema";

const FIO = `1px solid ${cor.contornoVariante}`;

const ETIQUETA = {
  boxSizing: "border-box",
  display: "grid",
  placeContent: "center",
  width: "calc(100% - 2px)",
  maxWidth: 28,
  height: 24,
  borderRadius: "7px",
  ...tipo.rotuloPequeno,
  letterSpacing: 0,
  fontWeight: 700,
} as const;

/** Desenho de cada marca, igual na célula e na legenda. */
const MARCAS = {
  P: {
    display: "block",
    width: 6,
    height: 6,
    borderRadius: "50%",
    bgcolor: cor.primaria,
    opacity: 0.6,
  },
  F: { ...ETIQUETA, ...CORES_DAS_MARCAS.F },
  FJ: { ...ETIQUETA, ...CORES_DAS_MARCAS.FJ },
  S: {
    ...ETIQUETA,
    height: 30,
    lineHeight: "12px",
    ...CORES_DAS_MARCAS.S,
    "& small": { fontSize: 10, fontWeight: 600 },
  },
} as const;

const LEITURAS: Record<Marca, string> = {
  P: "presente",
  F: "com falta",
  FJ: "com falta justificada",
  S: "presente em parte das aulas",
};

const SOMAS = [
  ["faltas", "F", "Dias com falta sem justificativa no período"],
  ["justificadas", "FJ", "Dias com falta justificada no período"],
  ["parciais", "S", "Dias com presença parcial no período"],
  ["historico", "Histórico", "Faltas (F + FJ) de todo o histórico até hoje"],
] as const;

export interface LinhaDaTabela extends LinhaGrade {
  numero: string;
  /** Turma de hoje, só de quem saiu da turma de origem. */
  turmaAtual?: string;
  /** Aulas perdidas nos dias de presença parcial: `[2, 5]` por dia. */
  parciaisPorDia: Record<string, readonly [faltadas: number, previstas: number] | undefined>;
  historico: number;
}

interface Props {
  legenda: string;
  dias: string[];
  linhas: LinhaDaTabela[];
  hoje: string;
  /** Troca de turma ou de período: a rolagem volta para os dias mais recentes. */
  chave: string;
  /** Fora da tela, a tabela não tem medida para rolar. */
  visivel: boolean;
  onAbrir: (linha: LinhaDaTabela) => void;
}

function leituraDaCelula(linha: LinhaDaTabela, dia: string): string {
  const marca = linha.marcas[dia];
  const parcial = linha.parciaisPorDia[dia];
  return `${linha.aluno.nome} ${marca ? LEITURAS[marca] : "sem frequência"} em ${dia}${
    parcial ? `, ${parcial[0]} de ${parcial[1]} aulas` : ""
  }`;
}

export function TabelaDaGrade({ legenda, dias, linhas, hoje, chave, visivel, onAbrir }: Props) {
  const regiao = useRef<HTMLDivElement>(null);
  const rolada = useRef("");
  const arraste = useArrasteHorizontal();

  // Abre nos últimos dias, com F e FJ na borda direita; S e Histórico ficam a um arraste dali.
  useLayoutEffect(() => {
    const ultima = regiao.current?.querySelector('th[data-resumo="justificadas"]');
    if (!visivel || !regiao.current || !ultima || rolada.current === chave) return;
    rolada.current = chave;
    regiao.current.scrollLeft +=
      ultima.getBoundingClientRect().right - regiao.current.getBoundingClientRect().right;
  }, [chave, visivel]);

  const variosMeses = dias[0]?.slice(0, 7) !== dias.at(-1)?.slice(0, 7);
  const coluna = (dia: string) => ({
    "data-hoje": dia === hoje || undefined,
    "data-futuro": dia > hoje || undefined,
  });
  // No celular, os dias que ainda não chegaram não ocupam coluna.
  const colunas = { xs: dias.filter((dia) => dia <= hoje).length, lg: dias.length };
  const largura = (dia: string, colunasDeDia: number) =>
    `calc(var(--nome) + ${colunasDeDia} * ${dia} + 3 * var(--soma) + var(--historico))`;

  return (
    <Box
      ref={regiao}
      role="region"
      aria-label="Rolagem da Grade de frequência"
      tabIndex={0}
      {...arraste}
      sx={{
        // Os textos ocultos ficam presos à rolagem da tabela, sem alargar a página.
        position: "relative",
        overflowX: "auto",
        overscrollBehaviorX: "contain",
        "&[data-arrastando]": { cursor: "grabbing", userSelect: "none" },
        "&:focus-visible": { outlineOffset: -3 },
      }}
    >
      <Box
        component="table"
        sx={{
          "--nome": { xs: "166px", lg: "210px" },
          "--soma": { xs: "38px", lg: "32px" },
          "--historico": "60px",
          width: "100%",
          // Poucos dias não esticam as colunas; muitos dias rolam em vez de espremer a marca.
          minWidth: { xs: largura("38px", colunas.xs), lg: largura("26px", colunas.lg) },
          maxWidth: { xs: largura("38px", colunas.xs), lg: largura("56px", colunas.lg) },
          tableLayout: "fixed",
          borderSpacing: 0,
          borderCollapse: "separate",
          ...tipo.rotuloGrande,
          letterSpacing: 0,
          ...tabular,
          "& :is(th, td)": {
            height: 38,
            "@media (pointer: coarse)": { height: 44 },
            p: 0,
            borderBottom: FIO,
            textAlign: "center",
          },
          "& tbody tr:last-of-type > *": { borderBottom: 0 },
          "& thead th": {
            height: 52,
            ...tipo.rotuloPequeno,
            letterSpacing: 0,
            fontWeight: 500,
            color: cor.naSuperficieVariante,
          },
          "& [data-hoje], & [data-resumo]": { bgcolor: cor.fundoRealce },
          "& [data-futuro]": { display: { xs: "none", lg: "table-cell" } },
          "& [data-resumo]": { borderLeft: FIO },
          "& thead [data-resumo]": { width: "var(--soma)", ...tipo.rotuloMedio, letterSpacing: 0 },
          "& thead [data-resumo=historico]": { width: "var(--historico)" },
          "& :is(thead th:first-of-type, tbody th)": {
            position: "sticky",
            left: 0,
            zIndex: 1,
            width: "var(--nome)",
            borderRight: FIO,
            bgcolor: cor.fundoCartao,
            textAlign: "left",
          },
          "& thead th:first-of-type": {
            pl: "var(--cartao-padding)",
            ...tipo.corpoPequeno,
            fontWeight: 500,
          },
          "& [data-marca] > span": { mx: "auto" },
          "& [data-marca=P] > span": MARCAS.P,
          "& [data-marca=F] > span": MARCAS.F,
          "& [data-marca=FJ] > span": MARCAS.FJ,
          "& [data-marca=S] > span": MARCAS.S,
          // Sem desenho, o rótulo do dia sem chamada ainda precisa de uma caixa.
          "& [data-marca=''] > span": { display: "block", width: "1px", height: "1px" },
        }}
      >
        <Box component="caption" sx={somenteLeitor}>
          {legenda}
        </Box>
        <thead>
          <tr>
            <th scope="col">Aluno</th>
            {dias.map((dia) => (
              <th key={dia} scope="col" data-dia={dia} {...coluna(dia)}>
                {siglaDoDia(dia)}
                <Box
                  component="span"
                  sx={{
                    display: "grid",
                    placeItems: "center",
                    width: variosMeses ? "auto" : 26,
                    height: 26,
                    mx: "auto",
                    borderRadius: raio.pilula,
                    ...(variosMeses ? tipo.rotuloMedio : tipo.rotuloGrande),
                    letterSpacing: 0,
                    ...(dia > hoje ? { fontWeight: 400 } : { color: cor.naSuperficie }),
                    ...(dia === hoje && { bgcolor: cor.primaria, color: cor.naPrimaria }),
                  }}
                >
                  {variosMeses ? rotuloDataCurta(dia) : Number(dia.slice(8))}
                </Box>
              </th>
            ))}
            {SOMAS.map(([chaveDaSoma, sigla, nome]) => (
              <th
                key={chaveDaSoma}
                scope="col"
                data-resumo={chaveDaSoma}
                title={nome}
                aria-label={chaveDaSoma === "historico" ? undefined : nome}
              >
                {sigla}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {linhas.map((linha) => (
            <tr key={linha.aluno.id}>
              <th
                scope="row"
                aria-label={
                  linha.turmaAtual
                    ? `${linha.aluno.nome} atual ${linha.turmaAtual}`
                    : linha.aluno.nome
                }
              >
                <ButtonBase
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={`Ver faltas de ${linha.aluno.nome} no período`}
                  onClick={() => onAbrir(linha)}
                  sx={{
                    display: "grid",
                    gridTemplateColumns: "23px minmax(0, 1fr)",
                    alignItems: "baseline",
                    alignContent: "center",
                    width: "100%",
                    minHeight: "inherit",
                    height: "100%",
                    pl: "var(--cartao-padding)",
                    pr: espaco.sm,
                    py: "2px",
                    textAlign: "left",
                    ...tipo.corpoMedio,
                    lineHeight: 1.2,
                    fontWeight: 500,
                    overflowWrap: "anywhere",
                    ...veuDoPonteiro,
                    "&:focus-visible": { outlineOffset: -3 },
                  }}
                >
                  <Box
                    component="span"
                    aria-hidden="true"
                    sx={{ ...tipo.monoMedio, fontSize: 12, color: cor.naSuperficieVariante }}
                  >
                    {linha.numero}
                  </Box>
                  <span>
                    <span data-nome-aluno="">{linha.aluno.nome}</span>
                    {linha.turmaAtual && (
                      <Box
                        component="span"
                        sx={{
                          display: "block",
                          ...tipo.corpoPequeno,
                          lineHeight: 1.2,
                          color: cor.naSuperficieVariante,
                        }}
                      >
                        atual {linha.turmaAtual}
                      </Box>
                    )}
                  </span>
                </ButtonBase>
              </th>
              {dias.map((dia) => {
                const marca = linha.marcas[dia];
                const parcial = linha.parciaisPorDia[dia];
                return (
                  <td key={dia} data-marca={marca ?? ""} {...coluna(dia)}>
                    <span role="img" aria-label={leituraDaCelula(linha, dia)}>
                      {marca !== "P" && marca}
                      {parcial && <small>{parcial.join("/")}</small>}
                    </span>
                  </td>
                );
              })}
              {SOMAS.map(([chaveDaSoma]) => (
                <td key={chaveDaSoma} data-resumo={chaveDaSoma}>
                  {linha[chaveDaSoma] || null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </Box>
    </Box>
  );
}

const NA_LEGENDA = { width: 26, height: 21 } as const;

/** Explica as marcas e a coluna Histórico, embaixo da tabela. */
export function LegendaDaGrade() {
  return (
    <Box
      sx={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "6px 16px",
        px: "var(--cartao-padding)",
        py: espaco.md,
        borderTop: FIO,
        ...tipo.corpoPequeno,
        color: cor.naSuperficieVariante,
        "& > span": { display: "inline-flex", alignItems: "center", gap: "7px" },
      }}
    >
      <span>
        <Box component="i" aria-hidden="true" sx={MARCAS.P} />
        presente
      </span>
      <span>
        <Box component="b" sx={{ ...MARCAS.F, ...NA_LEGENDA }}>
          F
        </Box>
        falta
      </span>
      <span>
        <Box component="b" sx={{ ...MARCAS.FJ, ...NA_LEGENDA }}>
          FJ
        </Box>
        falta justificada
      </span>
      <span>
        <Box component="b" sx={{ ...MARCAS.S, width: 26 }}>
          S<small>2/5</small>
        </Box>
        faltou a 2 de 5 aulas
      </span>
      <span>Histórico soma F e FJ desde a primeira chamada</span>
    </Box>
  );
}
