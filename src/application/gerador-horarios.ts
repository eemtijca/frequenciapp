// Planejamento único da escola, com permissão conferida em cada operação e publicação por revisão.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { PlanejamentoSemanal, Prisma } from "../../generated/prisma/client";
import { esquemaPlanoSemanal } from "@/application/esquema-planejamento";
import { paraHorario } from "@/application/horario-do-banco";
import { diaLocal, ehDiaValido, rotuloDeTurma } from "@/domain/frequencia";
import {
  planoInicial,
  problemaNasTurmas,
  problemaParaPublicar,
  type RascunhoSemanal,
} from "@/domain/gerador-horarios/plano";
import { projetarGrade, type PreviaPublicacao } from "@/domain/gerador-horarios/publicacao";
import { podePlanejarHorarios, temCapacidade, type Identidade } from "@/domain/usuarios";
import { ambiente } from "@/infra/ambiente";
import { auditar } from "@/infra/auditoria";
import { ehDuplicidade, ErroHttp } from "@/infra/erros";
import { comTransacao } from "@/infra/transacoes";

const ID = "principal";
const esquemaSalvar = z.strictObject({ revisao: z.int().min(0), plano: esquemaPlanoSemanal });
const esquemaPublicar = z.strictObject({
  revisao: z.int().positive(),
  inicio: z.string().refine(ehDiaValido),
  confirmacao: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});

export async function exigirAcessoAoGerador(tx: Prisma.TransactionClient, usuario: Identidade) {
  if (temCapacidade(usuario.papel, "administrar")) return;
  const config = await tx.configuracao.findUnique({
    where: { id: ID },
    select: { geradorParaCoordenacao: true },
  });
  if (!podePlanejarHorarios(usuario.papel, config?.geradorParaCoordenacao ?? false)) {
    throw new ErroHttp(
      "A administração precisa liberar o gerador de horários para a coordenação.",
      403,
    );
  }
}

function rascunho(linha: PlanejamentoSemanal | null): RascunhoSemanal {
  if (!linha) return { plano: planoInicial(), revisao: 0, ultimaPublicacao: null };
  return {
    revisao: linha.revisao,
    plano: esquemaPlanoSemanal.parse(linha.plano),
    ultimaPublicacao:
      linha.revisaoPublicada && linha.inicioPublicado
        ? {
            revisao: linha.revisaoPublicada,
            inicio: linha.inicioPublicado.toISOString().slice(0, 10),
          }
        : null,
  };
}

function conflito(): ErroHttp {
  return new ErroHttp(
    "O planejamento mudou em outro acesso. Recarregue o rascunho e confira a versão salva.",
    409,
    "PLANEJAMENTO_ALTERADO",
  );
}

export function lerPlanejamento(usuario: Identidade): Promise<RascunhoSemanal> {
  return comTransacao(async (tx) => {
    await exigirAcessoAoGerador(tx, usuario);
    return rascunho(await tx.planejamentoSemanal.findUnique({ where: { id: ID } }));
  });
}

export async function salvarPlanejamento(
  usuario: Identidade,
  entrada: unknown,
): Promise<RascunhoSemanal> {
  try {
    return await comTransacao(async (tx) => {
      await exigirAcessoAoGerador(tx, usuario);
      const dados = esquemaSalvar.safeParse(entrada);
      if (!dados.success) {
        const detalhe = dados.error.issues.find((item) => item.code === "custom")?.message;
        throw new ErroHttp(
          detalhe ?? "Confira os tempos, professores, cargas e aulas do rascunho.",
          400,
        );
      }
      const { revisao, plano } = dados.data;
      const turmas = await tx.turma.findMany({
        where: { id: { in: plano.cargas.map((c) => c.turmaId) } },
        select: { id: true },
      });
      const problema = problemaNasTurmas(plano, turmas);
      if (problema) throw new ErroHttp(problema, 400);
      if (revisao === 0) {
        await tx.planejamentoSemanal.create({ data: { id: ID, revisao: 1, plano } });
      } else {
        const alteradas = await tx.planejamentoSemanal.updateMany({
          where: { id: ID, revisao },
          data: { revisao: { increment: 1 }, plano },
        });
        if (!alteradas.count) throw conflito();
      }
      await auditar(
        tx,
        usuario.id,
        "horario.planejar",
        `revisão ${revisao + 1}, ${plano.aulas.length} aulas`,
      );
      return rascunho(await tx.planejamentoSemanal.findUniqueOrThrow({ where: { id: ID } }));
    });
  } catch (erro) {
    if (ehDuplicidade(erro)) throw conflito();
    throw erro;
  }
}

/** A prévia e a gravação repetem a mesma projeção. Uma mudança no destino
 * entre as duas exige nova conferência, mesmo se o rascunho continuar igual. */
