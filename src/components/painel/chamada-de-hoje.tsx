"use client";

// Cartão do topo do Painel: quantas turmas faltam hoje e o atalho para a próxima.
import Box from "@mui/material/Box";
import Skeleton from "@mui/material/Skeleton";
import { AtualizadoDaVisao } from "@/components/ui/mui/atualizado-em";
import { Cartao } from "@/components/ui/mui/cartao";
import { LinhaAtalho } from "@/components/ui/mui/linha-atalho";
import { Selo } from "@/components/ui/mui/selo";
import type { DiaDoPainel } from "@/domain/painel";
import { proximaTurmaPendente, type CoberturaDia } from "@/domain/relatorios";
import { contar } from "@/domain/texto";
import { cor, espaco, sombraSoNoClaro, somenteLeitor, tabular, tipo } from "@/theme/sistema";

interface Props {
  /** Nulo enquanto o dia não foi lido. */
  leitura: DiaDoPainel | null;
  fuso: string;
  onAbrirChamada?: (dia: string, turmaId: string) => void;
}

function tituloDaCobertura({ turmas, turmasPendentes }: CoberturaDia): string {
  if (turmas.length === 0) return "Nenhuma turma com alunos";
  if (turmasPendentes.length === 0) return "Todas as turmas salvas";
  return `${turmasPendentes.length === 1 ? "Falta" : "Faltam"} ${contar(turmasPendentes.length, "turma")}`;
}

/** Turmas salvas sobre o total, em volta do número. */
function Anel({ salvas, total }: { salvas: number; total: number }) {
  const arco = 2 * Math.PI * 32;
  return (
    <Box
      role="img"
      aria-label={`${salvas} de ${contar(total, "turma")} com chamada salva`}
      sx={{
        position: "relative",
        display: "grid",
        placeContent: "center",
        justifyItems: "center",
        gap: "1px",
        flex: "none",
        width: 72,
        height: 72,
        color: cor.primaria,
        "& svg": { position: "absolute", inset: 0, transform: "rotate(-90deg)" },
      }}
    >
      <svg viewBox="0 0 72 72" fill="none" stroke="currentColor" strokeWidth="4">
        <circle cx="36" cy="36" r="32" opacity="0.16" />
        <circle
          cx="36"
          cy="36"
          r="32"
          strokeLinecap="round"
          strokeDasharray={`${(salvas / total) * arco} ${arco}`}
          // Sem nenhuma turma salva, a ponta redonda deixaria um ponto no topo.
          visibility={salvas === 0 ? "hidden" : undefined}
        />
      </svg>
      <Box
        component="span"
        sx={{ ...tipo.mancheteMedia, ...tabular, fontWeight: 700, lineHeight: 1 }}
      >
        {salvas}
      </Box>
      <Box
        component="span"
        sx={{ ...tipo.rotuloPequeno, ...tabular, fontWeight: 500, lineHeight: 1 }}
      >
        de {total}
      </Box>
    </Box>
  );
}

export function ChamadaDeHoje({ leitura, fuso, onAbrirChamada }: Props) {
  const cobertura = leitura?.cobertura;
  const proxima = cobertura && onAbrirChamada ? proximaTurmaPendente(cobertura) : null;
  const total = cobertura?.turmas.length ?? 0;
  return (
    <Cartao
      component="section"
      aria-label="Chamada de hoje"
      aria-busy={!leitura}
      sx={{ p: 0, ...sombraSoNoClaro }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: espaco.md,
          px: "var(--cartao-padding)",
          py: { xs: espaco.lg, lg: "20px" },
        }}
      >
        <Box
          sx={{
            display: "grid",
            justifyItems: "start",
            gap: "6px",
            minWidth: 0,
            ...tipo.corpoMedio,
            ...tabular,
            fontWeight: 500,
            color: cor.naSuperficieVariante,
          }}
        >
          <Box
            component="h2"
            sx={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              pl: espaco.xs,
              ...tipo.corpoPequeno,
              fontWeight: 500,
              color: cor.primaria,
              "&::before": {
                content: '""',
                width: 7,
                height: 7,
                borderRadius: "50%",
                bgcolor: "currentColor",
                boxShadow: `0 0 0 4px ${cor.secundariaContainer}`,
              },
            }}
          >
            Chamada de hoje
          </Box>
          {leitura && cobertura ? (
            <>
              <Box component="p" sx={{ ...tipo.mancheteMedia, color: cor.naSuperficie }}>
                {leitura.semChamada ?? tituloDaCobertura(cobertura)}
              </Box>
              <p>
                {leitura.semChamada
                  ? "Sem chamada hoje"
                  : `${cobertura.registrados} de ${contar(cobertura.esperados, "aluno")} com chamada`}
              </p>
            </>
          ) : (
            <>
              <Skeleton variant="rounded" width={200} height={28} />
              <Skeleton variant="rounded" width={180} height={20} />
              <Box component="span" role="status" sx={somenteLeitor}>
                Carregando a chamada de hoje...
              </Box>
            </>
          )}
          <AtualizadoDaVisao fuso={fuso} sx={{ ...tipo.corpoMedio, fontWeight: 500, gap: "7px" }} />
        </Box>
        {leitura ? (
          total > 0 && (
            <Anel salvas={total - leitura.cobertura.turmasPendentes.length} total={total} />
          )
        ) : (
          <Skeleton variant="circular" width={72} height={72} sx={{ flex: "none" }} />
        )}
      </Box>
      {leitura && proxima && (
        <LinhaAtalho
          fundoDaSeta={cor.fundoSobreTom}
          onClick={() => onAbrirChamada?.(leitura.dia, proxima.id)}
          sx={{
            py: espaco.md,
            borderTop: `1px solid ${cor.contornoVariante}`,
            bgcolor: cor.fundoRealce,
          }}
        >
          <Box
            component="span"
            sx={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: "4px 10px",
              ...tipo.corpoPequeno,
              color: cor.naSuperficieVariante,
            }}
          >
            A seguir
            <Box component="strong" sx={{ ...tipo.tituloGrande, color: cor.naSuperficie }}>
              {proxima.rotulo}
            </Box>
            <Box component="span" sx={{ flexBasis: "100%" }} />
            {contar(
              cobertura?.turmas.find((item) => item.turma.id === proxima.id)?.esperados ?? 0,
              "aluno",
            )}
            <Selo rotulo="Sem chamada" sx={{ bgcolor: cor.fundoSobreTom }} />
          </Box>
        </LinhaAtalho>
      )}
    </Cartao>
  );
}
