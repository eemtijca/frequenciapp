// Leitura de um dia para o Painel: se tem chamada, quem já salvou e as faltas de cada turma.
import { bloqueioDoPeriodo, feriadoNaData } from "@/domain/calendario-letivo";
import {
  alunoDesistenteNoDia,
  diaDaSemanaIso,
  ehDomingo,
  exibirOrigemNaChamada,
  horariosDoDia,
  type Aluno,
  type Configuracoes,
  type Frequencia,
  type Serie,
  type Turma,
} from "@/domain/frequencia";
import {
  coberturaDoDia,
  contagemDeMarcas,
  distribuicaoDoDia,
  distribuicaoPorOrigem,
  marcasDoDia,
  type CoberturaDia,
  type ContagemDia,
  type ResumoTurmaDia,
} from "@/domain/relatorios";

export interface EscolaDoPainel {
  series: Serie[];
  turmas: Turma[];
  alunos: Aluno[];
  configuracoes: Configuracoes;
}

export interface TurmaNoPainel {
  turma: Turma;
  contagem: ContagemDia;
  /** Chamada da turma no dia, ou nulo enquanto falta salvar. */
  salva: Frequencia | null;
}

export interface SerieNoPainel {
  serie: Serie;
  contagem: ContagemDia;
  turmas: TurmaNoPainel[];
  /** As mesmas faltas pela turma original, só nas séries escolhidas em Origem na Chamada. */
  origens: ResumoTurmaDia[];
}

export interface DiaDoPainel {
  dia: string;
  /** Por que o dia não tem chamada; nulo quando ela é esperada. */
  semChamada: string | null;
  cobertura: CoberturaDia;
  contagem: ContagemDia;
  /** Vazio nos dias sem chamada. */
  series: SerieNoPainel[];
}

/** O feriado vale sempre. Os outros motivos cedem a uma chamada já salva, como a do sábado letivo. */
function motivoSemChamada(
  { turmas, configuracoes }: EscolaDoPainel,
  dia: string,
  temChamada: boolean,
): string | null {
  const feriado = feriadoNaData(configuracoes.feriados, dia);
  if (feriado) return `Feriado: ${feriado.nome}`;
  if (temChamada) return null;
  if (ehDomingo(dia)) return "Domingo sem aula";
  if (bloqueioDoPeriodo(configuracoes.periodosLetivos, dia)) return "Fora do período letivo";
  const sabadoSemAula =
    diaDaSemanaIso(dia) === 6 &&
    !turmas.some((turma) => horariosDoDia(turma.horarios, dia).length > 0);
  return sabadoSemAula ? "Sábado sem aula" : null;
}

export function lerDiaDoPainel(
  escola: EscolaDoPainel,
  dia: string,
  frequencias: readonly Frequencia[],
): DiaDoPainel {
  const { series, turmas, alunos, configuracoes } = escola;
  const doDia = frequencias.filter((frequencia) => frequencia.dia === dia);
  const semChamada = motivoSemChamada(escola, dia, doDia.length > 0);
  // Fora do período letivo nada fica pendente: só conta a turma que já tem chamada salva.
  const foraDoPeriodo = bloqueioDoPeriodo(configuracoes.periodosLetivos, dia) !== null;
  const turmasDoDia = turmas.filter(
    (turma) => !foraDoPeriodo || doDia.some((frequencia) => frequencia.turmaId === turma.id),
  );
  const matriculados = alunos.filter((aluno) => aluno.ativo && !alunoDesistenteNoDia(aluno, dia));
  const cobertura = coberturaDoDia(
    turmasDoDia,
    matriculados.filter((aluno) => turmasDoDia.some((turma) => turma.id === aluno.turmaId)),
    doDia,
    semChamada !== null,
  );
  const marcas = marcasDoDia(
    matriculados,
    dia,
    doDia,
    turmas.flatMap((turma) => turma.horarios),
  );
  const resumos = semChamada ? [] : distribuicaoDoDia(series, turmas, matriculados, marcas);

  return {
    dia,
    semChamada,
    cobertura,
    contagem: contagemDeMarcas(marcas, matriculados.length),
    series: resumos.flatMap((resumo) => {
      const serie = series.find((item) => item.id === resumo.serieId);
      const daSerie = cobertura.turmas.filter(({ turma }) => turma.serieId === resumo.serieId);
      if (!serie || daSerie.length === 0) return [];
      return {
        serie,
        contagem: resumo,
        turmas: daSerie.flatMap(({ turma }) => {
          const contagem = resumo.turmas.find((item) => item.turmaId === turma.id);
          const salva = doDia.find((frequencia) => frequencia.turmaId === turma.id) ?? null;
          return contagem ? { turma, contagem, salva } : [];
        }),
        origens: turmas.some(
          (turma) => turma.serieId === serie.id && exibirOrigemNaChamada(configuracoes, turma),
        )
          ? distribuicaoPorOrigem(serie, turmas, matriculados, marcas)
          : [],
      };
    }),
  };
}