export async function publicarPlanejamento(
  admin: Identidade,
  entrada: unknown,
): Promise<{ previa: PreviaPublicacao } | { rascunho: RascunhoSemanal }> {
  if (!temCapacidade(admin.papel, "administrar"))
    throw new ErroHttp("Apenas a administração pode publicar a grade.", 403);
  const dados = esquemaPublicar.safeParse(entrada);
  if (!dados.success) throw new ErroHttp("Confira a revisão e a data de início da grade.", 400);
  const { revisao, inicio, confirmacao } = dados.data;
  if (inicio < diaLocal(new Date(), ambiente.fuso)) {
    throw new ErroHttp("Escolha hoje ou uma data futura para iniciar a grade.", 400);
  }
  const data = new Date(`${inicio}T12:00:00Z`);
  return comTransacao(async (tx) => {
    const atual = await tx.planejamentoSemanal.findUnique({ where: { id: ID } });
    if (!atual || atual.revisao !== revisao) throw conflito();
    if (atual.revisaoPublicada === revisao)
      throw new ErroHttp("Esta versão já foi publicada.", 409);
    const { plano } = rascunho(atual);
    const problema = problemaParaPublicar(plano);
    if (problema) throw new ErroHttp(problema, 400);
    const ids = [...new Set(plano.cargas.map((carga) => carga.turmaId))];
    const turmas = await tx.turma.findMany({
      where: { id: { in: ids } },
      orderBy: [{ serie: { ordem: "asc" } }, { nome: "asc" }, { id: "asc" }],
      select: {
        id: true,
        nome: true,
        serie: { select: { nome: true } },
        horarios: {
          where: { OR: [{ vigenteAte: null }, { vigenteAte: { gt: data } }] },
          orderBy: [{ ordem: "asc" }, { id: "asc" }],
        },
      },
    });
    if (turmas.length !== ids.length)
      throw new ErroHttp("Uma turma saiu do cadastro. Revise o planejamento.", 409);
    const comChamada = await tx.frequencia.findFirst({
      where: { turmaId: { in: ids }, dia: { gte: data } },
      select: { id: true },
    });
    if (comChamada)
      throw new ErroHttp(
        "Já há chamada salva no período. Escolha uma data após a última chamada.",
        409,
      );

    // Presenças parciais por aula usam o número do tempo. Uma justificativa
    // antecipada de dia inteiro continua válida com qualquer distribuição.
    const comParcial = await tx.frequenciaParcial.findFirst({
      where: { turmaId: { in: ids }, dia: { gte: data }, tipo: "AULAS" },
      select: { id: true },
    });
    if (comParcial)
      throw new ErroHttp(
        "Já há frequência parcial por aula no período. Escolha uma data depois desse registro.",
        409,
      );

    const grades = turmas.map((turma) => {
      const rotulo = rotuloDeTurma(turma.serie.nome, turma.nome);
      if (turma.horarios.some((horario) => horario.vigenteDesde > data)) {
        throw new ErroHttp(
          `${rotulo} já tem uma grade agendada para depois dessa data. Confira a vigência.`,
          409,
        );
      }
      const grade = projetarGrade(plano, turma.id, turma.horarios.map(paraHorario));
      if (grade.horarios.some((aula) => aula.ordem > 99))
        throw new ErroHttp(`A numeração dos horários de ${rotulo} excede o limite de 99.`, 400);
      return { turma: rotulo, ...grade };
    });
    const assinatura = createHash("sha256")
      .update(JSON.stringify({ revisao, inicio, turmas, grades }))
      .digest("hex");
    if (!confirmacao) {
      return {
        previa: {
          confirmacao: assinatura,
          turmas: grades.map(({ turma, planejadas, mantidas, retiradas }) => ({
            turma,
            planejadas,
            mantidas,
            retiradas,
          })),
        },
      };
    }
    if (assinatura !== confirmacao)
      throw new ErroHttp("Os horários mudaram. Confira outra prévia antes de publicar.", 409);

    const gravadas = await tx.planejamentoSemanal.updateMany({
      where: { id: ID, revisao },
      data: { revisao: { increment: 1 }, revisaoPublicada: revisao + 1, inicioPublicado: data },
    });
    if (!gravadas.count) throw conflito();
    // A versão da mesma data só pode ser substituída antes de qualquer chamada.
    await tx.horario.deleteMany({ where: { turmaId: { in: ids }, vigenteDesde: data } });
    await tx.horario.updateMany({
      where: {
        turmaId: { in: ids },
        vigenteDesde: { lt: data },
        OR: [{ vigenteAte: null }, { vigenteAte: { gt: data } }],
      },
      data: { vigenteAte: data },
    });
    await tx.horario.createMany({
      data: grades.flatMap((grade) =>
        grade.horarios.map((aula) => ({ ...aula, vigenteDesde: data })),
      ),
    });
    await auditar(
      tx,
      admin.id,
      "horario.publicar",
      `revisão ${revisao + 1}, início ${inicio}, ${ids.length} turmas`,
    );
    return {
      rascunho: rascunho(await tx.planejamentoSemanal.findUniqueOrThrow({ where: { id: ID } })),
    };
  });
}
