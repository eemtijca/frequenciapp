// Tokens de layout da fundação visual: breakpoints, larguras e medidas
// do sistema de design, incluindo o alvo mínimo de toque.
import { describe, expect, it } from "vitest";
import { BREAKPOINTS, RAIOS, TOKENS_LAYOUT } from "@/theme/layout";
import { tema } from "@/theme/tema";

describe("tokens de layout", () => {
  it("usa os breakpoints customizados", () => {
    expect(BREAKPOINTS).toEqual({ xs: 0, sm: 640, md: 768, lg: 1024, xl: 1280 });
    expect(tema.breakpoints.values).toEqual(BREAKPOINTS);
  });

  it("fixa as larguras de conteúdo, gaveta e barra", () => {
    expect(TOKENS_LAYOUT.largura).toEqual({ leitura: 1024, gestao: 1152, excepcional: 1280 });
    expect(TOKENS_LAYOUT.gaveta).toBe(240);
    expect(TOKENS_LAYOUT.barra.celular).toBe(56);
    expect(TOKENS_LAYOUT.barra.desktop).toBe(64);
    expect(TOKENS_LAYOUT.navegacao).toBe(48);
  });

  it("fixa as medidas de tabela, diálogo e cartão", () => {
    expect(TOKENS_LAYOUT.tabela).toEqual({
      cabecalho: 40,
      linha: 52,
      padding: 24,
      paddingCelular: 16,
      paddingVertical: 16,
      paddingCabecalho: 12,
    });
    expect(TOKENS_LAYOUT.dialogo).toEqual({ larguraMaxima: 560, padding: 24, raio: 24 });
    expect(TOKENS_LAYOUT.cartao).toEqual({ padding: 24, paddingCelular: 16, raio: 16 });
    expect(RAIOS.controle).toBe(8);
    expect(RAIOS.dialogo).toBe(24);
  });

  it("fixa as medidas de campos, botões, ícones e alvos de toque", () => {
    expect(TOKENS_LAYOUT.campo).toEqual({ medio: 40, pequeno: 36, raio: 8, foco: 2 });
    expect(TOKENS_LAYOUT.botao).toEqual({ pequeno: 36, medio: 40, grande: 44 });
    expect(TOKENS_LAYOUT.icone).toBe(18);
    expect(TOKENS_LAYOUT.alvoToque).toBe(48);
  });

  it("fixa as alturas de lista e a grade de espaçamento", () => {
    expect(TOKENS_LAYOUT.lista).toEqual({ umaLinha: 48, duasLinhas: 64, tresLinhas: 72 });
    expect(TOKENS_LAYOUT.espacamentos).toEqual([4, 8, 12, 16, 24, 32]);
  });
});
