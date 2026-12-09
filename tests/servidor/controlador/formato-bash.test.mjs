// Exercita a guarda Bash do formato: ausência legítima, link pendente e inválido.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const comum = path.join(import.meta.dirname, "../../../scripts/servidor/comum.sh");

function executar(estado, acao, extras = {}) {
  return spawnSync(
    "/bin/bash",
    ["-c", `. "$1"; ESTADO_DIR="$2"; ${acao}`, "ensaio", comum, estado],
    { encoding: "utf8", env: { ...process.env, ...extras } },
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
  fs.chmodSync(estado, 0o755);
  const deNovo = executar(estado, "exigir_ou_inicializar_formato_legado");
  assert.equal(deNovo.status, 0, deNovo.stderr);
  assert.equal(fs.statSync(estado).mode & 0o777, 0o700);
  assert.equal(fs.readFileSync(arquivo, "utf8"), '{"versao":1,"formato":"legado"}\n');
});

test("criação nova sincroniza pai, temporário e estado antes de prosseguir", (t) => {
  const raiz = preparar(t);
  const estado = path.join(raiz, "estado");
  const bin = path.join(raiz, "bin");
  fs.mkdirSync(bin);
  const log = path.join(raiz, "sync.log");
  fs.writeFileSync(log, "");
  // Dublê que executa o Node real como filho (mesmo stdin) e só registra a
  // sincronização depois que o subprocesso retorna sucesso.
  fs.writeFileSync(
    path.join(bin, "node"),
    `#!${process.execPath}
import fs from "node:fs";
import { spawnSync } from "node:child_process";
const args = process.argv.slice(2);
const partes = [];
for await (const parte of process.stdin) partes.push(parte);
const entrada = Buffer.concat(partes);
const filho = spawnSync(${JSON.stringify(process.execPath)}, args, {
  input: entrada,
  stdio: ["pipe", "inherit", "inherit"],
  maxBuffer: 16 * 1024 * 1024,
});
if (
  filho.status === 0 &&
  args[0] === "--input-type=module" &&
  args[1] === "-" &&
  entrada.includes("fs.fsyncSync") &&
  process.env.FA_SYNC_LOG
) {
  fs.appendFileSync(process.env.FA_SYNC_LOG, args[2] + "\\n");
}
process.exit(filho.status ?? 1);
`,
    { mode: 0o755 },
  );
  fs.chmodSync(path.join(bin, "node"), 0o755);
  const r = executar(estado, "exigir_ou_inicializar_formato_legado", {
    PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`,
    FA_SYNC_LOG: log,
  });
  assert.equal(r.status, 0, r.stderr);
  const linhas = fs.readFileSync(log, "utf8").trim().split("\n");
  assert.equal(linhas.length, 3, linhas.join(","));
  assert.equal(linhas[0], raiz);
  assert.equal(path.dirname(linhas[1]), estado);
  assert.match(path.basename(linhas[1]), /^formato-backup\.json\.tmp\.\d+$/);
  assert.equal(linhas[2], estado);
  assert.equal(
    fs.readFileSync(path.join(estado, "formato-backup.json"), "utf8"),
    '{"versao":1,"formato":"legado"}\n',
  );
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
