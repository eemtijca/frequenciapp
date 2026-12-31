// Identificador opaco de requisição compartilhado pela borda e pela aplicação.
const ID_REQUISICAO = /^[A-Za-z0-9][A-Za-z0-9_-]{15,63}$/;

/** Aceita apenas o formato opaco documentado; qualquer outro valor é substituído. */
export function normalizarIdRequisicao(valor: string | null | undefined): string {
  const candidato = valor?.trim();
  if (candidato && ID_REQUISICAO.test(candidato)) return candidato;
  return crypto.randomUUID();
}

/** Verdadeiro apenas para o formato opaco aceito nos eventos. */
export function idRequisicaoValido(valor: unknown): valor is string {
  return typeof valor === "string" && ID_REQUISICAO.test(valor);
}
