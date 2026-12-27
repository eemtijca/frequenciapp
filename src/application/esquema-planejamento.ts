// Limites do rascunho semanal, compartilhados pela API e pela cópia de segurança.
import { z } from "zod";
import {
  MAX_AULAS,
  MAX_TEMPOS,
  normalizarEmailProfessor,
  problemaNoPlano,
  temposEmOrdem,
} from "@/domain/gerador-horarios/plano";

const id = z.int().min(1).max(2_147_483_647);
const dia = z.int().min(1).max(6);
const posicao = z.strictObject({ dia, tempoId: id });
const quantidade = z
  .int()
  .min(1)
  .max(6 * MAX_TEMPOS);
const nome = z.string().trim().min(1).max(80);

export const esquemaPlanoSemanal = z
  .strictObject({
    dias: z.array(dia).min(1).max(6),
    tempos: z
      .array(z.strictObject({ id, inicio: z.string().length(5), fim: z.string().length(5) }))
      .min(1)
      .max(MAX_TEMPOS),
    professores: z
      .array(
        z.strictObject({
          id,
          nome,
          email: z.string().transform(normalizarEmailProfessor).optional(),
          limiteSemanal: quantidade.nullable(),
          indisponiveis: z.array(posicao).max(6 * MAX_TEMPOS),
        }),
      )
      .max(250),
    cargas: z
      .array(
        z.strictObject({
          id,
          turmaId: z.uuid().toLowerCase(),
          professorId: id,
          disciplina: nome,
          aulasSemanais: quantidade,
        }),
      )
      .max(500),
    aulas: z.array(posicao.extend({ cargaId: id, fixa: z.boolean() })).max(MAX_AULAS),
  })
  .superRefine((plano, ctx) => {
    const problema = problemaNoPlano(plano);
    if (problema) ctx.addIssue({ code: "custom", message: problema });
  })
  // A prévia e a grade mostram a mesma faixa também em planos vindos de uma cópia.
  .transform((plano) => ({
    ...plano,
    dias: [...plano.dias].sort((a, b) => a - b),
    tempos: temposEmOrdem(plano.tempos),
  }));
