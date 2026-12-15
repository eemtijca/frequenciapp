// Ações da linha de aluno na Gestão, reunidas no menu de três pontos.
import { expect, type Locator, type Page } from "@playwright/test";

export type AcaoAluno = "Editar" | "Desativar" | "Reativar" | "Excluir";

/** Gatilho do menu de ações da linha do aluno. */
export function gatilhoAcoesAluno(escopo: Page | Locator, nome: string): Locator {
  return escopo.getByRole("button", { name: `Ações de ${nome}`, exact: true });
}

/**
 * Abre o menu da linha e escolhe a ação. Devolve o gatilho, que recebe o foco quando o
 * diálogo aberto pela ação fecha. Com `toque`, usa toque real em vez de clique.
 */
export async function escolherAcaoAluno(
  escopo: Page | Locator,
  nome: string,
  acao: AcaoAluno,
  { toque = false }: { toque?: boolean } = {},
): Promise<Locator> {
  const gatilho = gatilhoAcoesAluno(escopo, nome);
  const pagina = "page" in escopo ? escopo.page() : escopo;
  if (toque) await gatilho.tap();
  else await gatilho.click();
  const menu = pagina.getByRole("menu", { name: `Ações de ${nome}`, exact: true });
  const item = menu.getByRole("menuitem", { name: acao, exact: true });
  if (toque) await item.tap();
  else await item.click();
  await expect(menu).toBeHidden();
  return gatilho;
}
