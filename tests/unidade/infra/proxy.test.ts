// Confere o CSP: script do seletor do Google Planilhas e imagens só do próprio servidor e dos tiles do mapa.
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";

describe("CSP do seletor de planilhas", () => {
  it("permite carregar o script oficial do Google Picker", () => {
    const resposta = proxy(new NextRequest("http://localhost:3000/"));
    const csp = resposta.headers.get("Content-Security-Policy");

    expect(csp).toMatch(/script-src[^;]*https:\/\/apis\.google\.com/);
  });
});

describe("CSP do mapa de locais de prova", () => {
  const diretiva = (csp: string | null, nome: string) =>
    csp
      ?.split(";")
      .map((parte) => parte.trim())
      .find((parte) => parte.startsWith(`${nome} `));

  it("libera imagens do servidor de tiles do OpenStreetMap e de nenhum outro destino externo", () => {
    const csp = proxy(new NextRequest("http://localhost:3000/")).headers.get(
      "Content-Security-Policy",
    );
    expect(diretiva(csp, "img-src")).toBe(
      "img-src 'self' data: blob: https://tile.openstreetmap.org",
    );
  });

  it("não abre conexões de dados para o OpenStreetMap", () => {
    const csp = proxy(new NextRequest("http://localhost:3000/")).headers.get(
      "Content-Security-Policy",
    );
    expect(diretiva(csp, "connect-src")).not.toContain("openstreetmap");
    expect(csp).not.toMatch(/nominatim/i);
  });
});

describe("identificador de requisição", () => {
  it("aceita ID opaco recebido e devolve o mesmo cabeçalho", () => {
    const id = "123e4567-e89b-48ab-9abc-123456789abc";
    const resposta = proxy(
      new NextRequest("http://localhost:3000/api/saude", { headers: { "x-request-id": id } }),
    );
    expect(resposta.headers.get("X-Request-ID")).toBe(id);
  });

  it("substitui cabeçalho forjado e ainda devolve na recusa por CSRF", () => {
    const resposta = proxy(
      new NextRequest("http://localhost:3000/api/frequencias", {
        method: "POST",
        headers: { "x-request-id": "valor-com aspas e espaço", "sec-fetch-site": "cross-site" },
      }),
    );
    const id = resposta.headers.get("X-Request-ID");
    expect(resposta.status).toBe(403);
    expect(id).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{15,63}$/);
    expect(id).not.toBe("valor-com aspas e espaço");
  });
});
