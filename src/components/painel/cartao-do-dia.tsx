"use client";

// Um dia no Painel: infrequência da escola e a situação de cada turma, por série.
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import { BarraMarcas } from "@/components/ui/mui/barra-marcas";
import { Cartao, CartaoCabecalho } from "@/components/ui/mui/cartao";
import { Selo } from "@/components/ui/mui/selo";
import {
  horaNoFuso,
  nomeCurtoDaTurma,
  rotuloDataCurta,
  rotuloDiaSemana,
} from "@/domain/frequencia";
import type { DiaDoPainel, SerieNoPainel, TurmaNoPainel } from "@/domain/painel";
import {
  ausencias,
  infrequencia,
  nivelInfrequencia,
  type ContagemDia,
  type LimiaresInfrequencia,
} from "@/domain/relatorios";
import { comMaiuscula, contar, rotuloTaxa } from "@/domain/texto";
import { cor, espaco, raio, sombraSoNoClaro, tabular, tipo, veuDoPonteiro } from "@/theme/sistema";

const NIVEIS = {
  baixa: { rotulo: "Esperado", tom: "sucesso", tomDaTurma: "neutro" },
  atencao: { rotulo: "Atenção", tom: "atencao", tomDaTurma: "atencao" },
  critica: { rotulo: "Acima do limite", tom: "perigo", tomDaTurma: "perigo" },
} as const;

interface Props {
  leitura: DiaDoPainel;
  diaCorrente: string;
  fuso: string;
  limiares: LimiaresInfrequencia;
  /** Próxima turma de hoje sem chamada, a mesma do cartão do topo. */
  proximaId: string | null;
  onAbrirChamada?: (dia: string, turmaId: string) => void;
}

/** Complemento das faltas: quantas têm justificativa e quem faltou só em parte das aulas. */
function complemento({ justificadas, parciais }: ContagemDia): string {
  return [
    justificadas > 0 && contar(justificadas, "justificada"),
    parciais > 0 && `${parciais} em parte das aulas`,
  ]
    .filter(Boolean)
    .join(", ");
}

function LinhaDaTurma({
  item: { turma, contagem, salva },
  seguinte,
  limiares,
  fuso,
  onAbrir,
}: {
  item: TurmaNoPainel;
  seguinte: boolean;
  limiares: LimiaresInfrequencia;
  fuso: string;
  onAbrir?: () => void;
}) {
  const faltas = ausencias(contagem);
  const taxa = infrequencia(contagem);
  const situacao = !salva
    ? "Sem chamada"
    : faltas > 0
      ? contar(faltas, "falta")
      : contagem.parciais > 0
        ? "Nenhuma falta"
        : "Todos presentes";
  const detalhe = salva
    ? complemento(contagem)
    : [
        seguinte && "A seguir",
        // Quem mudou de turma depois de levar falta conta na série, não nesta chamada.
        faltas > 0 && `${contar(faltas, "falta")} em outra turma`,
      ]
        .filter(Boolean)
        .join(", ");
  return (
    <Box
      component={onAbrir ? ButtonBase : "div"}
      {...(onAbrir && { type: "button", onClick: onAbrir })}
      aria-label={
        onAbrir &&
        `Abrir a chamada de ${turma.rotulo}, ${salva ? `salva às ${horaNoFuso(salva.atualizadoEm, fuso)}, ` : ""}${[situacao, detalhe].filter(Boolean).join(", ").toLowerCase()}`
      }
      sx={{
        position: "relative",
        isolation: "isolate",
        display: "grid",
        gridTemplateColumns: "46px minmax(0, 1fr) auto",
        alignItems: "center",
        columnGap: "26px",
        width: "100%",
        minHeight: 50,
        py: "7px",
        borderRadius: raio.padrao,
        textAlign: "left",
        ...tabular,
        ...(onAbrir && veuDoPonteiro),
        // O fio liga as turmas da série; a primeira e a última param no meio da linha.
        "&::before": {
          content: '""',
          position: "absolute",
          left: 58,
          top: 0,
          bottom: 0,
          width: "1px",
          bgcolor: cor.contornoVariante,
        },
        "&:first-of-type::before": { top: "50%" },
        "&:last-of-type::before": { bottom: "50%" },
        "&::after": {
          content: '""',
          position: "absolute",
          boxSizing: "border-box",
          top: "50%",
          left: 58.5,
          transform: "translate(-50%, -50%)",
          width: seguinte ? 11 : 7,
          height: seguinte ? 11 : 7,
          borderRadius: "50%",
          bgcolor: salva ? cor.primaria : cor.fundoCartao,
          border: salva ? 0 : seguinte ? `2px solid ${cor.primaria}` : `1px solid ${cor.contorno}`,
          boxShadow: `0 0 0 ${seguinte ? 3 : 4}px ${seguinte ? cor.secundariaContainer : cor.fundoCartao}`,
        },
      }}
    >
      <Box component="span" sx={{ ...tipo.rotuloGrande, color: cor.naSuperficieVariante }}>
        {nomeCurtoDaTurma(turma)}
      </Box>
      <Box component="span" sx={{ display: "grid", gap: "2px", minWidth: 0 }}>
        <Box
          component="span"
          sx={{
            ...tipo.tituloMedio,
            ...(!salva && !seguinte && { fontWeight: 500, color: cor.naSuperficieVariante }),
            ...(seguinte && { color: cor.primaria }),
          }}
        >
          {situacao}
        </Box>
        {detalhe && (
          <Box component="span" sx={{ ...tipo.corpoPequeno, color: cor.naSuperficieVariante }}>
            {detalhe}
          </Box>
        )}
      </Box>
      {salva && faltas > 0 && (
        <Selo
          rotulo={rotuloTaxa(taxa)}
          tom={NIVEIS[nivelInfrequencia(taxa, limiares)].tomDaTurma}
        />
      )}
    </Box>
  );
}

