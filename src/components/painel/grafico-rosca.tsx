"use client";

// Rosca de distribuição de faltas em MUI X, com legenda acessível e total no centro.
import { useId } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import { TabelaPadrao } from "@/components/layout/tabela-padrao";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { PieChart } from "@mui/x-charts/PieChart";
import { CirculoValor, type TomCirculo } from "@/components/ui/mui/circulo-contagem";
import { ItemLegendaGrafico } from "@/components/ui/mui/item-legenda-grafico";
import { CORES_CATEGORIAS, coresGrafico } from "@/theme/paleta";
import { numeraisTabulares } from "@/theme/tipografia";
import { cor, espaco, tipo } from "@/theme/sistema";

export interface FatiaGrafico {
  /** Identidade da série ou turma, independente do rótulo e da seleção. */
  categoriaId?: string;
  nome: string;
  valor: number;
  detalhe?: string;
  unidadeSingular?: string;
  unidadePlural?: string;
  /** Cor semântica da fatia (F, FJ ou P); sem ela, a fatia usa a sequência do gráfico. */
  cor?: string;
  /** Tom dos valores desta fatia na legenda; sem ele, vale o tom do gráfico. */
  tomValor?: TomCirculo;
}

const TAMANHO_GRAFICO = 176;
const BASE_LEGENDA = "min(100%, 220px)";
const percentual = new Intl.NumberFormat("pt-BR", {
  style: "percent",
  maximumFractionDigits: 1,
});

const TEXTO_OCULTO = {
  position: "absolute",
  width: "1px",
  height: "1px",
  padding: 0,
  margin: "-1px",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
} as const;

function variaveisCategorias(modo: "claro" | "escuro") {
  return Object.fromEntries(
    CORES_CATEGORIAS.map((cores, i) => [`--rosca-categoria-${i}`, cores[modo]]),
  );
}

function indicesDasCategorias(categorias: readonly string[], fatias: FatiaGrafico[]) {
  const ids = new Set(categorias);
  for (const { categoriaId } of fatias) {
    if (categoriaId !== undefined) ids.add(categoriaId);
  }
  return new Map([...ids].sort().map((id, indice) => [id, indice]));
}

/** Tabela da legenda como na referência: cabeçalho sem fundo, linhas arejadas e barra larga. */
const ESTILO_LEGENDA = {
  "& .MuiTableHead-root .MuiTableCell-root": {
    height: "auto",
    pt: 0,
    pb: espaco.md,
    bgcolor: "transparent",
    ...tipo.rotuloMedio,
    color: cor.naSuperficieVariante,
  },
  "& .MuiTableBody-root .MuiTableCell-root": { py: espaco.lg },
} as const;

