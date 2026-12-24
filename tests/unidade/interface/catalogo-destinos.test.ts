// Catálogo da navegação: textos completos, ícones únicos e nomes acessíveis sem repetição.
import { describe, expect, it } from "vitest";
import {
  CATALOGO_BI,
  CATALOGO_CADASTROS,
  CATALOGO_CONFIGURACOES,
  CATALOGO_RELATORIOS,
  CATALOGO_VISOES,
  type EntradaCatalogo,
} from "@/components/layout/catalogo-destinos";

const destinos: [string, EntradaCatalogo][] = [
  ...Object.entries(CATALOGO_VISOES).map(
    ([v, e]) => [`visao ${v}`, e] as [string, EntradaCatalogo],
  ),
  ...Object.entries(CATALOGO_RELATORIOS).map(
    ([v, e]) => [`relatorio ${v}`, e] as [string, EntradaCatalogo],
  ),
  ["bi", CATALOGO_BI],
  ...Object.entries(CATALOGO_CADASTROS).map(
    ([v, e]) => [`cadastro ${v}`, e] as [string, EntradaCatalogo],
  ),
  ...Object.entries(CATALOGO_CONFIGURACOES).map(
    ([v, e]) => [`configuracao ${v}`, e] as [string, EntradaCatalogo],
  ),
];

function repetidos(chave: (entrada: EntradaCatalogo) => string) {
  const porValor = new Map<string, string[]>();
  for (const [nome, entrada] of destinos) {
    porValor.set(chave(entrada), [...(porValor.get(chave(entrada)) ?? []), nome]);
  }
  return [...porValor].filter(([, nomes]) => nomes.length > 1);
}

describe("catálogo de destinos", () => {
  it("não repete ícone entre destinos", () => {
    expect(repetidos(({ icone }) => icone)).toEqual([]);
  });

  it("só repete nome acessível em Alunos, que nunca aparece duas vezes para a mesma conta", () => {
    expect(repetidos(({ acessivel, titulo }) => acessivel ?? titulo)).toEqual([
      ["Alunos", ["visao alunos", "cadastro alunos"]],
    ]);
  });

  it.each(destinos)("%s tem título, subtítulo curto e ícone", (_nome, entrada) => {
    expect(entrada.titulo.trim()).not.toBe("");
    expect(entrada.icone.trim()).not.toBe("");
    expect(entrada.subtitulo.trim()).not.toBe("");
    expect(entrada.subtitulo.length).toBeLessThanOrEqual(28);
    expect(entrada.subtitulo).not.toBe(entrada.titulo);
  });
});
