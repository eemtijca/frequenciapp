// Quantidades, taxas e iniciais escritas do mesmo jeito em todo o aplicativo.
import { describe, expect, it } from "vitest";
import { comMaiuscula, contar, rotuloTaxa } from "@/domain/texto";

describe("texto da interface", () => {
  it("concorda o substantivo com a quantidade", () => {
    expect([0, 1, 2].map((quantidade) => contar(quantidade, "falta"))).toEqual([
      "0 faltas",
      "1 falta",
      "2 faltas",
    ]);
    expect(contar(2, "saída por aula", "saídas por aula")).toBe("2 saídas por aula");
  });

  it("põe maiúscula só na primeira letra", () => {
    expect(comMaiuscula("quarta-feira")).toBe("Quarta-feira");
    expect(comMaiuscula("")).toBe("");
  });

  it("escreve a taxa com uma casa", () => {
    expect([0, 0.0689, 0.2].map(rotuloTaxa)).toEqual(["0,0%", "6,9%", "20,0%"]);
  });
});
