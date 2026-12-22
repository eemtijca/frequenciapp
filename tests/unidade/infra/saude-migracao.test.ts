// Confere que a saúde faz a sondagem simples do banco e não expõe detalhes internos.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/saude/route";

const consultas = vi.hoisted(() => ({ simples: vi.fn() }));
vi.mock("@/infra/banco", () => ({
  banco: () => ({ $queryRaw: consultas.simples }),
}));
vi.mock("@/infra/versao", () => ({ COMMIT: "a".repeat(40), VERSAO: "teste" }));

describe("saúde da aplicação", () => {
  beforeEach(() => {
    consultas.simples.mockReset().mockResolvedValue([]);
  });

  it("consulta o banco com a sondagem simples", async () => {
    const resposta = await GET();
    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toEqual({ ok: true, commit: "a".repeat(40), versao: "teste" });
    expect(consultas.simples).toHaveBeenCalledOnce();
  });

  it("recusa a saúde sem expor o detalhe interno quando o banco falha", async () => {
    consultas.simples.mockRejectedValueOnce(new Error("detalhe interno sintético"));
    const resposta = await GET();
    expect(resposta.status).toBe(503);
    expect(await resposta.text()).not.toContain("detalhe interno");
  });
});
