// Exercita a guarda real de revisão manual do atualizador legado em repositório sintético.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const raiz = fileURLToPath(new URL("../../", import.meta.url));
const fonte = fs.readFileSync(path.join(raiz, "scripts/servidor/atualizar.sh"), "utf8");
const inicio = fonte.indexOf("aprovar_migracoes_agendadas() {");
assert.ok(inicio >= 0, "guarda não encontrada em scripts/servidor/atualizar.sh");
const fim = fonte.indexOf("\n}\n", inicio);
assert.ok(fim > inicio, "fim da guarda não encontrado em scripts/servidor/atualizar.sh");
const guarda = fonte.slice(inicio, fim + 3);

function executarOk(comando, args, opcoes = {}) {
  const r = spawnSync(comando, args, { encoding: "utf8", ...opcoes });
  assert.equal(r.error, undefined, r.error?.message);
  assert.equal(r.status, 0, `${comando} ${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
  return r.stdout.trim();
}

function prepararCaso(t, modo) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guarda-revisao-manual-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = path.join(dir, "app");
  const stub = path.join(dir, "stub");
  fs.mkdirSync(path.join(app, "agenda/cmd/frequenciapp-agenda"), { recursive: true });
  fs.mkdirSync(path.join(app, "backup-planilhas"), { recursive: true });
  fs.mkdirSync(stub, { recursive: true });
  fs.writeFileSync(
    path.join(stub, "politica-migracoes-auto.mjs"),
    "// Stub da política fora da guarda.\n",
  );
  fs.writeFileSync(path.join(app, "agenda/cmd/frequenciapp-agenda/main.go"), "// base sintética\n");
  fs.writeFileSync(
    path.join(app, "backup-planilhas/interno.sh"),
    "#!/bin/bash\n# base sintética\n",
  );
  fs.writeFileSync(path.join(app, "nota.txt"), "base\n");
  const git = (...args) =>
    executarOk("git", [
      "-C",
      app,
      "-c",
      "user.name=Teste",
      "-c",
      "user.email=teste@example.invalid",
      ...args,
    ]);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "base sintética");
  const base = git("rev-parse", "HEAD");
  if (modo === "agenda") {
    fs.writeFileSync(path.join(app, "agenda/cmd/frequenciapp-agenda/main.go"), "// mudou\n");
  } else if (modo === "backup-planilhas") {
    fs.writeFileSync(path.join(app, "backup-planilhas/interno.sh"), "#!/bin/bash\n# mudou\n");
  } else {
    fs.writeFileSync(path.join(app, "nota.txt"), "mudou\n");
  }
  git("add", "-A");
  git("commit", "-qm", "alvo sintético");
  const alvo = git("rev-parse", "HEAD");
  const harness = [
    "#!/bin/bash",
    "erro() { printf '%s\\n' \"$1\" >&2; exit 1; }",
    "ler_politica_migracoes_auto() { printf 'true\\n'; }",
    `APP_DIR=${JSON.stringify(app)}`,
    `DIR=${JSON.stringify(stub)}`,
    `commit_atual=${base}`,
    `alvo_commit=${alvo}`,
    "alvo_modo=main",
    "MIGRAR_NA_PARTIDA=true",
    "BACKUP_MODO=compose",
    "migracoes_auto=true",
    "controlador_ativo=true",
    "BACKUP_REMOTO=destino:sintetico",
    "BACKUP_VERIFICAR_REMOTO=true",
    "ATUALIZAR_VERIFICAR_IMAGEM=true",
    "modo_atual=main",
    guarda,
    "aprovar_migracoes_agendadas simular",
    "",
  ].join("\n");
  const script = path.join(dir, "guarda.sh");
  fs.writeFileSync(script, harness, { mode: 0o700 });
  return spawnSync("/bin/bash", [script], { encoding: "utf8" });
}

test("mudança em agenda/ exige revisão manual na guarda do atualizador", (t) => {
  const r = prepararCaso(t, "agenda");
  assert.notEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /exigem revisão manual/);
});

test("mudança em backup-planilhas/ exige revisão manual na guarda do atualizador", (t) => {
  const r = prepararCaso(t, "backup-planilhas");
  assert.notEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /exigem revisão manual/);
});

test("sem mudança operacional, a mesma guarda não barra o caso equivalente", (t) => {
  const r = prepararCaso(t, "nenhuma");
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
});
