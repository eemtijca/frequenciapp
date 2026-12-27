"use client";

// Área de planejamento da escola. Preparar, revisar e salvar não altera os horários da Chamada.
import { useEffect, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { useAtualizacaoTela } from "@/components/atualizacao/contexto-atualizacao";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Abas, type ItemAba } from "@/components/ui/mui/abas";
import { Alerta } from "@/components/ui/mui/alerta";
import { AtualizadoDaVisao } from "@/components/ui/mui/atualizado-em";
import { Botao } from "@/components/ui/mui/botao";
import { Cartao } from "@/components/ui/mui/cartao";
import { DialogoConfirmacao } from "@/components/ui/mui/dialogo-confirmacao";
import { Selo } from "@/components/ui/mui/selo";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { rotuloData, type Turma } from "@/domain/frequencia";
import { ajustarPlano } from "@/domain/gerador-horarios/edicao";
import {
  gradeParaCsv,
  problemaCargaSemanal,
  problemaNasTurmas,
  problemaParaPublicar,
  totalDeAulas,
  type PlanoSemanal,
  type RascunhoSemanal,
} from "@/domain/gerador-horarios/plano";
import { ErroApi } from "@/lib/api-cliente";
import { useAvisosDaSessao } from "@/lib/avisos";
import DialogoDownload from "@/components/conta/dialogo-download";
import { calcularGrade } from "@/lib/geracao-horarios";
import { useAcaoUnica } from "@/lib/use-acao-unica";
import { Cargas } from "./cargas";
import { DialogoPublicacao } from "./dialogo-publicacao";
import { quantidade, type EditorPlano } from "./elementos";
import { Grade } from "./grade";
import { Professores } from "./professores";
import { Semana } from "./semana";
import { usePlanejamento, type OpcoesLeitura } from "./use-planejamento";

type Aba = "gerador-semana" | "gerador-professores" | "gerador-cargas" | "gerador-grade";
interface Props extends OpcoesLeitura {
  turmas: Turma[];
  diaCorrente: string;
  fuso: string;
  ehAdmin: boolean;
  onMudanca: () => Promise<void>;
}

function bloqueios(plano: PlanoSemanal) {
  return plano.professores.reduce((soma, p) => soma + p.indisponiveis.length, 0);
}

