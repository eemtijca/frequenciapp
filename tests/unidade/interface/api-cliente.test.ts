// Cliente HTTP do navegador: corpo lido, recusa do servidor e resposta que não veio do aplicativo.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErroApi, pedir } from "@/lib/api-cliente";
import { estadoDeErro } from "@/lib/estado-http";

function responder(corpo: string, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(corpo, { status })),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("pedir", () => {
  it("devolve o corpo da resposta", async () => {
    responder('{"turmas":[]}');
    await expect(pedir("/api/turmas")).resolves.toEqual({ turmas: [] });
  });

  it("trata um 200 sem JSON como falta de conexão, e não como resposta vazia", async () => {
    responder("<!doctype html><title>Entre na rede</title>");
    const falha = await pedir("/api/turmas").catch((excecao: unknown) => excecao);
    expect(falha).toBeInstanceOf(Error);
    expect(falha).not.toBeInstanceOf(ErroApi);
    expect(estadoDeErro(falha)).toBe("offline");
  });

  it("leva o texto, o código e o conflito da recusa", async () => {
    responder('{"error":"Já foi salva.","codigo":"REVISAO","conflito":true,"revisao":3}', 409);
    await expect(pedir("/api/frequencias")).rejects.toMatchObject({
      name: "ErroApi",
      message: "Já foi salva.",
      status: 409,
      codigo: "REVISAO",
      conflito: true,
      corpo: { revisao: 3 },
    });
  });

  it("usa o texto padrão quando a recusa não traz JSON", async () => {
    responder("Bad gateway", 502);
    await expect(pedir("/api/turmas")).rejects.toMatchObject({
      name: "ErroApi",
      message: "Não foi possível concluir a operação.",
      status: 502,
      conflito: false,
    });
  });
});
