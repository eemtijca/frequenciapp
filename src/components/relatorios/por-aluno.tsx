"use client";

// Relatório por aluno: a turma em lista, com a contagem do mês, e a janela de cada aluno.
import { useDeferredValue, useMemo, useState } from "react";
import Box from "@mui/material/Box";
import { EstadoVazio } from "@/components/layout/estado-vazio";
import { DialogoAluno, type AlunoNaJanela } from "@/components/relatorios/dialogo-aluno";
import { BarraBusca } from "@/components/ui/mui/barra-busca";
import { Cartao, CartaoCabecalho } from "@/components/ui/mui/cartao";
import { LinhaAtalho } from "@/components/ui/mui/linha-atalho";
import { Selecionar } from "@/components/ui/mui/selecionar";
import { Simbolo } from "@/components/ui/mui/simbolo";
import { AlertaCompacto } from "@/components/ui/mui/tela-estado";
import { EsperaDoConteudo } from "@/components/ui/mui/texto-de-carregamento";
import { SeletorPeriodo } from "@/components/ui/seletor-periodo";
import {
  diasDoMes,
  normalizar,
  type Aluno,
  type Frequencia,
  type Justificativa,
  type ResumoAcumulado,
  type SaidaAntecipada,
  type Turma,
} from "@/domain/frequencia";
import { numerarAlunos } from "@/domain/numeracao-alunos";
import { compararNaChamada } from "@/domain/ordenacao-alunos";
import { indexarPorDia, resumoDoMes, resumoPorAluno } from "@/domain/relatorios";
import { contar } from "@/domain/texto";
import { cor, espaco, sombraSoNoClaro } from "@/theme/sistema";

interface Props {
  alunos: Aluno[];
  turmas: Turma[];
  /** Nulo até a primeira leitura do mês. */
  frequencias: Frequencia[] | null;
  erro?: string | null;
  saidas: SaidaAntecipada[];
  resumo: ResumoAcumulado | null;
  justificativas: readonly Justificativa[];
  mes: string;
  mesCorrente: string;
  onMes: (mes: string) => void;
}

const FIO = `1px solid ${cor.contornoVariante}`;

