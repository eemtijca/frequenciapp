// Publica a altura de uma faixa fixa em uma variável CSS da raiz, para a tela reservar o espaço dela.

/** Devolve a limpeza, no formato que o React espera de uma ref de função. */
export function publicarAltura(faixa: HTMLElement, variavel: `--${string}`): () => void {
  const raiz = faixa.ownerDocument.documentElement;
  const observador = new ResizeObserver(() => {
    raiz.style.setProperty(variavel, `${Math.ceil(faixa.getBoundingClientRect().height)}px`);
  });
  observador.observe(faixa, { box: "border-box" });
  return () => {
    observador.disconnect();
    raiz.style.removeProperty(variavel);
  };
}
