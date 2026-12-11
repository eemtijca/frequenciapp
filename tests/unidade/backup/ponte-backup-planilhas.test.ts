// Confere a ponte do caminho antigo sob flock: interrupção não libera produtor órfão.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

const raiz = fileURLToPath(new URL("../../../", import.meta.url));
const ponte = path.join(raiz, "scripts/backup/backup-externo.mjs");
const chave = "chave-sintetica-da-ponte-com-mais-de-32-caracteres";

function roteiroFalso() {
  return [
    "#!/bin/bash",
    'opcao="$1"; shift',
    'remover_remoto() { case "$1" in *:*) printf \'%s\' "${1#*:}";; *) printf \'%s\' "$1";; esac; }',
    'case "$opcao" in',
    "  copy)",
    '    if [[ -e "$HOME/pausa/PAUSAR" ]] && mkdir "$HOME/pausa/primeira" 2>/dev/null; then',
    '      printf \'%s\' "$$" >"$HOME/pausa/pid"',
    '      touch "$HOME/pausa/iniciado"',
    '      while [[ ! -e "$HOME/pausa/liberar" ]]; do sleep 0.05; done',
    "    fi",
    '    origem=$(remover_remoto "$1"); destino="$2"',
    '    mkdir -p "$destino"; cp -r "$origem"/. "$destino"/',
    "    ;;",
    "  copyto)",
    '    origem=$(remover_remoto "$1"); destino=$(remover_remoto "$2")',
    '    mkdir -p "$(dirname "$destino")"; cp "$origem" "$destino"',
    "    ;;",
    '  cat) cat "$(remover_remoto "$1")" ;;',
    "  *) exit 9 ;;",
    "esac",
    "",
  ].join("\n");
}

function prepararAmbiente() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ponte-backup-planilhas-"));
  const origem = path.join(dir, "origem");
  const destino = path.join(dir, "destino");
  const local = path.join(dir, "local");
  const bin = path.join(dir, "bin");
  const pausa = path.join(dir, "pausa");
  const tmp = path.join(dir, "tmp");
  for (const pasta of [origem, destino, local, bin, pausa, tmp])
    fs.mkdirSync(pasta, { recursive: true });
  fs.writeFileSync(path.join(origem, "planilha.csv"), "coluna;valor\nfrequencia;presente\n");
  fs.writeFileSync(
    path.join(dir, "rclone.conf"),
    "[origem]\ntype = local\n\n[destino]\ntype = local\n",
    { mode: 0o600 },
  );
  const falso = path.join(bin, "rclone");
  fs.writeFileSync(falso, roteiroFalso(), { mode: 0o755 });
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    HOME: dir,
    BACKUP_ORIGEM: `origem:${origem}`,
    BACKUP_DESTINO: `destino:${destino}`,
    BACKUP_CHAVE: chave,
    BACKUP_RCLONE_CONFIG: path.join(dir, "rclone.conf"),
    BACKUP_PLANILHAS_DIR: local,
    BACKUP_PLANILHAS_LOCAL: "true",
    TMPDIR: tmp,
  };
  return { dir, origem, destino, local, pausa, env };
}

async function esperarAte(condicao: () => boolean, mensagem: string) {
  const limite = Date.now() + 10000;
  while (!condicao()) {
    if (Date.now() > limite) throw new Error(mensagem);
    await new Promise((resolver) => setTimeout(resolver, 50));
  }
}