export default function PorAluno({
  alunos,
  turmas,
  frequencias,
  erro,
  saidas,
  resumo,
  justificativas,
  mes,
  mesCorrente,
  onMes,
}: Props) {
  const [turmaId, setTurmaId] = useState("");
  const [busca, setBusca] = useState("");
  const [escolhido, setEscolhido] = useState<AlunoNaJanela | null>(null);

  // Os números são os da Chamada; a busca não renumera.
  const lista = useMemo(
    () =>
      [...turmas]
        .sort((a, b) => a.rotulo.localeCompare(b.rotulo, "pt-BR", { numeric: true }))
        .flatMap((turma) => {
          const daTurma = alunos
            .filter((aluno) => aluno.ativo && aluno.turmaId === turma.id)
            .sort(compararNaChamada);
          const numeros = numerarAlunos(daTurma.map(({ id }) => id));
          return daTurma.map((aluno) => ({ aluno, turma, numero: numeros.get(aluno.id) ?? "" }));
        }),
    [alunos, turmas],
  );
  const comAlunos = [...new Set(lista.map(({ turma }) => turma))];
  const escolhida = comAlunos.find(({ id }) => id === turmaId) ?? comAlunos[0];
  const idDaEscolhida = escolhida?.id;

  const dias = useMemo(() => diasDoMes(mes), [mes]);
  const horarios = useMemo(() => turmas.flatMap((turma) => turma.horarios), [turmas]);
  const termo = useDeferredValue(normalizar(busca));
  const linhas = useMemo(() => {
    const porDia = indexarPorDia(frequencias ?? []);
    const rotulos = new Map(turmas.map(({ id, rotulo }) => [id, rotulo]));
    return lista
      .filter(({ aluno, turma }) =>
        termo ? normalizar(aluno.nome).includes(termo) : turma.id === idDaEscolhida,
      )
      .map((item) => ({
        ...item,
        origem:
          item.aluno.turmaOriginalId === item.turma.id
            ? undefined
            : rotulos.get(item.aluno.turmaOriginalId),
        noMes: resumoPorAluno(item.aluno, dias, porDia, saidas, horarios),
      }));
  }, [lista, termo, idDaEscolhida, turmas, dias, frequencias, saidas, horarios]);

  const metade = Math.ceil(linhas.length / 2);
  const somar = (campo: "faltas" | "justificadas" | "parciais" | "saidas") =>
    linhas.reduce((soma, { noMes }) => soma + noMes[campo], 0);

  return (
    <Box
      component="section"
      aria-label="Relatório por aluno"
      sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: espaco.lg }}
    >
      {escolhida ? (
        <>
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: "minmax(0, 1.22fr) minmax(0, 1fr)",
              gap: { xs: "10px", sm: espaco.md },
              maxWidth: { lg: 480 },
            }}
          >
            <BarraBusca
              id="busca-por-aluno"
              valor={busca}
              onValor={setBusca}
              placeholder="Buscar aluno"
            />
            <Selecionar
              ariaLabel="Turma do relatório"
              valor={escolhida.id}
              onValor={(id) => {
                setTurmaId(id);
                setBusca("");
              }}
              truncarRotuloSelecionado
              quebrarRotulosDasOpcoes
              opcoes={comAlunos.map(({ id, rotulo }) => ({ valor: id, rotulo }))}
            />
          </Box>
          {!frequencias && erro && (
            <AlertaCompacto variante="erro_interno" descricao={erro} tamanho="linha" />
          )}
          <Cartao sx={{ p: 0, ...sombraSoNoClaro }}>
            <CartaoCabecalho
              titulo={
                !termo
                  ? contar(linhas.length, "aluno")
                  : linhas.length === 0
                    ? "Nenhum aluno encontrado"
                    : contar(linhas.length, "aluno encontrado", "alunos encontrados")
              }
              detalhe={
                frequencias &&
                resumoDoMes({
                  faltas: somar("faltas"),
                  justificadas: somar("justificadas"),
                  parciais: somar("parciais"),
                  saidas: somar("saidas"),
                })
              }
            >
              <Box sx={{ flex: "none", minWidth: 136 }}>
                <SeletorPeriodo
                  id="mes-por-aluno"
                  modo="mes"
                  valor={mes}
                  max={mesCorrente}
                  rotuloAcessivel="Mês do relatório"
                  onValor={onMes}
                />
              </Box>
            </CartaoCabecalho>
            {frequencias ? (
              <Box
                component="ul"
                sx={{
                  m: 0,
                  p: 0,
                  listStyle: "none",
                  // Em duas colunas, a numeração desce a primeira e continua na segunda.
                  columns: { lg: 2 },
                  columnGap: 0,
                  columnRule: FIO,
                  "& > li": { breakInside: "avoid", borderBottom: FIO },
                  [`& > li:nth-of-type(${metade})`]: { borderBottomWidth: { lg: 0 } },
                  [`& > li:nth-of-type(${metade + 1})`]: { breakBefore: { lg: "column" } },
                  "& > li:last-of-type": { borderBottom: 0 },
                }}
              >
                {linhas.map(({ aluno, turma, numero, origem, noMes }) => (
                  <li key={aluno.id}>
                    <LinhaAtalho
                      numero={numero}
                      aria-haspopup="dialog"
                      onClick={() =>
                        setEscolhido({
                          aluno,
                          descricao: [
                            turma.rotulo,
                            `número ${Number(numero)}`,
                            origem && `origem ${origem}`,
                          ]
                            .filter(Boolean)
                            .join(", "),
                        })
                      }
                      detalhe={[
                        termo && turma.rotulo,
                        origem && `Origem ${origem}`,
                        resumoDoMes(noMes) ||
                          (noMes.diasComRegistro > 0 ? "Sem faltas no mês" : "Sem registro no mês"),
                      ]
                        .filter(Boolean)
                        .join(". ")}
                    >
                      {aluno.nome}
                    </LinhaAtalho>
                  </li>
                ))}
              </Box>
            ) : (
              !erro && <EsperaDoConteudo texto="Carregando o mês..." />
            )}
          </Cartao>
        </>
      ) : (
        <EstadoVazio
          icone={<Simbolo nome="person" />}
          titulo="Sem alunos ativos"
          descricao="Quando houver alunos nas suas turmas, a consulta aparece aqui."
        />
      )}

      <DialogoAluno
        // Sem a leitura do mês não há o que mostrar do aluno.
        escolhido={frequencias && escolhido}
        dias={dias}
        mes={mes}
        frequencias={frequencias ?? []}
        horarios={horarios}
        justificativas={justificativas}
        saidas={saidas}
        resumo={resumo}
        onFechar={() => setEscolhido(null)}
      />
    </Box>
  );
}
