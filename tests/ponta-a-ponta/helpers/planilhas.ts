// Navega entre as ações da integração sem depender do painel aberto inicialmente.
import { expect, type Locator } from "@playwright/test";

export async function selecionarAcaoPlanilha(
  cartao: Locator,
  acao: "Enviar" | "Editar" | "Organizar" | "Configurar",
) {
  // Um clique antes do fim da abertura rola o miolo recortado, que volta ao topo em seguida.
  await expect(cartao.locator(".MuiCollapse-root").first()).toHaveClass(/MuiCollapse-entered/);
  await cartao
    .getByRole("tablist", { name: /^Ações da planilha/ })
    .getByRole("tab", { name: acao, exact: true })
    .click();
}
