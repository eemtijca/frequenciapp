// Estilo e escala compartilhados sem carregar a biblioteca dos gráficos.

/** Eixo percentual com teto e marcas redondas, de 10 em 10 ou de 20 em 20. */
export function escalaPercentual(maximo: number): { teto: number; marcas: number[] } {
  const passo = maximo <= 50 ? 10 : 20;
  const teto = Math.max(passo, Math.ceil(maximo / passo) * passo);
  const marcas: number[] = [];
  for (let marca = 0; marca <= teto; marca += passo) marcas.push(marca);
  return { teto, marcas };
}
