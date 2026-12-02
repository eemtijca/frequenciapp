import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const arquivo = resolve(process.cwd(), "docs/adr/092-manutencao-protegida-em-go.md");

describe("links do ADR-092", () => {
  it("resolve todos os destinos relativos", () => {
    const texto = readFileSync(arquivo, "utf8");
    const quebrados: string[] = [];
    for (const achado of texto.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      const destino = (achado[1] ?? "").split("#", 1)[0]?.trim() ?? "";
      if (destino === "" || destino.includes("://") || destino.startsWith("mailto:")) continue;
      const alvo = isAbsolute(destino) ? destino : resolve(dirname(arquivo), destino);
      if (!existsSync(alvo)) quebrados.push(destino);
    }
    expect(quebrados).toEqual([]);
  });
});
