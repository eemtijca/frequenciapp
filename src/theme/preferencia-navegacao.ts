// Navegação do celular guardada no aparelho: o contrato usado antes e depois da hidratação.
// Sem escolha vale a barra inferior; o menu lateral marca a raiz do documento.
export const CHAVE_NAVEGACAO = "frequenciapp:navegacao";
export const ATRIBUTO_NAVEGACAO = "data-navegacao";

export type Navegacao = "barra" | "lateral";

/** Em sx, o estilo que só vale para quem escolheu o menu lateral. */
export const COM_MENU_LATERAL = `html[${ATRIBUTO_NAVEGACAO}="lateral"] &`;

// Antes da primeira pintura: a barra que vem no HTML do servidor não chega a aparecer.
export const iniciarNavegacao = `try {
  if (localStorage.getItem(${JSON.stringify(CHAVE_NAVEGACAO)}) === "lateral") {
    document.documentElement.setAttribute(${JSON.stringify(ATRIBUTO_NAVEGACAO)}, "lateral");
  }
} catch {}`;
