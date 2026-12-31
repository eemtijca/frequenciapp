"use client";

// Painel: a chamada de hoje, as pendências e a semana, por dia ou em um quadro de turmas.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Skeleton from "@mui/material/Skeleton";
import { useAtualizacaoTela } from "@/components/atualizacao/contexto-atualizacao";
import { VistaResumoSemana } from "@/components/chamada/resumo-semana";
import { useLeituraDaVisao } from "@/components/layout/quadro-das-visoes";
import { CartaoDoDia } from "@/components/painel/cartao-do-dia";
import { ChamadaDeHoje } from "@/components/painel/chamada-de-hoje";
import { QuadroDaSemana } from "@/components/painel/quadro-da-semana";
import VistaPeriodo from "@/components/painel/vista-periodo";
import { Alerta } from "@/components/ui/mui/alerta";
import { Cartao } from "@/components/ui/mui/cartao";
import { FaixaBlocos } from "@/components/ui/mui/faixa-blocos";
import { LinhaAtalho } from "@/components/ui/mui/linha-atalho";
import { ESTILO_TRILHO, estiloOpcaoDoTrilho } from "@/components/ui/mui/trilho";
import { SeletorDoDia } from "@/components/ui/navegacao-periodo";
import {
  diaDaSemanaIso,
  ehDomingo,
  rotuloDataCurta,
  rotuloDataPorExtenso,
  rotuloDiaPorExtenso,
  rotuloDiaSemana,
  semanaDeChamada,
  siglaDoDia,
  type Aluno,
  type Configuracoes,
  type Frequencia,
  type Serie,
  type Turma,
} from "@/domain/frequencia";
import { lerDiaDoPainel } from "@/domain/painel";
import { desistenciasNoDia, limiaresDoPainel, proximaTurmaPendente } from "@/domain/relatorios";
import { comMaiuscula, contar } from "@/domain/texto";
import { useNavegacaoDoDia } from "@/lib/navegacao-do-dia";
import { useFrequencias } from "@/lib/use-frequencias";
import { usePendenciasSeduc } from "@/lib/use-pendencias-seduc";
import { cor, espaco, sombraSoNoClaro, somenteLeitor, tabular, tipo } from "@/theme/sistema";

interface Props {
  ativo: boolean;
  diaCorrente: string;
  fuso: string;
  mes: string;
  series: Serie[];
  turmas: Turma[];
  alunos: Aluno[];
  /** Chamadas de `mes`; nulo até a primeira leitura dele. */
  frequencias: Frequencia[] | null;
  configuracoes: Configuracoes;
  podeOperar: boolean;
  onRecarregar: (mes: string) => Promise<void>;
  onRecarregarConfiguracoes: () => Promise<void>;
  onAbrirChamada?: (dia: string, turmaId: string) => void;
  onAbrirPendencias?: (dia: string) => void;
  onAbrirAlunos?: () => void;
}

const MODOS = [
  ["dia", "Dia"],
  ["semana", "Semana"],
] as const;

