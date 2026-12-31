// Ordem dos alunos na chamada: a comparação que as listas usam e a ordenação alfabética do cadastro.

/** A posição do cadastro decide; no empate, o nome. */
export function compararNaChamada(
  a: { ordem: number; nome: string },
  b: { ordem: number; nome: string },
): number {
  return a.ordem - b.ordem || a.nome.localeCompare(b.nome, "pt-BR");
}

export interface AlunoParaOrdenacao {
  id: string;
  nome: string;
  turmaId: string;
  ordem: number;
  ativo: boolean;
}

/**
 * Ordena cada turma por nome, com os inativos após os ativos, e devolve somente as mudanças de
 * numeração, sem alterar cadastro ou vínculos.
 */
export function planejarOrdenacaoAlunos(alunos: readonly AlunoParaOrdenacao[]) {
  const grupos = new Map<string, AlunoParaOrdenacao[]>();
  for (const aluno of alunos) {
    const grupo = grupos.get(aluno.turmaId) ?? [];
    grupo.push(aluno);
    grupos.set(aluno.turmaId, grupo);
  }
  const comparar = new Intl.Collator("pt-BR", { sensitivity: "base" });
  const mudancas: { id: string; ordem: number }[] = [];
  for (const grupo of grupos.values()) {
    grupo.sort(
      (a, b) =>
        Number(b.ativo) - Number(a.ativo) ||
        comparar.compare(a.nome.trim(), b.nome.trim()) ||
        a.ordem - b.ordem ||
        a.id.localeCompare(b.id),
    );
    grupo.forEach((aluno, indice) => {
      if (aluno.ordem !== indice + 1) mudancas.push({ id: aluno.id, ordem: indice + 1 });
    });
  }
  return { turmas: grupos.size, alunos: alunos.length, mudancas };
}
