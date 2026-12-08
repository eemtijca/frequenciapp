// Exercita a prova normalizada de backup legado e Go sem ponteiro como autoridade.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { criarRecibo } from "../../scripts/servidor/recibos.mjs";
import { provar } from "../../scripts/servidor/backup-compat.mjs";

const base = "frequenciapp-20261207T120000Z-deadbeef";
const escopo = { alvo: "sintetico", banco: "escola", schema: "public", remoto: "falso:copias" };

function privado(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  return dir;
}

test("prova legacy usa catálogo e recusa formato ausente", () => {
  const raiz = privado(fs.mkdtempSync(path.join(os.tmpdir(), "backup-compat-")));
  const estado = privado(path.join(raiz, "estado"));
  const backup = privado(path.join(raiz, "backup"));
  const dump = Buffer.from("PGDMP-SINTETICO");
  fs.writeFileSync(path.join(backup, `${base}.dump.gpg`), dump, { mode: 0o600 });
  const sha = createHash("sha256").update(dump).digest("hex");
  fs.writeFileSync(path.join(backup, `${base}.dump.gpg.sha256`), `${sha}  ${base}.dump.gpg\n`, {
    mode: 0o600,
  });
  const recibo = criarRecibo(backup, {
    base,
    schema: escopo.schema,
    alvo: escopo.alvo,
    banco: escopo.banco,
    remoto: escopo.remoto,
    verificadoRemoto: true,
    destinatario: "qa",
    criptografia: "gpg",
  });
  const reciboBytes = JSON.stringify(recibo) + "\n";
  fs.writeFileSync(path.join(backup, `${base}.confirmado.json`), reciboBytes, { mode: 0o600 });
  const recibos = path.join(estado, "recibos");
  fs.mkdirSync(recibos, { mode: 0o700 });
  fs.writeFileSync(path.join(recibos, `${base}.confirmado.json`), reciboBytes, { mode: 0o600 });
  const remoto = privado(path.join(raiz, "remoto"));
  for (const nome of [`${base}.dump.gpg`, `${base}.dump.gpg.sha256`, `${base}.confirmado.json`]) {
    fs.copyFileSync(path.join(backup, nome), path.join(remoto, nome));
    fs.chmodSync(path.join(remoto, nome), 0o600);
  }
  const bin = privado(path.join(raiz, "bin"));
  fs.writeFileSync(
    path.join(bin, "rclone"),
    `#!/bin/sh
[ "$1" = copyto ] || exit 2
src=\${2#falso:copias/}
cp ${JSON.stringify(remoto)}/"$src" "$3"
`,
    { mode: 0o700 },
  );
  const config = path.join(raiz, "rclone.conf");
  fs.writeFileSync(config, "[falso]\ntype = local\n", { mode: 0o600 });
  const ambiente = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    BACKUP_RCLONE_CONFIG: config,
    RCLONE_CONFIG_PASS: "sintetica",
  };
  assert.throws(
    () => provar({ estadoDir: estado, backupDir: backup, escopo, ambiente }),
    /ausente/,
  );
  fs.writeFileSync(
    path.join(estado, "formato-backup.json"),
    JSON.stringify({ versao: 1, formato: "legado" }) + "\n",
    { mode: 0o600 },
  );
  const prova = provar({ estadoDir: estado, backupDir: backup, escopo, ambiente });
  assert.equal(prova.formato, "legado");
  assert.equal(prova.conjunto, base);
  assert.equal(prova.arquivo, `${base}.dump.gpg`);
  assert.equal(prova.sha256, sha);
  assert.equal(prova.remoto, true);
  fs.appendFileSync(path.join(remoto, `${base}.dump.gpg.sha256`), "ADULTERADO\n");
  assert.throws(
    () => provar({ estadoDir: estado, backupDir: backup, escopo, ambiente }),
    /diverge/,
  );
});

test("prova Go usa a CLI somente para estado e confere o recibo no destino", () => {
  const raiz = privado(fs.mkdtempSync(path.join(os.tmpdir(), "backup-compat-go-")));
  const estado = privado(path.join(raiz, "estado"));
  const backup = privado(path.join(raiz, "backup"));
  const dump = Buffer.from("PGDMP-GO");
  fs.writeFileSync(path.join(backup, `${base}.dump.gpg`), dump, { mode: 0o600 });
  const sha = createHash("sha256").update(dump).digest("hex");
  fs.writeFileSync(path.join(backup, `${base}.dump.gpg.sha256`), `${sha}  ${base}.dump.gpg\n`, {
    mode: 0o600,
  });
  const recibo = criarRecibo(backup, {
    base,
    schema: escopo.schema,
    alvo: escopo.alvo,
    banco: escopo.banco,
    remoto: escopo.remoto,
    verificadoRemoto: true,
    destinatario: "qa",
    criptografia: "gpg",
  });
  const reciboBytes = JSON.stringify(recibo) + "\n";
  fs.writeFileSync(path.join(backup, `${base}.confirmado.json`), reciboBytes, { mode: 0o600 });
  const recibos = path.join(estado, "recibos");
  fs.mkdirSync(recibos, { mode: 0o700 });
  fs.writeFileSync(path.join(recibos, `${base}.confirmado.json`), reciboBytes, { mode: 0o600 });
  const binario = path.join(raiz, "manutencao-lab");
  fs.writeFileSync(
    binario,
    `#!/bin/sh\ncase "$*" in\n  "backup listar --json") printf '%s\\n' '{"dados":{"conjuntos":[{"conjunto":"${base}","captura_iniciada_em":"2026-12-07T12:00:00Z","local":"confirmado","remoto":"confirmado"}]}}' ;;\n  "backup verificar --conjunto ${base} --remoto --json") printf '%s\\n' '{"codigo":0}' ;;\n  *) exit 2 ;;\nesac\n`,
    { mode: 0o700 },
  );
  fs.writeFileSync(
    path.join(estado, "formato-backup.json"),
    JSON.stringify({ versao: 1, formato: "go", binario }) + "\n",
    { mode: 0o600 },
  );
  const prova = provar({ estadoDir: estado, backupDir: backup, escopo });
  assert.equal(prova.formato, "go");
  assert.equal(prova.conjunto, base);
  assert.equal(prova.captura, "2026-12-07T12:00:00Z");
  assert.equal(prova.remoto, true);
});