function pidTerminou(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (erro) {
    return (erro as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** Libera o transporte pausado e aguarda o fim dele, inclusive quando uma asserção anterior falhou. */
async function liberarTransporte(c: ReturnType<typeof prepararAmbiente>) {
  const arquivoPid = path.join(c.pausa, "pid");
  if (!fs.existsSync(path.join(c.pausa, "liberar"))) {
    try {
      fs.mkdirSync(c.pausa, { recursive: true });
      fs.writeFileSync(path.join(c.pausa, "liberar"), "");
    } catch {
      return;
    }
  }
  const limitePid = Date.now() + 2000;
  while (!fs.existsSync(arquivoPid) && Date.now() < limitePid) {
    await new Promise((resolver) => setTimeout(resolver, 50));
  }
  if (!fs.existsSync(arquivoPid)) return;
  const pid = Number(fs.readFileSync(arquivoPid, "utf8").trim());
  if (!Number.isInteger(pid) || pid <= 0) return;
  const limite = Date.now() + 3000;
  while (!pidTerminou(pid) && Date.now() < limite) {
    await new Promise((resolver) => setTimeout(resolver, 50));
  }
  if (!pidTerminou(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // O processo já terminou entre a conferência e o sinal.
    }
  }
}

it("importar a ponte pelo caminho antigo não executa a rotina e reexporta as funções", async () => {
  const modulo = (await import(pathToFileURL(ponte).href)) as Record<string, unknown>;
  expect(typeof modulo["configuracaoBackup"]).toBe("function");
  expect(typeof modulo["executarBackup"]).toBe("function");
});

it("executa e confere pelo caminho antigo sob o flock", () => {
  const c = prepararAmbiente();
  const lock = path.join(c.dir, "execucao.lock");
  try {
    const r = spawnSync("flock", ["-n", lock, process.execPath, ponte], {
      cwd: raiz,
      encoding: "utf8",
      env: c.env,
    });
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    const resumo = JSON.parse(r.stdout.split("\n")[0] ?? "") as { arquivo: string; sha256: string };
    const zipDestino = path.join(c.destino, resumo.arquivo);
    expect(fs.existsSync(zipDestino)).toBe(true);
    expect(fs.existsSync(`${zipDestino}.confirmado.json`)).toBe(true);
    const sha = createHash("sha256").update(fs.readFileSync(zipDestino)).digest("hex");
    expect(sha).toBe(resumo.sha256);
    const conferencia = spawnSync(process.execPath, [ponte, "--conferir", zipDestino], {
      cwd: raiz,
      encoding: "utf8",
      env: c.env,
    });
    expect(conferencia.status, `${conferencia.stdout}\n${conferencia.stderr}`).toBe(0);
    expect(conferencia.stdout).toContain('"ok":true');
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
}, 20000);

it("interromper o Node sob o flock não libera um segundo produtor nem grava destino", async () => {
  const c = prepararAmbiente();
  const lock = path.join(c.dir, "execucao.lock");
  let processo: ReturnType<typeof spawn> | undefined;
  try {
    fs.writeFileSync(path.join(c.pausa, "PAUSAR"), "");
    processo = spawn("flock", ["-n", lock, process.execPath, ponte], {
      cwd: raiz,
      env: c.env,
    });
    await esperarAte(
      () => fs.existsSync(path.join(c.pausa, "iniciado")),
      "o transporte falso não pausou",
    );
    const segunda = spawnSync("flock", ["-n", lock, "true"], { encoding: "utf8" });
    expect(segunda.status).not.toBe(0);
    const filhos = fs
      .readFileSync(`/proc/${processo.pid}/task/${processo.pid}/children`, "utf8")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    expect(filhos.length).toBeGreaterThan(0);
    const pidNode = Number(filhos[0]);
    expect(Number.isInteger(pidNode)).toBe(true);
    process.kill(pidNode, "SIGTERM");
    await new Promise<void>((resolver) => processo?.once("close", () => resolver()));
    const depoisDoSinal = spawnSync("flock", ["-n", lock, "true"], { encoding: "utf8" });
    expect(depoisDoSinal.status).toBe(0);
    const pidFalso = Number(fs.readFileSync(path.join(c.pausa, "pid"), "utf8").trim());
    await liberarTransporte(c);
    expect(pidTerminou(pidFalso)).toBe(true);
    expect(fs.readdirSync(c.destino)).toEqual([]);
    expect(fs.readdirSync(c.local)).toEqual([]);
  } finally {
    await liberarTransporte(c);
    processo?.kill("SIGKILL");
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
}, 30000);
