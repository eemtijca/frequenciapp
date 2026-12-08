// Exercita a guarda Bash do formato: ausência legítima, link pendente e inválido.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const comum = path.join(import.meta.dirname, "../../../scripts/servidor/comum.sh");

function executar(estado, acao) {
  return spawnSync(
    "/bin/bash",
    ["-c", `. "$1"; ESTADO_DIR="$2"; ${acao}`, "ensaio", comum, estado],
    { encoding: "utf8" },
  );
}

function preparar(t) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "formato-bash-"));
  fs.chmodSync(raiz, 0o700);
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  return raiz;
}

test("ausência legítima inicializa o legado uma única vez", (t) => {
  const estado = preparar(t);
  const arquivo = path.join(estado, "formato-backup.json");
  const r = executar(
    estado,
    'exigir_ou_inicializar_formato_legado; ler_formato_backup "$ESTADO_DIR/formato-backup.json"',
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "legado");
  assert.equal(fs.statSync(arquivo).mode & 0o777, 0o600);
  const deNovo = executar(estado, "exigir_ou_inicializar_formato_legado");
  assert.equal(deNovo.status, 0, deNovo.stderr);
  assert.equal(fs.readFileSync(arquivo, "utf8"), '{"versao":1,"formato":"legado"}\n');
});

test("link pendente não é tratado como ausência", (t) => {
  const estado = preparar(t);
  const arquivo = path.join(estado, "formato-backup.json");
  fs.symlinkSync(path.join(estado, "inexistente.json"), arquivo);
  const r = executar(estado, "exigir_ou_inicializar_formato_legado");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /arquivo regular|inicializar/);
  assert.equal(fs.lstatSync(arquivo).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(estado, "inexistente.json")), false);
});

test("inicialização como root entrega o marcador ao dono do diretório de estado", (t) => {
  if (process.getuid() !== 0) {
    t.skip("requer root");
    return;
  }
  const estado = preparar(t);
  fs.chownSync(estado, 65534, 65534);
  try {
    fs.writeFileSync(path.join(estado, ".probe"), "");
    fs.rmSync(path.join(estado, ".probe"));
  } catch {
    t.skip("root sem capacidade de escrita no diretório da conta de serviço");
    return;
  }
  const arquivo = path.join(estado, "formato-backup.json");
  const r = executar(estado, "exigir_ou_inicializar_formato_legado");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.statSync(arquivo).uid, 65534);
  assert.equal(fs.statSync(arquivo).mode & 0o777, 0o600);
});

test("marcador inválido e Go são recusados sem virar ausência", (t) => {
  const estado = preparar(t);
  const arquivo = path.join(estado, "formato-backup.json");
  fs.writeFileSync(arquivo, '{"versao":1}\n', { mode: 0o600 });
  let r = executar(estado, "exigir_ou_inicializar_formato_legado");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /desconhecido/);
  fs.writeFileSync(arquivo, '{"versao":1,"formato":"go","binario":"/bin/true"}\n', { mode: 0o600 });
  r = executar(estado, "exigir_formato_legado");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /conjuntos Go/);
});
