// Seleciona a base imutável por criação; alterações de colegas não mudam a
// precedência e o identificador desempata chamadas criadas no mesmo instante.

/** Regra de ordenação estrutural aceita pelas consultas Prisma. */
export type OrdemBaseChamada = { criadoEm?: "desc"; id?: "asc" };

/** Ordem estável compartilhada por todas as consultas de lista histórica. */
export const ORDEM_BASE_CHAMADA: OrdemBaseChamada[] = [{ criadoEm: "desc" }, { id: "asc" }];
