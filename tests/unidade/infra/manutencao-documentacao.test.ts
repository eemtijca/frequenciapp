// Guarda o contrato documental das skills de manutenção e da ADR vigente.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RAIZ = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

async function ler(caminho: string): Promise<string> {
  return readFile(path.join(RAIZ, caminho), "utf8");
}

describe("documentação de manutenção", () => {
  it("remove a CLI de laboratório e códigos antigos das skills e do AGENTS", async () => {
    const arquivos = [
      ".agents/skills/frequenciapp-manutencao/SKILL.md",
      ".agents/skills/frequenciapp-manutencao/references/comandos.md",
      ".agents/skills/frequenciapp-backup-restauracao/SKILL.md",
      "AGENTS.md",
    ];
    for (const arquivo of arquivos) {
      const conteudo = await ler(arquivo);
      for (const proibido of [
        "manutencao-lab",
        "frequenciapp-manutencao-lab",
        "backup criar",
        "backup listar",
        "backup conciliar",
        "código 5",
        "código 7",
        "codigo 5",
        "codigo 7",
      ]) {
        expect(conteudo, `${arquivo} contém ${proibido}`).not.toContain(proibido);
      }
    }
  });

  it("mantém a versão mínima das skills coerente com o binário", async () => {
    const fonte = await ler("manutencao/cmd/frequenciapp-manutencao/main.go");
    const encontrado = fonte.match(/versaoBinario\s*=\s*"([^"]+)"/);
    expect(encontrado?.[1]).toBeTruthy();
    const versao = encontrado?.[1] ?? "";
    for (const arquivo of [
      ".agents/skills/frequenciapp-manutencao/SKILL.md",
      ".agents/skills/frequenciapp-backup-restauracao/SKILL.md",
    ]) {
      expect(await ler(arquivo), arquivo).toContain(`cli-minima: "${versao}"`);
    }
  });

  it("registra a ADR-100 substituindo as ADRs 092 a 097 e o runbook manual", async () => {
    const adr = await ler("docs/adr/100-manutencao-minima-em-tres-modulos.md");
    expect(adr).toContain("Substitui as ADRs 092 a 097");
    const nomes = await readdir(path.join(RAIZ, "docs/adr"));
    for (const numero of ["092", "093", "094", "095", "096", "097"]) {
      const nome = nomes.find((item) => item.startsWith(`${numero}-`));
      expect(nome, numero).toBeTruthy();
      const texto = await ler(`docs/adr/${nome}`);
      expect(texto, nome).toContain("ADR-100");
      expect(texto, nome).toContain("100-manutencao-minima-em-tres-modulos.md");
    }
    const modulo = await ler("manutencao/README.md");
    expect(modulo).toContain("### Restaurar em produção (manual)");
    expect(await ler("docs/backup-servidor.md")).toContain(
      "../manutencao/README.md#restaurar-em-produção-manual",
    );
  });
});
