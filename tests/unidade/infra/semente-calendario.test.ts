// Confere o ano e os dias letivos que a semente de demonstração simula conforme a data.
import { describe, expect, it } from "vitest";

// @ts-expect-error: o calendário da semente é JavaScript sem declaração de tipos.
import { anoDaSemente, diaDaEscola, diasLetivos } from "../../../scripts/seed/calendario.mjs";

const FUSO = "America/Fortaleza";

describe("calendário da semente", () => {
  it("simula o ano anterior até a véspera do primeiro dia letivo", () => {
    expect(anoDaSemente("2027-01-01")).toBe(2026);
    expect(anoDaSemente("2027-01-31")).toBe(2026);
    expect(anoDaSemente("2027-02-01")).toBe(2027);
    expect(anoDaSemente("2027-12-31")).toBe(2027);
  });

  it("espera a segunda-feira quando fevereiro começa no fim de semana", () => {
    expect(anoDaSemente("2026-02-01")).toBe(2025);
    expect(anoDaSemente("2026-02-02")).toBe(2026);
  });

  it("segue o dia da escola na noite de 31 de janeiro, quando em Greenwich já é fevereiro", () => {
    const noite = new Date("2027-02-01T01:30:00Z");

    expect(diaDaEscola(noite, FUSO)).toBe("2027-01-31");
    expect(anoDaSemente(diaDaEscola(noite, FUSO))).toBe(2026);
  });

  it("não cria à noite a chamada do dia seguinte", () => {
    const noite = new Date("2026-09-11T01:30:00Z");

    expect(diasLetivos(2026, diaDaEscola(noite, FUSO)).at(-1)).toBe("2026-09-10");
  });

  it("encerra o ano antes do Natal e pula feriados e recesso", () => {
    const dias = diasLetivos(2026, "2027-01-01");

    expect(dias[0]).toBe("2026-02-02");
    expect(dias.at(-1)).toBe("2026-12-18");
    expect(dias).not.toContain("2026-09-07");
    expect(dias.filter((dia: string) => dia >= "2026-07-01" && dia <= "2026-07-19")).toEqual([]);
  });
});
