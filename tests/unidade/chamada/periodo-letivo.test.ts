// Período letivo: quais datas recusam registro novo e como isso aparece nos resumos.
import { describe, expect, it, vi } from "vitest";
import { bloqueioDoPeriodo } from "@/domain/calendario-letivo";
import { esquemaPeriodoLetivo } from "@/application/calendario-letivo";

vi.mock("@/infra/banco", () => ({ banco: vi.fn() }));
vi.mock("@/infra/transacoes", () => ({ comTransacao: vi.fn() }));
vi.mock("@/infra/auditoria", () => ({ auditar: vi.fn() }));
vi.mock("@/infra/trava-planilha-frequencia", () => ({}));

const periodos = [{ ano: 2026, inicio: "2026-02-02", fim: "2026-12-22" }];

describe("bloqueio pelo período letivo", () => {
  it("aceita os dois extremos e recusa o que fica fora deles", () => {
    expect(bloqueioDoPeriodo(periodos, "2026-02-02")).toBeNull();
    expect(bloqueioDoPeriodo(periodos, "2026-12-22")).toBeNull();
    expect(bloqueioDoPeriodo(periodos, "2026-02-01")).toContain("começa em 02/02/2026");
    expect(bloqueioDoPeriodo(periodos, "2026-12-23")).toContain("terminou em 22/12/2026");
  });

  it("mantém o ano seguinte fechado até ele ter o próprio período", () => {
    expect(bloqueioDoPeriodo(periodos, "2027-01-04")).toContain("ainda não foi cadastrado");
    const doisAnos = [...periodos, { ano: 2027, inicio: "2027-02-01", fim: "2027-12-21" }];
    expect(bloqueioDoPeriodo(doisAnos, "2027-02-01")).toBeNull();
  });

  it("não restringe anos anteriores ao primeiro cadastro nem a escola sem período", () => {
    expect(bloqueioDoPeriodo(periodos, "2025-12-30")).toBeNull();
    expect(bloqueioDoPeriodo([], "2026-12-23")).toBeNull();
  });

  it("recusa período invertido, data inexistente ou de outro ano", () => {
    const valido = periodos[0];
    expect(esquemaPeriodoLetivo.safeParse(valido).success).toBe(true);
    for (const troca of [{ fim: "2026-02-01" }, { fim: "2027-01-10" }, { inicio: "2026-02-30" }]) {
      expect(esquemaPeriodoLetivo.safeParse({ ...valido, ...troca }).success).toBe(false);
    }
  });
});
