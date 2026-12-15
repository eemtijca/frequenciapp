// Registra apenas os diálogos nativos abertos para os portais e avisos da interface.
const modais: HTMLDialogElement[] = [];
const ouvintes = new Set<() => void>();

export function obterModalAtivo(): HTMLDialogElement | null {
  return modais.at(-1) ?? null;
}

export function assinarCamadaModal(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  return () => ouvintes.delete(ouvinte);
}

export function registrarModal(dialogo: HTMLDialogElement): void {
  if (modais.includes(dialogo)) return;
  modais.push(dialogo);
  for (const ouvinte of ouvintes) ouvinte();
}

export function retirarModal(dialogo: HTMLDialogElement): void {
  const indice = modais.indexOf(dialogo);
  if (indice < 0) return;
  modais.splice(indice, 1);
  for (const ouvinte of ouvintes) ouvinte();
}

/** Mantém Popper e Menu dentro do diálogo, sem recortar na área rolável. */
export function obterRaizFlutuante(dialogo = obterModalAtivo()): HTMLElement | null {
  return (
    dialogo?.querySelector<HTMLElement>(":scope > [data-portais-modal]") ??
    dialogo ??
    (typeof document === "undefined" ? null : document.body)
  );
}
