"use client";

// Frequência de um aluno no período: os números, o calendário do mês e a lista de faltas e saídas.
import { useState, type ReactNode } from "react";
import Box from "@mui/material/Box";
import { CORES_DAS_MARCAS } from "@/components/relatorios/cores-das-marcas";
import { Dialogo } from "@/components/ui/mui/dialogo";
import { Selo, type TomSelo } from "@/components/ui/mui/selo";
import {
  celulasDoMes,
  montarGrade,
  partesJustificativaSaida,
  rotuloData,
  rotuloDataCurta,
  rotuloDiaSemana,
  rotuloMes,
  rotuloMomento,
  type Aluno,
  type Frequencia,
  type Horario,
  type Justificativa,
  type LinhaGrade,
  type Marca,
  type ResumoAcumulado,
  type SaidaAntecipada,
} from "@/domain/frequencia";
import { montarOcorrenciasDoAluno, type OcorrenciaGrade } from "@/domain/relatorio-grade";
import { indexarPorDia } from "@/domain/relatorios";
import { comMaiuscula, contar, rotuloTaxa } from "@/domain/texto";
import { cor, espaco, somenteLeitor, tabular, tipo } from "@/theme/sistema";

/** Aluno que a janela mostra e como a lista o identifica. */
export interface AlunoNaJanela {
  aluno: Aluno;
  /** Turma e número, como "1º ano C, número 19". */
  descricao: string;
}

interface Props {
  /** Nulo fecha a janela. */
  escolhido: AlunoNaJanela | null;
  dias: string[];
  /** Mês do calendário. Sem ele, o período não cabe em um mês e só a lista aparece. */
  mes?: string;
  frequencias: Frequencia[];
  horarios: Horario[];
  justificativas: readonly Justificativa[];
  saidas?: readonly SaidaAntecipada[];
  resumo: ResumoAcumulado | null;
  onFechar: () => void;
}

const LEITURAS: Record<Marca, string> = {
  P: "presente",
  F: "falta",
  FJ: "falta justificada",
  S: "falta em parte das aulas",
};

/** O fundo separa os números e as listas do calendário, que fica solto na janela. */
const QUADRO = {
  m: 0,
  border: `1px solid ${cor.contornoVariante}`,
  borderRadius: "14px",
  bgcolor: cor.fundoRealce,
  overflow: "hidden",
} as const;

function Numeros({ faltas, justificadas, frequencias }: LinhaGrade) {
  const total = faltas + justificadas;
  return (
    <Box
      component="dl"
      sx={{
        ...QUADRO,
        ...tabular,
        display: "grid",
        gridTemplateColumns: "repeat(3, minmax(max-content, 1fr))",
        "& > div": { px: espaco.md, pt: "10px", pb: "11px" },
        "& > div + div": { borderLeft: `1px solid ${cor.contornoVariante}` },
        "& dt": { ...tipo.corpoPequeno, color: cor.naSuperficieVariante },
        "& dd": { m: 0, ...tipo.mancheteMedia },
      }}
    >
      {[
        ["Faltas", total],
        ["Justificadas", justificadas],
        ["Infrequência", rotuloTaxa(total / frequencias)],
      ].map(([rotulo, valor]) => (
        <div key={rotulo}>
          <dt>{rotulo}</dt>
          <dd>{valor}</dd>
        </div>
      ))}
    </Box>
  );
}

