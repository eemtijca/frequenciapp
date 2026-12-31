// Catálogo de justificativas: ordenação, rótulos e validação por catálogo.
import { describe, expect, it } from "vitest";
import {
  JUSTIFICATIVAS_PADRAO,
  ordenarPorRotulo,
  rotuloJustificativa,
  type Justificativa,
} from "@/domain/frequencia";

const catalogoCustom: Justificativa[] = [
  { codigo: "Z", rotulo: "Zelo" },
  { codigo: "A", rotulo: "Água" },
  { codigo: "D", rotulo: "Doente" },
  { codigo: "C", rotulo: "Consulta" },
];

describe("ordenarPorRotulo", () => {
  it("ordena pelo rótulo em português, sem diferenciar caixa", () => {
    const ordenado = ordenarPorRotulo(catalogoCustom).map((item) => item.rotulo);
    expect(ordenado).toEqual(["Água", "Consulta", "Doente", "Zelo"]);
  });
  it("não altera a lista original", () => {
    const copia = [...catalogoCustom];
    ordenarPorRotulo(catalogoCustom);
    expect(catalogoCustom).toEqual(copia);
  });
});

describe("catálogo configurável", () => {
  it("resolve o rótulo no catálogo informado", () => {
    expect(rotuloJustificativa("A", catalogoCustom)).toBe("Água");
    expect(rotuloJustificativa("X", catalogoCustom)).toBe("");
  });
  it("usa o catálogo padrão quando nenhum é informado", () => {
    expect(rotuloJustificativa("Dat")).toBe("Doente com atestado");
    expect(JUSTIFICATIVAS_PADRAO).toHaveLength(12);
  });
});