function LegendaCategorias({
  titulo,
  rotuloCategoria,
  fatias,
  total,
  rotuloValor,
}: {
  titulo: string;
  rotuloCategoria: string;
  fatias: (FatiaGrafico & { cor: string; marcador?: string })[];
  total: number;
  rotuloValor: (fatia: FatiaGrafico) => string;
}) {
  return (
    <Box sx={ESTILO_LEGENDA}>
      {/* A legenda visível fica sob a rosca, como na referência; aqui só nomeia a tabela. */}
      <TabelaPadrao caption={`Legenda de ${titulo}`} legendaOculta compacta>
        <TableHead>
          <TableRow>
            <TableCell>{rotuloCategoria}</TableCell>
            <TableCell sx={{ width: "28%" }}>Proporção</TableCell>
            <TableCell align="right" sx={{ width: "4em" }}>
              Qtd.
            </TableCell>
            <TableCell align="right" sx={{ width: "6em" }}>
              % do total
            </TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {fatias.map((fatia) => (
            <TableRow key={fatia.categoriaId ?? fatia.nome}>
              <TableCell component="th" scope="row">
                <Stack direction="row" spacing={1.5} sx={{ alignItems: "center", minWidth: 0 }}>
                  <Box
                    component="span"
                    aria-hidden="true"
                    style={{ backgroundColor: fatia.cor }}
                    sx={{ width: 12, height: 12, borderRadius: "50%", flexShrink: 0 }}
                  />
                  <Box sx={{ minWidth: 0, ...tipo.tituloMedio, color: cor.naSuperficie }}>
                    {fatia.marcador ? `${fatia.marcador} · ` : ""}
                    {fatia.nome}
                    {fatia.detalhe && (
                      <Typography
                        component="div"
                        sx={{ ...tipo.corpoPequeno, color: cor.naSuperficieVariante }}
                      >
                        {fatia.detalhe}
                      </Typography>
                    )}
                  </Box>
                </Stack>
              </TableCell>
              <TableCell>
                <Box
                  aria-hidden="true"
                  sx={{
                    width: "100%",
                    height: 8,
                    borderRadius: 999,
                    bgcolor: cor.containerAlto,
                    overflow: "hidden",
                  }}
                >
                  <Box
                    sx={{
                      height: "100%",
                      borderRadius: 999,
                      backgroundColor: fatia.cor,
                      width: `${total > 0 ? Math.max(0, Math.min(100, (fatia.valor / total) * 100)) : 0}%`,
                    }}
                  />
                </Box>
              </TableCell>
              <TableCell
                align="right"
                aria-label={rotuloValor(fatia)}
                sx={{ ...numeraisTabulares, ...tipo.tituloMedio, color: cor.naSuperficie }}
              >
                {fatia.valor}
              </TableCell>
              <TableCell
                align="right"
                sx={{ ...numeraisTabulares, ...tipo.monoMedio, color: cor.naSuperficieVariante }}
              >
                {percentual.format(fatia.valor / total)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </TabelaPadrao>
    </Box>
  );
}

interface Props {
  titulo: string;
  fatias: FatiaGrafico[];
  /** Cabeçalho da primeira coluna da legenda, como "Série" ou "Turma". */
  rotuloCategoria?: string;
  /** Cadastro completo deste recorte, inclusive categorias sem faltas. */
  categorias?: readonly string[];
  rotuloTotal?: string;
  unidadeSingular?: string;
  unidadePlural?: string;
  vazio?: string;
  tomValores?: "neutro" | "falta";
}

export default function GraficoRosca({
  titulo,
  fatias,
  rotuloCategoria = "Categoria",
  categorias = [],
  rotuloTotal = "faltas",
  unidadeSingular = "falta",
  unidadePlural = "faltas",
  vazio = "Nenhuma falta registrada",
  tomValores = "neutro",
}: Props) {
  const descricaoId = useId();
  const tema = useTheme();
  const cores = coresGrafico(tema);
  const indices = indicesDasCategorias(categorias, fatias);
  const porCategoria = indices.size > 0;
  const usaMarcadores = indices.size > CORES_CATEGORIAS.length;
  const visiveis = fatias
    .filter((fatia) => fatia.valor > 0)
    .map((fatia, indice) => {
      const indiceCategoria =
        fatia.categoriaId === undefined ? undefined : indices.get(fatia.categoriaId);
      return {
        ...fatia,
        cor:
          fatia.cor ??
          (indiceCategoria === undefined
            ? (cores[indice % cores.length] ?? tema.vars.palette.primary.main)
            : `var(--rosca-categoria-${indiceCategoria % CORES_CATEGORIAS.length})`),
        marcador:
          usaMarcadores && indiceCategoria !== undefined ? String(indiceCategoria + 1) : undefined,
      };
    });
  const marcadores = new Map(visiveis.map((fatia) => [fatia.categoriaId, fatia.marcador]));
  const total = visiveis.reduce((soma, fatia) => soma + fatia.valor, 0);
  const rotuloFatia = (fatia: FatiaGrafico) =>
    `${fatia.valor} ${fatia.valor === 1 ? (fatia.unidadeSingular ?? unidadeSingular) : (fatia.unidadePlural ?? unidadePlural)}`;
  const descricao = `${titulo}: ${visiveis
    .map((fatia) => `${fatia.nome}, ${rotuloFatia(fatia)}`)
    .join("; ")}. Total: ${total} ${rotuloTotal}.`;

  if (total === 0) {
    return (
      <Box
        sx={{
          display: "flex",
          minHeight: 160,
          alignItems: "center",
          justifyContent: "center",
          px: 2,
          py: 2,
          textAlign: "center",
          border: 1,
          borderStyle: "dashed",
          borderColor: "divider",
          borderRadius: 1,
        }}
      >
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          {vazio}
        </Typography>
      </Box>
    );
  }

  return (
    <Stack
      direction="row"
      spacing={2.5}
      useFlexGap
      sx={(theme) => ({
        alignItems: "center",
        justifyContent: "center",
        flexWrap: "wrap",
        minWidth: 0,
        ...(porCategoria && {
          ...variaveisCategorias("claro"),
          ...theme.applyStyles("dark", variaveisCategorias("escuro")),
        }),
      })}
    >
      <Box
        sx={{
          width: `min(100%, max(32%, ${TAMANHO_GRAFICO}px))`,
          flexShrink: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
        }}
      >
        <Box
          role="img"
          tabIndex={0}
          aria-label={titulo}
          aria-describedby={descricaoId}
          data-grafico={titulo}
          sx={{
            position: "relative",
            width: TAMANHO_GRAFICO,
            height: TAMANHO_GRAFICO,
            flexShrink: 0,
          }}
        >
          <PieChart
            series={[
              {
                data: visiveis.map((fatia) => ({
                  id: fatia.categoriaId ?? fatia.nome,
                  value: fatia.valor,
                  label: fatia.nome,
                  color: fatia.cor,
                })),
                innerRadius: "62%",
                outerRadius: "96%",
                paddingAngle: 2,
                ...(usaMarcadores && {
                  arcLabel: (fatia: { id?: string | number }) =>
                    marcadores.get(String(fatia.id)) ?? "",
                  arcLabelMinAngle: 12,
                }),
                valueFormatter: (_valor, contexto) => {
                  const fatia = visiveis[contexto.dataIndex];
                  return fatia ? rotuloFatia(fatia) : "";
                },
              },
            ]}
            width={TAMANHO_GRAFICO}
            height={TAMANHO_GRAFICO}
            margin={{ top: 0, right: 0, bottom: 0, left: 0 }}
            sx={
              usaMarcadores
                ? {
                    "& .MuiPieArcLabel-root": {
                      fill: "background.paper",
                      stroke: "text.primary",
                      strokeWidth: 2,
                      paintOrder: "stroke",
                      fontWeight: 700,
                    },
                  }
                : undefined
            }
            hideLegend
            skipAnimation
            slotProps={{ tooltip: { trigger: "item" } }}
            title={titulo}
            desc={descricao}
          />
          <Box
            aria-hidden="true"
            sx={{
              position: "absolute",
              inset: "24%",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              border: 1,
              borderColor: "divider",
              borderRadius: "50%",
              backgroundColor: "background.paper",
              pointerEvents: "none",
            }}
          >
            <Typography
              component="strong"
              variant="h5"
              sx={{
                fontVariantNumeric: "tabular-nums",
                fontWeight: 600,
                lineHeight: 1,
              }}
            >
              {total}
            </Typography>
            <Typography variant="caption" sx={{ color: "text.secondary" }}>
              {rotuloTotal}
            </Typography>
          </Box>
        </Box>
        {porCategoria && (
          <Typography
            variant="caption"
            sx={{ color: "text.secondary", mt: 1, display: { xs: "none", sm: "block" } }}
          >
            Legenda de {titulo.toLowerCase()}
          </Typography>
        )}
      </Box>
      <Typography id={descricaoId} sx={TEXTO_OCULTO}>
        {descricao}
      </Typography>
      {porCategoria ? (
        <Box sx={{ flex: `1 1 ${BASE_LEGENDA}`, minWidth: 0 }}>
          <LegendaCategorias
            titulo={titulo}
            rotuloCategoria={rotuloCategoria}
            fatias={visiveis}
            total={total}
            rotuloValor={rotuloFatia}
          />
        </Box>
      ) : (
        <Stack
          component="ul"
          spacing={0.75}
          aria-label={`Legenda de ${titulo}`}
          sx={{ minWidth: 0, flex: `1 1 ${BASE_LEGENDA}`, m: 0, p: 0, listStyle: "none" }}
        >
          {visiveis.map((fatia) => (
            <ItemLegendaGrafico
              key={fatia.nome}
              cor={fatia.cor}
              nome={fatia.nome}
              detalhe={fatia.detalhe}
            >
              <CirculoValor
                texto={String(fatia.valor)}
                rotulo={rotuloFatia(fatia)}
                tom={fatia.tomValor ?? tomValores}
              />
              <CirculoValor
                texto={percentual.format(fatia.valor / total)}
                rotulo={`${percentual.format(fatia.valor / total)} do total`}
                tom={fatia.tomValor ?? tomValores}
              />
            </ItemLegendaGrafico>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