function resumoDaSerie(contagem: ContagemDia): string {
  const { registrados } = contagem;
  if (registrados === 0) return "sem chamada";
  const faltas = ausencias(contagem);
  return `${faltas > 0 ? contar(faltas, "falta") : "nenhuma falta"} em ${contar(registrados, "aluno")}`;
}

function BlocoDaSerie({
  item: { serie, contagem, origens },
  children,
}: {
  item: SerieNoPainel;
  children: React.ReactNode;
}) {
  return (
    <Box>
      <Box
        sx={{
          display: "flex",
          justifyContent: "space-between",
          gap: espaco.md,
          pt: "14px",
          pb: espaco.xs,
          ...tipo.corpoMedio,
          ...tabular,
          color: cor.naSuperficieVariante,
        }}
      >
        <Box component="h4" sx={{ fontWeight: 600 }}>
          {serie.nome}
        </Box>
        <span>{resumoDaSerie(contagem)}</span>
      </Box>
      <Box>{children}</Box>
      {origens.length > 0 && contagem.registrados > 0 && (
        <Box
          component="p"
          sx={{ ...tipo.corpoPequeno, color: cor.naSuperficieVariante, pt: espaco.xs }}
        >
          {`Pela turma original: ${origens.map((origem) => `${origem.rotulo}, ${contar(ausencias(origem), "falta")}`).join("; ")}.`}
        </Box>
      )}
    </Box>
  );
}

export function CartaoDoDia({
  leitura: { dia, semChamada, cobertura, contagem, series },
  diaCorrente,
  fuso,
  limiares,
  proximaId,
  onAbrirChamada,
}: Props) {
  const nome = `${comMaiuscula(rotuloDiaSemana(dia))}${dia === diaCorrente ? " (hoje)" : `, ${rotuloDataCurta(dia)}`}`;
  const salvas = cobertura.turmas.length - cobertura.turmasPendentes.length;
  const taxa = infrequencia(contagem);
  const nivel = NIVEIS[nivelInfrequencia(taxa, limiares)];
  return (
    <Cartao component="section" aria-label={nome} sx={{ p: 0, ...sombraSoNoClaro }}>
      <CartaoCabecalho titulo={nome} nivel="h3">
        {!semChamada && (
          <span>
            {salvas} de {contar(cobertura.turmas.length, "turma")}
          </span>
        )}
      </CartaoCabecalho>
      <Box
        role="group"
        aria-label="Resumo do dia"
        sx={{
          display: "grid",
          gap: espaco.sm,
          px: "var(--cartao-padding)",
          py: espaco.md,
          bgcolor: cor.fundoRealce,
          ...tipo.corpoMedio,
          ...tabular,
          fontWeight: 500,
          color: cor.naSuperficieVariante,
        }}
      >
        {semChamada || contagem.registrados === 0 ? (
          <Box component="p" sx={{ ...tipo.tituloMedio, color: cor.naSuperficie }}>
            {semChamada ?? "Nenhuma chamada salva"}
          </Box>
        ) : (
          <>
            <Box
              sx={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "3px 10px",
              }}
            >
              <Box component="p" sx={{ ...tipo.tituloMedio, color: cor.naSuperficie }}>
                {rotuloTaxa(taxa)} de infrequência
              </Box>
              <Selo rotulo={nivel.rotulo} tom={nivel.tom} />
            </Box>
            <BarraMarcas
              semJustificativa={contagem.faltas}
              justificadas={contagem.justificadas}
              presentes={contagem.presentes + contagem.parciais}
            />
            <p>
              {[`${contar(contagem.faltas, "falta")} sem justificativa`, complemento(contagem)]
                .filter(Boolean)
                .join(", ")}
            </p>
          </>
        )}
      </Box>
      {series.length > 0 && (
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: {
              xs: "minmax(0, 1fr)",
              lg: "repeat(auto-fit, minmax(260px, 1fr))",
            },
            columnGap: "36px",
            px: "var(--cartao-padding)",
            pb: espaco.sm,
            borderTop: `1px solid ${cor.contornoVariante}`,
            "& > * + *": {
              mt: { xs: espaco.sm, lg: 0 },
              borderTop: { xs: `1px solid ${cor.contornoVariante}`, lg: 0 },
            },
          }}
        >
          {series.map((item) => (
            <BlocoDaSerie key={item.serie.id} item={item}>
              {item.turmas.map((daTurma) => (
                <LinhaDaTurma
                  key={daTurma.turma.id}
                  item={daTurma}
                  seguinte={dia === diaCorrente && daTurma.turma.id === proximaId}
                  limiares={limiares}
                  fuso={fuso}
                  onAbrir={onAbrirChamada && (() => onAbrirChamada(dia, daTurma.turma.id))}
                />
              ))}
            </BlocoDaSerie>
          ))}
        </Box>
      )}
    </Cartao>
  );
}
