// A área de provas específicas começa oculta e a configuração aceita ligar ou desligar.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/infra/ambiente", () => ({ ambiente: { fuso: "America/Fortaleza" } }));
vi.mock("@/infra/banco", () => ({ banco: () => ({}) }));

import { esquemaAtualizarConfiguracoes } from "@/application/configuracoes";
import { CONFIGURACOES_PADRAO } from "@/domain/frequencia";

describe("provas na navegação", () => {
  it("começa oculta", () => {
    expect(CONFIGURACOES_PADRAO.provasNaNavegacao).toBe(false);
  });

  it("aceita ligar e desligar no corpo parcial", () => {
    expect(esquemaAtualizarConfiguracoes.parse({ provasNaNavegacao: true }).provasNaNavegacao).toBe(
      true,
    );
    expect(
      esquemaAtualizarConfiguracoes.parse({ provasNaNavegacao: false }).provasNaNavegacao,
    ).toBe(false);
  });

  it("recusa um valor que não é booleano", () => {
    expect(esquemaAtualizarConfiguracoes.safeParse({ provasNaNavegacao: "sim" }).success).toBe(
      false,
    );
  });
});
