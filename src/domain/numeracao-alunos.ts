// Numeração dos alunos nas listas da Chamada e das provas.

/**
 * Número com dois dígitos na ordem da lista completa.
 * A busca e os filtros não renumeram: o aluno guarda a posição original, como na folha impressa.
 */
export function numerarAlunos(idsNaOrdemCompleta: readonly string[]): Map<string, string> {
  return new Map(idsNaOrdemCompleta.map((id, indice) => [id, String(indice + 1).padStart(2, "0")]));
}
