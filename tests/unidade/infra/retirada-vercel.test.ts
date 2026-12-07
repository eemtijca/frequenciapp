// Protege a retirada do caminho Vercel de workflows e configuração versionados.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("retirada do caminho Vercel", () => {
  it("não mantém workflow de deploy, DDL ou fallback de domínio", () => {
    const pasta = ".github/workflows";
    for (const nome of readdirSync(pasta).filter((arquivo) => arquivo.endsWith(".yml"))) {
      const texto = readFileSync(join(pasta, nome), "utf8");
      expect(texto, nome).not.toMatch(/vercel|VERCEL_TOKEN|DIRECT_URL_PROD|frequenciappjca/i);
    }
    expect(existsSync(join(pasta, "implantacao.yml"))).toBe(false);
    expect(existsSync(join(pasta, "migracoes.yml"))).toBe(false);
  });

  it("não mantém configuração ou dependência Vercel", () => {
    expect(existsSync("vercel.json")).toBe(false);
    const pacote = JSON.parse(readFileSync("package.json", "utf8")) as {
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pacote.scripts?.["vercel-build"]).toBeUndefined();
    expect(pacote.devDependencies?.vercel).toBeUndefined();
  });
});