export default function VistaPainel({
  ativo,
  diaCorrente,
  fuso,
  mes,
  series,
  turmas,
  alunos,
  frequencias,
  configuracoes,
  podeOperar,
  onRecarregar,
  onRecarregarConfiguracoes,
  onAbrirChamada,
  onAbrirPendencias,
  onAbrirAlunos,
}: Props) {
  // No domingo, o Painel abre no resumo da semana encerrada.
  const nav = useNavegacaoDoDia({ diaCorrente, max: diaCorrente, domingoComoResumo: true });
  const { dia, domingo } = nav;
  const [modo, setModo] = useState<"dia" | "semana">("dia");
  const modoVisivel = nav.resumo ? "semana" : modo;
  const [calendarioAberto, setCalendarioAberto] = useState(false);
  const [versao, setVersao] = useState(0);
  const semana = useMemo(() => semanaDeChamada(domingo ?? dia), [domingo, dia]);

  // O Painel se atualiza sozinho: a cada minuto e ao voltar para a aba do navegador.
  const emAtualizacao = useRef(false);
  const atualizar = useCallback(async () => {
    if (emAtualizacao.current) return;
    emAtualizacao.current = true;
    try {
      await Promise.allSettled([
        onRecarregarConfiguracoes(),
        // Os Relatórios e a folha Mais usam o mesmo mês.
        ...(diaCorrente.startsWith(mes) ? [onRecarregar(mes)] : []),
      ]);
    } finally {
      setVersao((valor) => valor + 1);
      emAtualizacao.current = false;
    }
  }, [diaCorrente, mes, onRecarregar, onRecarregarConfiguracoes]);
  const marcarLeitura = useAtualizacaoTela("painel", atualizar);

  useEffect(() => {
    if (!ativo || calendarioAberto) return;
    const quandoVisivel = () => {
      if (document.visibilityState === "visible" && navigator.onLine) void atualizar();
    };
    const intervalo = window.setInterval(quandoVisivel, 60_000);
    document.addEventListener("visibilitychange", quandoVisivel);
    return () => {
      window.clearInterval(intervalo);
      document.removeEventListener("visibilitychange", quandoVisivel);
    };
  }, [ativo, calendarioAberto, atualizar]);

  const consultas = [`de=${semana[0]}&ate=${semana.at(-1)}`];
  // O cartão do topo é sempre de hoje, que pode estar fora da semana aberta.
  if (!semana.includes(diaCorrente) && !ehDomingo(diaCorrente)) {
    consultas.push(`dia=${diaCorrente}`);
  }
  const {
    frequencias: daSemana,
    carregando,
    falha,
  } = useFrequencias({ ativo, consultas, versao, aoLer: marcarLeitura });
  const ler = useCallback(
    (alvo: string) => {
      // O mês que o aplicativo já leu responde enquanto a semana não chega.
      const lidas = daSemana ?? (alvo.startsWith(mes) ? frequencias : null);
      return lidas && lerDiaDoPainel({ series, turmas, alunos, configuracoes }, alvo, lidas);
    },
    [daSemana, mes, frequencias, series, turmas, alunos, configuracoes],
  );
  const hoje = useMemo(() => ler(diaCorrente), [ler, diaCorrente]);
  // O sábado só ocupa lugar quando tem aula, tem chamada ou é o dia em foco.
  const dias = useMemo(
    () =>
      semana.flatMap((alvo) => {
        const leitura = ler(alvo);
        const comum = diaDaSemanaIso(alvo) < 6 || alvo === dia || alvo === diaCorrente;
        return leitura && (comum || !leitura.semChamada) ? leitura : [];
      }),
    [semana, ler, dia, diaCorrente],
  );
  const doDia = dias.find((leitura) => leitura.dia === dia);
  const proxima = hoje && proximaTurmaPendente(hoje.cobertura);
  const limiares = limiaresDoPainel(configuracoes);
  const semDados = dias.length === 0;
  useLeituraDaVisao(ativo && semDados && !falha);

  const pendencias = usePendenciasSeduc({
    ativo: ativo && podeOperar && !nav.resumo,
    dia,
    versao,
  });
  const desistencias = useMemo(
    () => desistenciasNoDia(series, turmas, alunos, dia),
    [series, turmas, alunos, dia],
  );
  const turmasComDesistente = desistencias.series
    .flatMap((serie) => serie.turmas)
    .filter((turma) => turma.quantidade > 0)
    .map(({ rotulo, quantidade }) => (quantidade > 1 ? `${rotulo} (${quantidade})` : rotulo));
  const temLateral = pendencias > 0 || desistencias.total > 0;

  function escolherModo(proximo: "dia" | "semana") {
    setModo(proximo);
    // Do resumo de domingo, volta para o último dia da mesma semana.
    if (proximo === "dia" && nav.resumo) nav.escolherDia(dias.at(-1)?.dia ?? dia);
  }

  return (
    <Box
      component="section"
      aria-label="Painel de frequência"
      aria-busy={carregando}
      sx={{
        display: "grid",
        gridTemplateColumns: {
          xs: "minmax(0, 1fr)",
          lg: "minmax(0, 1.25fr) minmax(0, 1fr)",
        },
        // Os desistentes vêm no fim da página no celular e sobem para o vão ao lado no computador.
        gridAutoFlow: "dense",
        alignItems: "start",
        gap: { xs: "14px", lg: "18px" },
        pb: espaco.xl,
        "& > *": { gridColumn: "1 / -1", minWidth: 0 },
        "& > [data-principal]": { gridColumn: { lg: "1" }, gridRow: { lg: "span 2" } },
        "& > [data-lateral]": { gridColumn: { lg: "2" } },
      }}
    >
      <Box
        sx={{
          display: "flex",
          flexDirection: { xs: "column", lg: "row" },
          alignItems: { lg: "baseline" },
          columnGap: "10px",
        }}
      >
        <Box component="h2" sx={tipo.mancheteMedia}>
          {comMaiuscula(rotuloDiaSemana(diaCorrente))}
        </Box>
        <Box component="p" sx={{ ...tipo.corpoMedio, color: cor.naSuperficieVariante }}>
          {rotuloDataPorExtenso(diaCorrente)}
        </Box>
      </Box>

      {falha && (
        <Alerta
          severity={
            falha.variante === "offline" || falha.variante === "indisponivel" ? "warning" : "error"
          }
          titulo={
            falha.variante === "offline" ? "Sem conexão" : "Não foi possível carregar o Painel"
          }
        >
          {falha.mensagem}
        </Alerta>
      )}

      {(hoje || !falha) && (
        <Box data-principal={temLateral || undefined}>
          <ChamadaDeHoje leitura={hoje} fuso={fuso} onAbrirChamada={onAbrirChamada} />
        </Box>
      )}

      {pendencias > 0 && (
        <Cartao
          component="section"
          aria-label="Pendências"
          data-lateral
          sx={{
            p: 0,
            ...sombraSoNoClaro,
            bgcolor: { xs: "#F9F5DF", lg: cor.fundoCartao },
            '[data-mui-color-scheme="dark"] &': {
              boxShadow: "none",
              bgcolor: { xs: cor.container, lg: cor.fundoCartao },
            },
          }}
        >
          <Box
            component="h2"
            sx={{ ...tipo.tituloMedio, px: "var(--cartao-padding)", pt: "13px", pb: "9px" }}
          >
            Pendências
          </Box>
          <LinhaAtalho
            fundoDaSeta={{ xs: cor.fundoSobreTom, lg: cor.fundoNeutro }}
            onClick={onAbrirPendencias && (() => onAbrirPendencias(dia))}
            detalhe={`Chamada Parcial${dia === diaCorrente ? "" : ` de ${rotuloDataCurta(dia)}`}`}
            sx={{ borderTop: `1px solid ${cor.contornoVariante}` }}
          >
            {contar(pendencias, "registro")} para enviar à Seduc
          </LinhaAtalho>
        </Cartao>
      )}

      <Box sx={{ display: "flex", flexDirection: "column", gap: { xs: "14px", lg: "18px" } }}>
        <Box
          sx={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: espaco.sm,
          }}
        >
          <Box sx={{ minWidth: 0 }}>
            <Box component="h2" sx={tipo.mancheteMedia}>
              A semana
            </Box>
            {semana[0] !== semanaDeChamada(diaCorrente)[0] && (
              <Box
                component="p"
                sx={{ ...tipo.corpoPequeno, ...tabular, color: cor.naSuperficieVariante }}
              >
                {rotuloDataCurta(semana[0] ?? dia)} a {rotuloDataCurta(semana.at(-1) ?? dia)}
              </Box>
            )}
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: espaco.sm, ml: "auto" }}>
            <SeletorDoDia
              id="dia-painel"
              soIcone
              nav={nav}
              max={diaCorrente}
              rotuloAcessivel="Escolher outro dia"
              onAbertoChange={setCalendarioAberto}
            />
            <Box
              role="group"
              aria-label="Ver por dia ou por semana"
              sx={{ ...ESTILO_TRILHO, width: 164 }}
            >
              {MODOS.map(([valor, rotulo]) => (
                <ButtonBase
                  key={valor}
                  type="button"
                  aria-pressed={valor === modoVisivel}
                  onClick={() => escolherModo(valor)}
                  sx={estiloOpcaoDoTrilho(valor === modoVisivel)}
                >
                  {rotulo}
                </ButtonBase>
              ))}
            </Box>
          </Box>
        </Box>

        {semDados ? (
          !falha && (
            <>
              <Skeleton variant="rounded" height={320} />
              <Box component="span" role="status" sx={somenteLeitor}>
                Carregando a semana...
              </Box>
            </>
          )
        ) : modoVisivel === "semana" ? (
          <QuadroDaSemana
            dias={dias}
            turmas={turmas}
            diaCorrente={diaCorrente}
            limiares={limiares}
          />
        ) : doDia ? (
          <>
            <FaixaBlocos
              rotulo="Dia da semana"
              blocos={dias.map((leitura) => ({
                valor: leitura.dia,
                rotulo: siglaDoDia(leitura.dia),
                numero: Number(leitura.dia.slice(8)),
                nome: [
                  rotuloDiaPorExtenso(leitura.dia),
                  leitura.dia === diaCorrente && "hoje",
                  leitura.semChamada?.toLowerCase(),
                ]
                  .filter(Boolean)
                  .join(", "),
                atual: leitura.dia === diaCorrente,
                disabled: leitura.dia > diaCorrente,
              }))}
              valor={dia}
              onValor={nav.escolherDia}
              sx={{
                border: `1px solid ${cor.contornoVariante}`,
                bgcolor: cor.fundoCartao,
                ...sombraSoNoClaro,
              }}
            />
            <CartaoDoDia
              leitura={doDia}
              diaCorrente={diaCorrente}
              fuso={fuso}
              limiares={limiares}
              proximaId={proxima?.id ?? null}
              onAbrirChamada={onAbrirChamada}
            />
          </>
        ) : null}

        {nav.resumo && nav.semana && (
          <VistaResumoSemana
            turmas={turmas}
            alunos={alunos}
            dias={nav.semana}
            domingo={domingo}
            feriados={configuracoes.feriados}
            periodosLetivos={configuracoes.periodosLetivos}
            configuracoes={configuracoes}
            mostrarSaidas={configuracoes.saidaAntecipada && podeOperar}
            podeOperar={podeOperar}
            versao={versao}
            contexto="painel"
            ativo={ativo}
            // O Painel já relê a cada minuto, e o resumo acompanha pela versão.
            pausado
            viewId="painel"
            fuso={fuso}
            onAbrirDia={nav.escolherDia}
          />
        )}
      </Box>

      {desistencias.total > 0 && (
        <Cartao
          component="section"
          aria-label="Desistentes"
          data-lateral
          sx={{ p: 0, ...sombraSoNoClaro }}
        >
          <LinhaAtalho onClick={onAbrirAlunos} detalhe={turmasComDesistente.join(", ")}>
            {contar(desistencias.total, "desistente")} até{" "}
            {dia === diaCorrente ? "hoje" : rotuloDataCurta(dia)}
          </LinhaAtalho>
        </Cartao>
      )}

      <VistaPeriodo diaCorrente={diaCorrente} series={series} turmas={turmas} alunos={alunos} />
    </Box>
  );
}