/** Tabela de domingo a sábado: o leitor de tela ouve o dia e a marca dele. */
function CalendarioDoAluno({ mes, marcas }: { mes: string; marcas: LinhaGrade["marcas"] }) {
  const celulas = celulasDoMes(mes);
  const semanas = Array.from({ length: celulas.length / 7 }, (_, indice) =>
    celulas.slice(indice * 7, indice * 7 + 7),
  );
  return (
    <Box
      component="table"
      sx={{
        width: "100%",
        tableLayout: "fixed",
        borderSpacing: 0,
        textAlign: "center",
        ...tabular,
        "& caption": { ...tipo.rotuloGrande, letterSpacing: 0, textAlign: "left", pb: espaco.xs },
        "& :is(th, td)": { p: "2px 0" },
        "& th": { ...tipo.corpoPequeno, fontWeight: 500, color: cor.naSuperficieVariante },
        "& td > span": {
          boxSizing: "border-box",
          display: "grid",
          placeItems: "center",
          width: 36,
          height: 32,
          mx: "auto",
          borderRadius: "9px",
          ...tipo.rotuloGrande,
          letterSpacing: 0,
        },
        "& [data-marca=nenhuma]": { fontWeight: 400, color: cor.naSuperficieVariante },
        "& [data-marca=F]": CORES_DAS_MARCAS.F,
        "& [data-marca=FJ]": CORES_DAS_MARCAS.FJ,
        "& [data-marca=S]": CORES_DAS_MARCAS.S,
      }}
    >
      <caption>{rotuloMes(mes)}</caption>
      <thead>
        <tr>
          {/* A segunda semana está sempre completa e dá nome às sete colunas. */}
          {semanas[1]?.map((dia, coluna) => {
            const nome = dia ? comMaiuscula(rotuloDiaSemana(dia)) : "";
            return (
              <th key={coluna} scope="col">
                <span aria-hidden="true">{nome[0]}</span>
                <Box component="span" sx={somenteLeitor}>
                  {nome}
                </Box>
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {semanas.map((semana, indice) => (
          <tr key={indice}>
            {semana.map((dia, coluna) => {
              const marca = dia ? marcas[dia] : undefined;
              return (
                <td key={dia ?? coluna}>
                  {dia && (
                    <span data-marca={marca ?? "nenhuma"}>
                      {Number(dia.slice(8))}
                      {marca && (
                        <Box component="b" sx={somenteLeitor}>
                          , {LEITURAS[marca]}
                        </Box>
                      )}
                    </span>
                  )}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </Box>
  );
}

interface Linha {
  chave: string;
  dia: string;
  detalhe?: string;
  etiqueta: string;
  tom: TomSelo;
}

function Lista({ rotulo, linhas }: { rotulo: string; linhas: Linha[] }) {
  return (
    <Box
      component="ul"
      aria-label={rotulo}
      sx={{
        ...QUADRO,
        p: 0,
        listStyle: "none",
        "& > li": {
          display: "flex",
          alignItems: "center",
          gap: "10px",
          minHeight: 44,
          px: "14px",
          py: "6px",
          ...tipo.corpoMedio,
          ...tabular,
          fontWeight: 500,
        },
        "& > li + li": { borderTop: `1px solid ${cor.contornoVariante}` },
      }}
    >
      {linhas.map(({ chave, dia, detalhe, etiqueta, tom }) => (
        <li key={chave}>
          <Box component="span" sx={{ flex: "1 1 0", minWidth: 0, overflowWrap: "anywhere" }}>
            {dia}
            {detalhe && (
              <Box
                component="span"
                sx={{ display: "block", ...tipo.corpoPequeno, color: cor.naSuperficieVariante }}
              >
                {detalhe}
              </Box>
            )}
          </Box>
          {etiqueta && <Selo rotulo={etiqueta} tom={tom} sx={{ maxWidth: "60%" }} />}
        </li>
      ))}
    </Box>
  );
}

/** Aulas perdidas, só quando o aluno não faltou ao dia inteiro. */
function textoDasAulas({
  aulasPrevistas,
  aulasFaltadas,
  aulasFaltadasRotulos,
  referenciaAulas,
}: OcorrenciaGrade): string | undefined {
  if (aulasPrevistas === null) return "Aulas não informadas";
  if (aulasFaltadas === aulasPrevistas) return undefined;
  if (aulasFaltadas > aulasPrevistas) {
    return `Faltou a ${aulasFaltadas} aulas (${aulasPrevistas} previstas, inclui aula fora da grade)`;
  }
  const origem = referenciaAulas === "grade_atual" ? " da grade atual" : "";
  // Só a ordem de cada aula, como "1ª, 2ª"; o horário delas fica no PDF do relatório.
  const quais = aulasFaltadasRotulos.map((rotulo) => rotulo.split(" ", 1)[0]).join(", ");
  return `Faltou a ${aulasFaltadas} de ${aulasPrevistas} aulas${origem}${quais && `: ${quais}`}`;
}

function etiquetaDaFalta({
  marca,
  justificativas,
}: OcorrenciaGrade): Pick<Linha, "etiqueta" | "tom"> {
  const motivo = justificativas.join(", ");
  if (marca === "FJ") return { etiqueta: motivo || "Justificada", tom: "informacao" };
  if (marca === "S" && motivo) return { etiqueta: motivo, tom: "informacao" };
  return { etiqueta: motivo ? `Só em parte: ${motivo}` : "Sem justificativa", tom: "perigo" };
}

/** A janela continua com o último aluno enquanto a animação de fechar termina. */
export function DialogoAluno({ escolhido, ...props }: Props) {
  const [ultimo, setUltimo] = useState(escolhido);
  if (escolhido && escolhido !== ultimo) setUltimo(escolhido);
  return ultimo && <Janela {...props} {...ultimo} aberto={escolhido !== null} />;
}

function Janela({
  aberto,
  aluno,
  descricao,
  dias,
  mes,
  frequencias,
  horarios,
  justificativas,
  saidas = [],
  resumo,
  onFechar,
}: Omit<Props, "escolhido"> & AlunoNaJanela & { aberto: boolean }) {
  const [linha] = montarGrade([aluno], frequencias, dias, horarios).linhas;
  const marcas = linha?.marcas ?? {};
  const faltas = montarOcorrenciasDoAluno(
    aluno,
    dias,
    marcas,
    indexarPorDia(frequencias),
    horarios,
    justificativas,
  );
  const nomeDoDia = (dia: string) =>
    `${comMaiuscula(rotuloDiaSemana(dia).replace("-feira", ""))}, ${mes ? Number(dia.slice(8)) : rotuloDataCurta(dia)}`;
  const doAluno = saidas.filter((saida) => saida.alunoId === aluno.id && dias.includes(saida.dia));
  const acumulado = resumo?.porAluno.find((item) => item.alunoId === aluno.id);
  const justificadas = acumulado?.faltasJustificadas ?? 0;
  const total = (acumulado?.faltas ?? 0) + justificadas;

  const temChamada = linha !== undefined && linha.frequencias > 0;

  let corpo: ReactNode = (
    <Box component="p" sx={{ m: 0, ...tipo.corpoMedio, color: cor.naSuperficieVariante }}>
      Nenhum registro no {mes ? "mês" : "período"}.
    </Box>
  );
  // A saída registrada antes da chamada também é um registro do mês.
  if (temChamada || doAluno.length > 0) {
    corpo = (
      <>
        {temChamada && <Numeros {...linha} />}
        {mes && <CalendarioDoAluno mes={mes} marcas={marcas} />}
        {faltas.length > 0 && (
          <Lista
            rotulo="Faltas"
            linhas={[...faltas].reverse().map((falta) => ({
              chave: falta.dia,
              dia: nomeDoDia(falta.dia),
              detalhe: textoDasAulas(falta),
              ...etiquetaDaFalta(falta),
            }))}
          />
        )}
      </>
    );
  }

  return (
    <Dialogo aberto={aberto} onFechar={onFechar} titulo={aluno.nome} descricao={descricao}>
      {corpo}
      {doAluno.length > 0 && (
        <>
          <Box component="h3" sx={{ m: 0, ...tipo.rotuloGrande, letterSpacing: 0 }}>
            Saídas antecipadas
          </Box>
          <Lista
            rotulo="Saídas antecipadas"
            linhas={doAluno.map((saida) => {
              const { motivo, complemento } = partesJustificativaSaida(saida, justificativas);
              return {
                chave: saida.id,
                dia: nomeDoDia(saida.dia),
                detalhe: [
                  rotuloMomento(saida.momento),
                  complemento,
                  saida.liberadoPorNome && `Liberação: ${saida.liberadoPorNome}`,
                ]
                  .filter(Boolean)
                  .join(". "),
                etiqueta: motivo,
                tom: "neutro",
              };
            })}
          />
        </>
      )}
      {resumo?.primeiroDia && (
        <Box component="p" sx={{ m: 0, ...tipo.corpoPequeno, color: cor.naSuperficieVariante }}>
          {`Desde ${rotuloData(resumo.primeiroDia)}: ${contar(total, "falta")}${justificadas > 0 ? ` (${contar(justificadas, "justificada")})` : ""} em ${contar(resumo.diasLetivos, "dia letivo", "dias letivos")}.`}
        </Box>
      )}
    </Dialogo>
  );
}
