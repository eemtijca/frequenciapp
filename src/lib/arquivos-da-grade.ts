// Arquivos que a Grade exporta: folha mensal de uma ou de todas as turmas, folha do período,
// relatório e CSV. Os PDFs saem do retrato que o servidor devolve, nunca dos dados da tela.
import { nomeArquivoFolhaMensal, recortarDiasComChamada } from "@/domain/folha-mensal";
import { diasDoMes, type LinhaGrade, type Turma } from "@/domain/frequencia";
import { nomeArquivoCsv, paraCsv, turmaPlanilhaDaGrade } from "@/domain/planilha";
import {
  nomeArquivoFolhaPdf,
  nomeArquivoRelatorioPdf,
  type RetratoGrade,
} from "@/domain/relatorio-grade";
import { ErroApi, pedir } from "@/lib/api-cliente";
import type { ArquivoDownload, ConjuntoDownload } from "@/lib/downloads";

type TurmaDaGrade = Pick<Turma, "id" | "rotulo">;

export interface MesDaFolha {
  mes: string;
  hoje: string;
  /** Mês em andamento: a folha sai marcada como parcial. */
  aberto: boolean;
}

/** Retrato do período até hoje: nenhum PDF leva dia futuro. */
async function lerRetrato(turmaOriginalId: string, dias: string[], hoje: string, inativos = false) {
  const de = dias[0] ?? hoje;
  const ultimo = dias.at(-1) ?? hoje;
  if (de > hoje) {
    throw new ErroApi("O período ainda não começou. Escolha um período até hoje.", 400);
  }
  const parametros = new URLSearchParams({
    turmaOriginalId,
    de,
    ate: ultimo > hoje ? hoje : ultimo,
    ...(inativos && { incluirInativos: "true" }),
  });
  return pedir<RetratoGrade>(`/api/relatorios/grade/retrato?${parametros.toString()}`);
}

/** Carrega o desenhista uma vez e devolve a folha de cada turma, ou nulo sem chamada no mês. */
async function prepararFolhaMensal({ mes, hoje, aberto }: MesDaFolha) {
  const { carregarBrasaoDaFolha, gerarFolhaFrequenciaPdf } =
    await import("@/lib/folha-frequencia-pdf");
  const brasao = await carregarBrasaoDaFolha();
  return async (turmaId: string) => {
    const resposta = await lerRetrato(turmaId, diasDoMes(mes), hoje, true);
    const relatorio = recortarDiasComChamada(resposta.relatorio);
    if (relatorio.dias.length === 0) return null;
    return {
      blob: await gerarFolhaFrequenciaPdf(relatorio, resposta.retrato, brasao, {
        mes,
        parcialAte: aberto ? relatorio.ate : null,
      }),
      nome: nomeArquivoFolhaMensal(relatorio.turmaOriginal, mes),
      retrato: resposta.retrato.hash,
    };
  };
}

export async function folhaDaTurma(turmaId: string, mes: MesDaFolha): Promise<ArquivoDownload> {
  const desenhar = await prepararFolhaMensal(mes);
  const folha = await desenhar(turmaId);
  if (!folha) throw new ErroApi("Não há chamada registrada para a turma neste mês.", 400);
  return {
    ...folha,
    nomeNoZip: folha.nome,
    nomeZip: "frequenciapp-folha.zip",
    registro: "relatorio",
  };
}

/**
 * Uma folha por turma, na ordem recebida. Se uma falhar, nenhuma é entregue. A turma sem chamada
 * fica de fora, e o aviso só cita a que ainda tem aluno ativo.
 */
export async function folhasDasTurmas(
  turmas: readonly (TurmaDaGrade & { comAtivos: boolean })[],
  mes: MesDaFolha,
  progresso: (texto: string) => void,
): Promise<ConjuntoDownload> {
  const desenhar = await prepararFolhaMensal(mes);
  const arquivos = new Map<string, ConjuntoDownload["arquivos"][number]>();
  const semChamada: string[] = [];
  for (const [indice, { id, rotulo, comAtivos }] of turmas.entries()) {
    progresso(`Gerando ${rotulo} (${indice + 1} de ${turmas.length})...`);
    const folha = await desenhar(id).catch((excecao: unknown) => {
      const [status, motivo] =
        excecao instanceof ErroApi ? [excecao.status, ` ${excecao.message}`] : [500, ""];
      throw new ErroApi(
        `A folha de ${rotulo} falhou e nenhum arquivo foi baixado. Tente novamente.${motivo}`,
        status,
      );
    });
    if (!folha) {
      if (comAtivos) semChamada.push(rotulo);
      continue;
    }
    // Duas turmas com o mesmo nome não podem sobrescrever uma à outra no ZIP.
    let nomeNoZip = folha.nome;
    for (let copia = 2; arquivos.has(nomeNoZip); copia += 1) {
      nomeNoZip = folha.nome.replace(/\.pdf$/, ` (${copia}).pdf`);
    }
    arquivos.set(nomeNoZip, { blob: folha.blob, nomeNoZip, retrato: folha.retrato });
  }
  if (arquivos.size === 0) {
    throw new ErroApi("Nenhuma turma tem chamada registrada neste mês.", 400);
  }
  return {
    arquivos: [...arquivos.values()],
    nomeZip: "frequenciapp-folhas.zip",
    registro: "relatorio",
    aviso:
      semChamada.length > 0
        ? `Sem chamada no mês, ficaram de fora: ${semChamada.join(", ")}.`
        : undefined,
  };
}

export async function folhaDoPeriodo(
  turmaId: string,
  dias: string[],
  hoje: string,
): Promise<ArquivoDownload> {
  const { relatorio, retrato } = await lerRetrato(turmaId, dias, hoje);
  const { carregarBrasaoDaFolha, gerarFolhaFrequenciaPdf } =
    await import("@/lib/folha-frequencia-pdf");
  return {
    blob: await gerarFolhaFrequenciaPdf(relatorio, retrato, await carregarBrasaoDaFolha()),
    nome: nomeArquivoFolhaPdf(relatorio.turmaOriginal, relatorio.dias),
    nomeNoZip: "folha.pdf",
    nomeZip: "frequenciapp-folha.zip",
    registro: "relatorio",
    retrato: retrato.hash,
  };
}

export async function relatorioDoPeriodo(
  turmaId: string,
  dias: string[],
  hoje: string,
): Promise<ArquivoDownload> {
  const { relatorio, retrato } = await lerRetrato(turmaId, dias, hoje);
  const { gerarRelatorioGradePdf } = await import("@/lib/relatorio-grade-pdf");
  return {
    blob: await gerarRelatorioGradePdf(relatorio, retrato),
    nome: nomeArquivoRelatorioPdf(relatorio.turmaOriginal, relatorio.dias),
    nomeNoZip: "relatorio.pdf",
    nomeZip: "frequenciapp-relatorio.zip",
    registro: "relatorio",
    retrato: retrato.hash,
  };
}

/** O CSV leva as marcas já calculadas na tela, de todos os alunos e dias do período. */
export function csvDaGrade(
  turma: TurmaDaGrade,
  dias: string[],
  linhas: LinhaGrade[],
  rotuloDaTurma: (id: string) => string,
): ArquivoDownload {
  const dados = turmaPlanilhaDaGrade(turma.id, turma.rotulo, dias, linhas, rotuloDaTurma);
  return {
    blob: new Blob([paraCsv(dados)], { type: "text/csv;charset=utf-8" }),
    nome: nomeArquivoCsv(dados),
    nomeNoZip: "grade.csv",
    nomeZip: "frequenciapp-grade.zip",
    registro: "grade",
  };
}
