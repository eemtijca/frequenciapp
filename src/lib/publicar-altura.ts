// Publica a altura de uma faixa fixa em uma variável CSS da raiz, para a tela reservar o espaço dela.

type Variavel = `--${string}`;

/** Faixa que publicou cada variável: a que ficou em uma tela escondida não apaga a da tela aberta. */
const donas = new Map<Variavel, HTMLElement>();

/** Devolve a limpeza, no formato que o React espera de uma ref de função. */
export function publicarAltura(
  faixa: HTMLElement,
  variavel: Variavel,
  aoMudar?: () => void,
): () => void {
  const raiz = faixa.ownerDocument.documentElement;
  function retirar() {
    if (donas.get(variavel) !== faixa) return;
    donas.delete(variavel);
    raiz.style.removeProperty(variavel);
  }
  const observador = new ResizeObserver(() => {
    const altura = Math.ceil(faixa.getBoundingClientRect().height);
    if (altura === 0) return retirar();
    donas.set(variavel, faixa);
    raiz.style.setProperty(variavel, `${altura}px`);
    aoMudar?.();
  });
  observador.observe(faixa, { box: "border-box" });
  return () => {
    observador.disconnect();
    retirar();
  };
}
