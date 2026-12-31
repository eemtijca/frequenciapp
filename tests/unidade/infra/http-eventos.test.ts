// Integra o adaptador de rotas ao contrato de eventos sem exigir banco nem rede.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({ cabecalhos: new Map<string, string>() }));

vi.mock("next/headers", () => ({
  headers: async () => ({ get: (nome: string) => estado.cabecalhos.get(nome) ?? null }),
}));
vi.mock("@/infra/ambiente", () => ({ ambiente: { authSecret: "segredo-sintetico-http-eventos" } }));
vi.mock("@/application/sessao", () => ({ identidadeAtual: vi.fn() }));

import { encerrarEscritoresDeEventos } from "@/infra/eventos-api";
import { executarRota, json } from "@/infra/http";

const pastas: string[] = [];
const id = "123e4567-e89b-48ab-9abc-123456789abc";

afterEach(async () => {
  delete process.env.LOGS_API_ARQUIVO;
  estado.cabecalhos.clear();
  await encerrarEscritoresDeEventos();
  await Promise.all(pastas.splice(0).map((pasta) => rm(pasta, { recursive: true, force: true })));
});

describe("eventos emitidos por executarRota", () => {
  it("correlaciona sucesso e erro pelo mesmo cabeçalho e não grava a exceção", async () => {
    const pasta = await mkdtemp(path.join(tmpdir(), "http-eventos-"));
    pastas.push(pasta);
    process.env.LOGS_API_ARQUIVO = path.join(pasta, "eventos.jsonl");
    estado.cabecalhos.set("x-request-id", id);
    estado.cabecalhos.set("x-frequenciapp-rota", "/api/frequencias");
    estado.cabecalhos.set("x-frequenciapp-metodo", "POST");

    const sucesso = await executarRota(async () => json({ ok: true }, 201));
    const falha = await executarRota(async () => {
      throw new Error("MARCADOR-NAO-SERIALIZAR");
    });
    await encerrarEscritoresDeEventos();

    expect(sucesso.status).toBe(201);
    expect(falha.status).toBe(500);
    const linhas = (await readFile(process.env.LOGS_API_ARQUIVO, "utf8"))
      .trim()
      .split("\n")
      .map((linha) => JSON.parse(linha) as Record<string, unknown>);
    expect(linhas).toHaveLength(2);
    expect(linhas[0]).toMatchObject({
      origem: "aplicacao",
      request_id: id,
      metodo: "POST",
      rota: "/api/frequencias",
      status: 201,
    });
    expect(linhas[1]).toMatchObject({
      request_id: id,
      status: 500,
      etapa: "aplicacao",
      categoria: "erro_interno",
    });
    expect(JSON.stringify(linhas)).not.toContain("MARCADOR-NAO-SERIALIZAR");
  });
});
