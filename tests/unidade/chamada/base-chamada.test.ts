// Ordem da base histórica nas consultas: criação decrescente e identificador crescente.
import { expect, it } from "vitest";
import { ORDEM_BASE_CHAMADA } from "@/domain/base-chamada";

it("compartilha a ordem estável aceita pelas consultas", () => {
  expect(ORDEM_BASE_CHAMADA).toEqual([{ criadoEm: "desc" }, { id: "asc" }]);
});
