// Preferência local da folha "Mais": padrão, valores aceitos e conteúdo adulterado.
import { describe, expect, it } from "vitest";
import {
  PREFERENCIA_PADRAO,
  normalizarPreferencia,
} from "@/components/layout/preferencia-folha-mais";

describe("preferência da folha Mais", () => {
  it("começa em lista, com três colunas para quando a grade for escolhida", () => {
    expect(PREFERENCIA_PADRAO).toEqual({ layout: "lista", colunas: 3 });
    expect(normalizarPreferencia(null)).toEqual(PREFERENCIA_PADRAO);
  });

  it("aceita as escolhas conhecidas", () => {
    expect(normalizarPreferencia('{"layout":"grade","colunas":2}')).toEqual({
      layout: "grade",
      colunas: 2,
    });
  });

  it.each(["", "lista", "{", "null", "[]", "3", '{"layout":"mosaico","colunas":7}'])(
    "volta ao padrão com %j",
    (gravado) => {
      expect(normalizarPreferencia(gravado)).toEqual(PREFERENCIA_PADRAO);
    },
  );

  it("aproveita o campo válido quando o outro é inválido", () => {
    expect(normalizarPreferencia('{"layout":"grade","colunas":"2"}')).toEqual({
      layout: "grade",
      colunas: 3,
    });
    expect(normalizarPreferencia('{"layout":1,"colunas":2}')).toEqual({
      layout: "lista",
      colunas: 2,
    });
  });
});
