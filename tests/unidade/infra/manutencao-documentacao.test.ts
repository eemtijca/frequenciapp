// Guarda o contrato documental das skills de manutenção, da ADR vigente e dos links relativos.
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RAIZ = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

async function ler(caminho: string): Promise<string> {
  return readFile(path.join(RAIZ, caminho), "utf8");
}

function normalizar(texto: string): string {
  return texto.replace(/\s+/g, " ").trim();
}

function linhasForaDeCodigo(texto: string): string[] {
  const saida: string[] = [];
  let dentro = false;
  for (const linha of texto.split("\n")) {
    if (/^\s*```/.test(linha)) {
      dentro = !dentro;
      continue;
    }
    if (!dentro) saida.push(linha);
  }
  return saida;
}

function titulosMarkdown(texto: string): string[] {
  return linhasForaDeCodigo(texto)
    .filter((linha) => /^#{1,6}\s+/.test(linha))
    .map((linha) =>
      linha
        .replace(/^#{1,6}\s+/, "")
        .replace(/\s+#+\s*$/, "")
        .trim(),
    );
}

function slugMarkdown(titulo: string): string {
  return titulo
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-");
}

interface LinkRelativo {
  link: string;
  alvo: string;
  ancora: string | null;
}

function linksRelativos(texto: string): LinkRelativo[] {
  const links: LinkRelativo[] = [];
  for (const linha of linhasForaDeCodigo(texto)) {
    for (const encontrado of linha.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const bruto = encontrado[1];
      if (!bruto || /^(?:https?:|mailto:|#)/.test(bruto)) continue;
      const [alvoBruto = "", ...resto] = bruto.split("#");
      const alvo = decodeURIComponent(alvoBruto);
      if (!alvo) continue;
      const ancora = resto.length > 0 ? decodeURIComponent(resto.join("#")) : null;
      links.push({ link: bruto, alvo, ancora });
    }
  }
  return links;
}

const DOCUMENTOS_COM_LINKS = [
  ".agents/skills/frequenciapp-manutencao/SKILL.md",
  ".agents/skills/frequenciapp-manutencao/references/comandos.md",
  ".agents/skills/frequenciapp-backup-restauracao/SKILL.md",
  "AGENTS.md",
  "manutencao/README.md",
  "docs/backup-servidor.md",
  "docs/restauracao-legado.md",
  "docs/controlador-manutencao.md",
  "docs/auto-hospedagem.md",
  "docs/observabilidade.md",
  "docs/dropbox-retencao.md",
  "docs/README.md",
];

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

  it("fixa a configuração nas chamadas da promoção e confirma a conciliação no terminal", async () => {
    const modulo = await ler("manutencao/README.md");
    const trecho = modulo.split("\n### Restaurar em produção (manual)\n")[1] ?? "";
    const procedimento = normalizar(trecho.split(/\n#{1,3}\s/)[0] ?? "");
    const chamadas = [
      ...procedimento.matchAll(
        /`((?:([^`\s]+) )?(situacao|verificar|backup|restaurar|atualizar conciliar) --[^`]+)`/g,
      ),
    ];
    expect([...new Set(chamadas.map((chamada) => chamada[3]))].sort()).toEqual([
      "atualizar conciliar",
      "backup",
      "restaurar",
      "situacao",
      "verificar",
    ]);
    for (const [, comando, executavel] of chamadas) {
      expect(executavel, comando).toBe("frequenciapp-manutencao");
      const configs = [...(comando ?? "").matchAll(/\s--config\s+(\S+)/g)];
      expect(
        configs.map((config) => config[1]),
        comando,
      ).toEqual(["CAMINHO"]);
    }
    const conciliar = chamadas.filter((chamada) => chamada[3] === "atualizar conciliar");
    expect(conciliar).toHaveLength(1);
    expect(conciliar[0]?.[1]).not.toMatch(/\s--(?:confirmar|json)(?:\s|$)/);
  });

  it("resolve arquivo e seção de cada link relativo a partir da origem", async () => {
    const problemas: string[] = [];
    for (const arquivo of DOCUMENTOS_COM_LINKS) {
      const texto = await ler(arquivo);
      for (const { link, alvo, ancora } of linksRelativos(texto)) {
        const destino = path.resolve(path.dirname(path.join(RAIZ, arquivo)), alvo);
        let valido = false;
        try {
          const info = await stat(destino);
          valido = info.isFile() || (info.isDirectory() && !ancora && alvo.endsWith("/"));
        } catch {
          valido = false;
        }
        if (!valido) {
          problemas.push(`${arquivo}: ${link} não resolve para um arquivo existente`);
          continue;
        }
        if (ancora && destino.endsWith(".md")) {
          const alvoTexto = await readFile(destino, "utf8");
          const secoes = new Set(titulosMarkdown(alvoTexto).map(slugMarkdown));
          if (!secoes.has(ancora)) {
            problemas.push(`${arquivo}: ${link} aponta para uma seção ausente`);
          }
        }
      }
    }
    expect(problemas).toEqual([]);
  });

  it("preserva a restauração legada, o registro de recuperação e o limite do recibo", async () => {
    const legado = await ler("docs/restauracao-legado.md");
    for (const texto of [
      "BACKUP_RETER_DIAS",
      "BACKUP_RETER_MINIMO",
      "BACKUP_RETER_REMOTO",
      "scripts/servidor/restaurar.sh",
      "--entrada -",
      "estação isolada",
      "Depois da restauração",
      "recuperacaoExercitada",
    ]) {
      expect(legado, texto).toContain(texto);
    }

    const controlador = normalizar(await ler("docs/controlador-manutencao.md"));
    expect(controlador).toContain("### Registro de recuperação para migrações automáticas");
    expect(controlador).toContain("recuperacao-migracoes-auto.json");
    expect(controlador).toContain("ensaiadoEm");
    expect(controlador).toContain("30 dias");
    expect(controlador).toContain(
      "não é o recibo da cópia nova feita imediatamente antes da atualização",
    );

    const autoHospedagem = await ler("docs/auto-hospedagem.md");
    expect(autoHospedagem).toContain(
      "controlador-manutencao.md#registro-de-recuperação-para-migrações-automáticas",
    );
    expect(autoHospedagem).toContain("restauracao-legado.md");
    expect(await ler("docs/dropbox-retencao.md")).toContain("restauracao-legado.md");

    const backup = normalizar(await ler("docs/backup-servidor.md"));
    expect(backup).toContain("Métrica legada e monitoramento");
    expect(backup).toContain("não pelo executor");
    expect(backup).toContain("pg_control_system()");
    expect(backup).toContain("restauracao-legado.md");

    const adr = normalizar(await ler("docs/adr/100-manutencao-minima-em-tres-modulos.md"));
    expect(adr).toContain("Cancelamento não é prova de término");
    expect(adr).toContain(
      "reutilizar o mesmo ID sem recibo conclusivo da tentativa mantém o bloqueio",
    );
    expect(adr).not.toContain("inclusive no cancelamento do atualizador");
  });
});
