// Quantidades, taxas e iniciais como o aplicativo as escreve.

/** Quantidade com o substantivo no número certo, como "1 falta" e "3 faltas". */
export function contar(quantidade: number, singular: string, plural = `${singular}s`): string {
  return `${quantidade} ${quantidade === 1 ? singular : plural}`;
}

/** Primeira letra maiúscula, para nomes de dia e de mês em início de frase. */
export function comMaiuscula(texto: string): string {
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

const TAXA = new Intl.NumberFormat("pt-BR", {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** Fração como percentual com uma casa, por exemplo "6,9%". */
export function rotuloTaxa(fracao: number): string {
  return TAXA.format(fracao);
}
