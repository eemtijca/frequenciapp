// Regras e validação dos botões configuráveis da barra inferior móvel por classe de usuário.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/infra/ambiente", () => ({ ambiente: { fuso: "America/Fortaleza" } }));
vi.mock("@/infra/banco", () => ({ banco: () => ({}) }));

import { esquemaAtualizarConfiguracoes } from "@/application/configuracoes";
import {
  BARRA_INFERIOR_PADRAO,
  botoesAtivosDaBarra,
  clonarBarraInferiorPadrao,
  normalizarBarraInferior,
  problemaNaBarraInferior,
} from "@/domain/barra-inferior";
import { CONFIGURACOES_PADRAO } from "@/domain/frequencia";

describe("barra inferior configurável", () => {
  it("mantém os padrões de fábrica atuais para cada classe da equipe", () => {
    expect(BARRA_INFERIOR_PADRAO).toEqual({
      ADMIN: ["painel", "chamada", "chamada-parcial"],
      COORDENACAO: ["painel", "chamada", "chamada-parcial"],
      SECRETARIA: ["painel", "relatorios"],
    });
    expect(CONFIGURACOES_PADRAO.barraInferior).toEqual(BARRA_INFERIOR_PADRAO);
  });

  it("normaliza valores nulos, parciais, duplicados, proibidos e excedentes", () => {
    expect(normalizarBarraInferior(null)).toEqual(BARRA_INFERIOR_PADRAO);
    expect(normalizarBarraInferior(undefined)).toEqual(BARRA_INFERIOR_PADRAO);
    expect(normalizarBarraInferior({})).toEqual(BARRA_INFERIOR_PADRAO);

    expect(
      normalizarBarraInferior({
        ADMIN: ["painel", "alunos", "painel", "gestao", "relatorios", "horarios", "saidas"],
        SECRETARIA: ["chamada", "relatorios", "provas"],
      }),
    ).toEqual({
      ADMIN: ["painel", "gestao", "relatorios", "horarios"],
      COORDENACAO: ["painel", "chamada", "chamada-parcial"],
      SECRETARIA: ["relatorios", "provas"],
    });
  });

  it("resolve os botões ativos respeitando ordem, permissões e recursos desligados", () => {
    const configuracao = {
      ...clonarBarraInferiorPadrao(),
      ADMIN: ["gestao", "saidas", "provas", "painel"] as typeof BARRA_INFERIOR_PADRAO.ADMIN,
      COORDENACAO: [] as typeof BARRA_INFERIOR_PADRAO.COORDENACAO,
    };

    expect(
      botoesAtivosDaBarra("ADMIN", configuracao, [
        "painel",
        "chamada",
        "chamada-parcial",
        "horarios",
        "relatorios",
        "gestao",
      ]),
    ).toEqual(["gestao", "painel"]);

    expect(
      botoesAtivosDaBarra("ADMIN", configuracao, ["painel", "saidas", "provas", "gestao"]),
    ).toEqual(["gestao", "saidas", "provas", "painel"]);

    expect(botoesAtivosDaBarra("COORDENACAO", configuracao, ["painel", "chamada"])).toEqual([]);
    expect(botoesAtivosDaBarra("DIRETOR_TURMA", configuracao, ["painel"])).toEqual([]);
  });

  it("detecta problemas de quantidade, duplicidade e permissão", () => {
    expect(problemaNaBarraInferior("ADMIN", ["painel", "chamada"])).toBeNull();
    expect(problemaNaBarraInferior("ADMIN", [])).toBeNull();
    expect(
      problemaNaBarraInferior("ADMIN", [
        "painel",
        "chamada",
        "chamada-parcial",
        "relatorios",
        "gestao",
      ]),
    ).toContain("no máximo 4");
    expect(problemaNaBarraInferior("COORDENACAO", ["painel", "painel"])).toContain(
      "apenas uma vez",
    );
    expect(problemaNaBarraInferior("COORDENACAO", ["gestao"])).toContain("não está disponível");
    expect(problemaNaBarraInferior("ADMIN", ["alunos"])).toContain("não está disponível");
    expect(problemaNaBarraInferior("SECRETARIA", ["chamada"])).toContain("não está disponível");
  });

  it("valida atualizações parciais e completas no esquema de configurações", () => {
    expect(
      esquemaAtualizarConfiguracoes.parse({
        barraInferior: {
          COORDENACAO: ["chamada", "saidas", "alunos", "relatorios"],
        },
      }).barraInferior,
    ).toEqual({
      COORDENACAO: ["chamada", "saidas", "alunos", "relatorios"],
    });

    expect(
      esquemaAtualizarConfiguracoes.parse({
        barraInferior: {
          ADMIN: [],
          COORDENACAO: ["painel"],
          SECRETARIA: ["painel", "provas"],
        },
      }).barraInferior,
    ).toEqual({
      ADMIN: [],
      COORDENACAO: ["painel"],
      SECRETARIA: ["painel", "provas"],
    });

    expect(esquemaAtualizarConfiguracoes.safeParse({ barraInferior: {} }).success).toBe(false);
    expect(
      esquemaAtualizarConfiguracoes.safeParse({
        barraInferior: { DIRETOR_TURMA: ["painel"] },
      }).success,
    ).toBe(false);
    expect(
      esquemaAtualizarConfiguracoes.safeParse({
        barraInferior: { OUTRO: ["painel"] },
      }).success,
    ).toBe(false);
    expect(
      esquemaAtualizarConfiguracoes.safeParse({
        barraInferior: {
          ADMIN: ["painel", "chamada", "chamada-parcial", "relatorios", "gestao"],
        },
      }).success,
    ).toBe(false);
    expect(
      esquemaAtualizarConfiguracoes.safeParse({
        barraInferior: { ADMIN: ["painel", "painel"] },
      }).success,
    ).toBe(false);
    expect(
      esquemaAtualizarConfiguracoes.safeParse({
        barraInferior: { SECRETARIA: ["chamada"] },
      }).success,
    ).toBe(false);
  });
});