export default function VistaGeradorHorarios(props: Props) {
  const { turmas, ehAdmin, diaCorrente, fuso, onMudanca } = props;
  const leitura = usePlanejamento(props);
  const { base, plano, pendente, conflito } = leitura;
  const { avisarSucesso, avisarErro, avisarInfo } = useAvisosDaSessao();
  const [abaEscolhida, setAba] = useState<Aba | null>(null);
  const [mensagem, setMensagem] = useState("");
  const [descarte, setDescarte] = useState(false);
  const [download, setDownload] = useState(false);
  const [publicando, setPublicando] = useState(false);
  const [ajuste, setAjuste] = useState<{ novo: PlanoSemanal; descricao: string } | null>(null);
  const tentativa = useRef<AbortController | null>(null);
  useEffect(() => () => tentativa.current?.abort(), []);

  function editar(novo: PlanoSemanal) {
    setMensagem("");
    leitura.editar(novo);
  }

  const geracao = useAcaoUnica(async () => {
    if (!plano) return;
    setMensagem("");
    const controle = new AbortController();
    tentativa.current = controle;
    try {
      const resultado = await calcularGrade(
        {
          plano,
          rotulos: Object.fromEntries(turmas.map((t) => [t.id, t.rotulo])),
          semente: crypto.getRandomValues(new Uint32Array(1))[0] ?? 1,
        },
        controle.signal,
      );
      if (!resultado) return;
      if (resultado.situacao !== "gerada") {
        setMensagem(resultado.motivo);
        return;
      }
      editar({ ...plano, aulas: resultado.aulas });
      setAba("gerador-grade");
      avisarSucesso("Grade gerada.", "Confira a distribuição por turma e por professor.");
    } catch {
      setMensagem(
        "O cálculo foi interrompido. Recarregue o aplicativo depois de salvar o rascunho.",
      );
    } finally {
      tentativa.current = null;
    }
  });

  useAtualizacaoTela("gerador-horarios", async () => {
    if (geracao.executando)
      throw new ErroApi("Aguarde ou cancele o cálculo antes de atualizar.", 409);
    if (pendente || leitura.salvando)
      throw new ErroApi("Salve ou descarte as alterações antes de atualizar.", 409);
    await Promise.all([leitura.recarregar(), onMudanca()]);
  });

  const recarregar = async () => {
    setDescarte(false);
    try {
      await Promise.all([leitura.recarregar(), onMudanca()]);
      setMensagem("");
    } catch (excecao) {
      avisarErro(excecao, { contexto: "Não foi possível atualizar o planejamento." });
    }
  };
  const cabecalho = (
    <CabecalhoPagina
      titulo="Gerador de horários"
      compacto
      acoes={<AtualizadoDaVisao fuso={fuso} />}
    />
  );
  if (!plano || !base)
    return (
      <Stack sx={{ gap: 2 }}>
        {cabecalho}
        {leitura.erro && !leitura.lendo ? (
          <Alerta
            severity="error"
            acao={
              <Botao variante="texto" onClick={() => void recarregar()}>
                Tentar de novo
              </Botao>
            }
          >
            {leitura.erro}
          </Alerta>
        ) : (
          <Typography role="status">Abrindo o planejamento...</Typography>
        )}
      </Stack>
    );

  const aba = abaEscolhida ?? (plano.aulas.length > 0 ? "gerador-grade" : "gerador-semana");
  const total = totalDeAulas(plano.cargas);
  const numeroTurmas = new Set(plano.cargas.map((c) => c.turmaId)).size;
  const publicada = !pendente && base.ultimaPublicacao?.revisao === base.revisao;
  const problemaTurmas = problemaNasTurmas(plano, turmas);
  const problema = problemaTurmas ?? problemaCargaSemanal(plano);
  const completa = !problemaTurmas && !problemaParaPublicar(plano);
  const ocupado = geracao.executando || leitura.lendo || leitura.salvando;
  const editor: EditorPlano = {
    plano,
    onAjustar: (alteracoes, remocao) => {
      const resultado = ajustarPlano(plano, alteracoes);
      if (!resultado.plano) return resultado.erro;
      const novo = resultado.plano;
      const retiradas = plano.aulas.length - novo.aulas.length;
      const fixas =
        plano.aulas.filter((a) => a.fixa).length - novo.aulas.filter((a) => a.fixa).length;
      const cargas = plano.cargas.length - novo.cargas.length;
      const indisponiveis =
        alteracoes.dias || alteracoes.tempos ? bloqueios(plano) - bloqueios(novo) : 0;
      const efeitos = [
        cargas > 0 && quantidade(cargas, "carga", "cargas"),
        retiradas > 0 && quantidade(retiradas, "aula da grade", "aulas da grade"),
        fixas > 0 && `incluindo ${quantidade(fixas, "aula fixa", "aulas fixas")}`,
        indisponiveis > 0 && quantidade(indisponiveis, "bloqueio", "bloqueios"),
      ].filter(Boolean);
      if (remocao || efeitos.length) {
        const texto = remocao ? `Remover ${remocao}?` : "Aplicar a alteração?";
        setAjuste({
          novo,
          descricao: `${texto} ${efeitos.length ? `O rascunho perderá ${efeitos.join(", ")}. ` : ""}A grade publicada continua como está.`,
        });
      } else editar(novo);
      return null;
    },
  };

  function aoPublicar(salvo: RascunhoSemanal) {
    leitura.aceitar(salvo);
    setPublicando(false);
    avisarSucesso(
      "Grade publicada.",
      salvo.ultimaPublicacao
        ? `Vigência a partir de ${rotuloData(salvo.ultimaPublicacao.inicio)}.`
        : undefined,
    );
    void onMudanca().catch((excecao) =>
      avisarErro(excecao, {
        contexto: "Grade publicada. Atualize a tela para consultar os horários.",
      }),
    );
  }

  const itens: ItemAba<Aba>[] = [
    {
      valor: "gerador-semana",
      rotulo: "Semana",
      conteudo: <Semana {...editor} onContinuar={() => setAba("gerador-professores")} />,
    },
    {
      valor: "gerador-professores",
      rotulo: "Professores",
      rotuloCurto: "Prof.",
      conteudo: (
        <Professores
          {...editor}
          ehAdmin={ehAdmin}
          onFalha={leitura.tratarFalha}
          onContinuar={() => setAba("gerador-cargas")}
        />
      ),
    },
    {
      valor: "gerador-cargas",
      rotulo: "Cargas",
      conteudo: (
        <Cargas
          {...editor}
          turmas={turmas}
          onProfessores={() => setAba("gerador-professores")}
          onGrade={() => setAba("gerador-grade")}
        />
      ),
    },
    {
      valor: "gerador-grade",
      rotulo: "Grade",
      conteudo: (
        <Stack sx={{ gap: 2 }}>
          <Grade
            plano={plano}
            turmas={turmas}
            onEditar={editar}
            onCargas={() => setAba("gerador-cargas")}
          />
          {plano.aulas.length > 0 && (
            <>
              <Stack
                direction={{ xs: "column", sm: "row" }}
                sx={{ gap: 1, justifyContent: "flex-end", flexWrap: "wrap" }}
              >
                <Botao
                  variante="contorno"
                  icone={<Simbolo nome="download" tamanho={20} />}
                  disabled={Boolean(problemaTurmas)}
                  onClick={() => setDownload(true)}
                >
                  Baixar CSV
                </Botao>
                {ehAdmin && !publicada && (
                  <Botao
                    variante="principal"
                    disabled={!completa || pendente || conflito}
                    onClick={() => setPublicando(true)}
                    icone={<Simbolo nome="publish" tamanho={20} />}
                  >
                    Publicar grade
                  </Botao>
                )}
              </Stack>
              <Typography variant="body2" color="text.secondary">
                {publicada
                  ? "Esta versão já foi publicada."
                  : !ehAdmin
                    ? "Somente a administração publica os horários na Chamada."
                    : !completa
                      ? "Distribua todas as aulas antes de publicar."
                      : pendente
                        ? "Salve o rascunho para publicar a grade."
                        : "A publicação exige conferir as alterações por turma."}
              </Typography>
            </>
          )}
        </Stack>
      ),
    },
  ];
  return (
    <Stack sx={{ gap: 2, minWidth: 0 }}>
      {cabecalho}
      <Cartao sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <Stack
          direction={{ xs: "column", md: "row" }}
          sx={{ gap: 2, justifyContent: "space-between", alignItems: { md: "center" } }}
        >
          <Box>
            <Stack direction="row" sx={{ gap: 1, alignItems: "center", flexWrap: "wrap" }}>
              <Selo tom={pendente ? "atencao" : publicada ? "sucesso" : "informacao"}>
                {pendente
                  ? "Alterações não salvas"
                  : publicada
                    ? "Grade publicada"
                    : base.revisao
                      ? "Rascunho salvo"
                      : "Novo planejamento"}
              </Selo>
              {base.ultimaPublicacao && (
                <Typography variant="caption" color="text.secondary">
                  Última publicação para {rotuloData(base.ultimaPublicacao.inicio)}
                </Typography>
              )}
            </Stack>
            <Typography variant="body2" sx={{ mt: 1 }} aria-live="polite">
              {total > 0
                ? `${quantidade(numeroTurmas, "turma", "turmas")} · ${quantidade(plano.professores.length, "professor", "professores")} · ${plano.aulas.length} de ${quantidade(total, "aula", "aulas")}`
                : plano.professores.length
                  ? "Defina quantas aulas cada professor dará por turma."
                  : "Confira a semana e adicione os professores para começar."}
            </Typography>
          </Box>
          {(pendente || total > 0) && (
            <Stack direction="row" sx={{ gap: 1, alignItems: "center", flexWrap: "wrap" }}>
              {pendente && (
                <Botao
                  variante="texto"
                  tamanho="pequeno"
                  disabled={ocupado}
                  onClick={() => setDescarte(true)}
                >
                  Descartar
                </Botao>
              )}
              {pendente && (
                <Botao
                  variante="contorno"
                  icone={<Simbolo nome="save" tamanho={20} />}
                  disabled={ocupado || conflito || Boolean(problemaTurmas)}
                  carregando={leitura.salvando}
                  onClick={() => void leitura.salvar()}
                >
                  Salvar rascunho
                </Botao>
              )}
              {total > 0 &&
                (geracao.executando ? (
                  <Botao
                    variante="contorno"
                    onClick={() => {
                      tentativa.current?.abort();
                      avisarInfo("Cálculo cancelado.");
                    }}
                  >
                    Cancelar cálculo
                  </Botao>
                ) : (
                  <Botao
                    variante="principal"
                    icone={<Simbolo nome="auto_awesome" tamanho={20} />}
                    disabled={ocupado || Boolean(problema)}
                    onClick={() => void geracao.executar()}
                  >
                    {plano.aulas.length ? "Recalcular" : "Gerar grade"}
                  </Botao>
                ))}
            </Stack>
          )}
        </Stack>
        {geracao.executando && (
          <Typography role="status">Distribuindo aulas e conferindo restrições...</Typography>
        )}
        {leitura.erro && <Alerta severity="error">{leitura.erro}</Alerta>}
        {conflito && (
          <Alerta
            severity="warning"
            acao={
              <Botao
                variante="texto"
                disabled={ocupado}
                onClick={() => (pendente ? setDescarte(true) : void recarregar())}
              >
                Recarregar
              </Botao>
            }
          >
            Outra pessoa atualizou o rascunho. Confira a versão salva antes de continuar.
          </Alerta>
        )}
        {(problema || mensagem) && (
          <Alerta severity="warning" titulo="Confira o planejamento">
            {problema ?? mensagem}
          </Alerta>
        )}
        <Box inert={ocupado} sx={{ minWidth: 0 }}>
          <Abas
            itens={itens}
            ativo={aba}
            onChange={setAba}
            rotuloAcessivel="Planejamento da grade"
            variant="fullWidth"
          />
        </Box>
      </Cartao>
      <DialogoDownload
        aberto={download}
        onAbrir={setDownload}
        preparar={() => ({
          blob: new Blob([gradeParaCsv(plano, turmas)], { type: "text/csv;charset=utf-8" }),
          nome: `horarios-${diaCorrente}.csv`,
          nomeNoZip: "horarios.csv",
          nomeZip: "frequenciapp-horarios.zip",
          registro: "horarios",
        })}
        onConcluido={() =>
          avisarSucesso(
            "Horários baixados.",
            "O arquivo reúne as aulas distribuídas de todas as turmas do planejamento.",
          )
        }
      />
      {ajuste && (
        <DialogoConfirmacao
          aberto
          titulo="Revisar alteração"
          descricao={ajuste.descricao}
          destrutivo
          rotuloConfirmar="Aplicar alteração"
          onCancelar={() => setAjuste(null)}
          onConfirmar={() => {
            editar(ajuste.novo);
            setAjuste(null);
          }}
        />
      )}
      {descarte && (
        <DialogoConfirmacao
          aberto
          titulo="Descartar alterações?"
          descricao="O rascunho salvo pela equipe substituirá as alterações deste aparelho."
          destrutivo
          rotuloConfirmar="Descartar e recarregar"
          onCancelar={() => setDescarte(false)}
          onConfirmar={() => void recarregar()}
        />
      )}
      {publicando && (
        <DialogoPublicacao
          rascunho={base}
          diaCorrente={diaCorrente}
          onPublicar={aoPublicar}
          onFalha={leitura.tratarFalha}
          onFechar={() => setPublicando(false)}
        />
      )}
    </Stack>
  );
}
