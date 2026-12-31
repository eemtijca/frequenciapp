// Área de toque real de um controle: a caixa visível somada ao ::after que a expande.
import type { Locator } from "@playwright/test";

export interface AreaToque {
  width: number;
  height: number;
  /** Os quatro cantos da área respondem pelo controle, sem vizinho por cima. */
  recebeToque: boolean;
}

export async function medirAreaToque(controle: Locator): Promise<AreaToque> {
  await controle.scrollIntoViewIfNeeded();
  return controle.evaluate((el) => {
    const caixa = el.getBoundingClientRect();
    const expandida = getComputedStyle(el, "::after");
    const width = Math.max(caixa.width, Number.parseFloat(expandida.width) || 0);
    const height = Math.max(caixa.height, Number.parseFloat(expandida.height) || 0);
    const centroX = caixa.x + caixa.width / 2;
    const centroY = caixa.y + caixa.height / 2;
    const cantos = [-1, 1].flatMap((x) =>
      [-1, 1].map((y) => [centroX + x * (width / 2 - 2), centroY + y * (height / 2 - 2)] as const),
    );
    return {
      width,
      height,
      recebeToque: cantos.every(([x, y]) => el.contains(document.elementFromPoint(x, y))),
    };
  });
}
