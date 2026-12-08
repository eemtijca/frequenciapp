// Exercita a prova normalizada de backup legado e Go sem ponteiro como autoridade.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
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
case "$1" in
  cat)
    [ "$2" = -- ] || exit 2
    src=\${3#falso:copias/}
    cat ${JSON.stringify(remoto)}/"$src" ;;
  lsjson)
    [ "$2" = --stat ] && [ "$3" = -- ] || exit 2
    src=\${4#falso:copias/}
    arquivo=${JSON.stringify(remoto)}/"$src"
    [ -f "$arquivo" ] || exit 3
    printf '{"Name":"%s","Size":%s,"IsDir":false}\n' "$(basename "$src")" "$(wc -c <"$arquivo")" ;;
  *) exit 2 ;;
esac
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

test("consumidor legado recusa Go sem executar o binário", () => {
  const raiz = privado(fs.mkdtempSync(path.join(os.tmpdir(), "backup-compat-recusa-")));
  const estado = privado(path.join(raiz, "estado"));
  const backup = privado(path.join(raiz, "backup"));
  const marca = path.join(raiz, "executou");
  const binario = path.join(raiz, "cli");
  fs.writeFileSync(binario, `#!/bin/sh\ntouch ${JSON.stringify(marca)}\nexit 0\n`, { mode: 0o700 });
  fs.writeFileSync(
    path.join(estado, "formato-backup.json"),
    JSON.stringify({ versao: 1, formato: "go", binario }) + "\n",
    { mode: 0o600 },
  );
  assert.throws(
    () =>
      provar({
        estadoDir: estado,
        backupDir: backup,
        escopo: { alvo: "x", banco: "y", schema: "public", remoto: "" },
        permitirGo: false,
      }),
    /não é aceito/,
  );
  assert.equal(fs.existsSync(marca), false);
  const cli = spawnSync(
    process.execPath,
    [
      path.join(import.meta.dirname, "../../scripts/servidor/backup-compat.mjs"),
      "provar",
      "--legado",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        ESTADO_DIR: estado,
        BACKUP_BANCO_DIR: backup,
        SERVIDOR_ALVO_CHAVE: "x",
        BACKUP_BANCO_VERIFICADO: "y",
        DATABASE_SCHEMA: "public",
      },
    },
  );
  assert.notEqual(cli.status, 0);
  assert.equal(fs.existsSync(marca), false);
});

test("prova legada ignora conjunto expurgado e recusa o selecionado incompleto", () => {
  const raiz = privado(fs.mkdtempSync(path.join(os.tmpdir(), "backup-compat-expurgo-")));
  const estado = privado(path.join(raiz, "estado"));
  const backup = privado(path.join(raiz, "backup"));
  const recibos = privado(path.join(estado, "recibos"));
  const montar = (base, em, local) => {
    const dump = Buffer.from(`PGDMP-${base}`);
    fs.writeFileSync(path.join(backup, `${base}.dump.gpg`), dump, { mode: 0o600 });
    const sha = createHash("sha256").update(dump).digest("hex");
    fs.writeFileSync(path.join(backup, `${base}.dump.gpg.sha256`), `${sha}  ${base}.dump.gpg\n`, {
      mode: 0o600,
    });
    const recibo = criarRecibo(backup, {
      base,
      em,
      schema: "public",
      alvo: "sintetico",
      banco: "escola",
      remoto: "",
      verificadoRemoto: false,
      destinatario: "qa",
      criptografia: "gpg",
    });
    const bytes = JSON.stringify(recibo) + "\n";
    fs.writeFileSync(path.join(recibos, `${base}.confirmado.json`), bytes, { mode: 0o600 });
    if (local) {
      fs.writeFileSync(path.join(backup, `${base}.confirmado.json`), bytes, { mode: 0o600 });
    } else {
      for (const nome of [
        `${base}.dump.gpg`,
        `${base}.dump.gpg.sha256`,
        `${base}.confirmado.json`,
      ]) {
        fs.rmSync(path.join(backup, nome), { force: true });
      }
    }
  };
  const antigo = "frequenciapp-20261201T120000Z-aaaaaaaa";
  const novo = "frequenciapp-20261207T120000Z-bbbbbbbb";
  montar(antigo, "2026-12-01T12:00:00Z", false);
  montar(novo, "2026-12-07T12:00:00Z", true);
  fs.writeFileSync(
    path.join(estado, "formato-backup.json"),
    JSON.stringify({ versao: 1, formato: "legado" }) + "\n",
    { mode: 0o600 },
  );
  const escopo = { alvo: "sintetico", banco: "escola", schema: "public", remoto: "" };
  const prova = provar({ estadoDir: estado, backupDir: backup, escopo, permitirGo: true });
  assert.equal(prova.conjunto, novo);
  fs.rmSync(path.join(backup, `${novo}.dump.gpg`));
  assert.throws(
    () => provar({ estadoDir: estado, backupDir: backup, escopo }),
    /artefato|ausente|divergente/,
  );
});

test("prova remota real limita a leitura durante a transferência", (t) => {
  if (spawnSync("rclone", ["version"], { encoding: "utf8" }).status !== 0) {
    t.skip("rclone ausente");
    return;
  }
  const raiz = privado(fs.mkdtempSync(path.join(os.tmpdir(), "backup-compat-rclone-")));
  const estado = privado(path.join(raiz, "estado"));
  const backup = privado(path.join(raiz, "backup"));
  const recibos = privado(path.join(estado, "recibos"));
  const remoto = privado(path.join(raiz, "remoto"));
  const config = path.join(raiz, "rclone.conf");
  fs.writeFileSync(config, "[local]\ntype = local\n", { mode: 0o600 });
  const base = "frequenciapp-20261207T120000Z-deadbeef";
  const montar = (bytes) => {
    const dump = `${base}.dump.gpg`;
    const sha = createHash("sha256").update(bytes).digest("hex");
    fs.writeFileSync(path.join(backup, dump), bytes, { mode: 0o600 });
    fs.writeFileSync(path.join(backup, `${dump}.sha256`), `${sha}  ${dump}\n`, { mode: 0o600 });
    const recibo = criarRecibo(backup, {
      base,
      schema: "public",
      alvo: "sintetico",
      banco: "escola",
      remoto,
      verificadoRemoto: true,
      destinatario: "qa",
      criptografia: "gpg",
    });
    const bytesRecibo = JSON.stringify(recibo) + "\n";
    fs.writeFileSync(path.join(backup, `${base}.confirmado.json`), bytesRecibo, { mode: 0o600 });
    fs.writeFileSync(path.join(recibos, `${base}.confirmado.json`), bytesRecibo, { mode: 0o600 });
    for (const nome of [dump, `${dump}.sha256`, `${base}.confirmado.json`]) {
      fs.writeFileSync(path.join(remoto, nome), fs.readFileSync(path.join(backup, nome)), {
        mode: 0o600,
      });
    }
  };
  fs.writeFileSync(
    path.join(estado, "formato-backup.json"),
    JSON.stringify({ versao: 1, formato: "legado" }) + "\n",
    { mode: 0o600 },
  );
  const escopo = { alvo: "sintetico", banco: "escola", schema: "public", remoto };
  const ambiente = {
    ...process.env,
    BACKUP_RCLONE_CONFIG: config,
    BACKUP_MODO: "compose",
    BACKUP_TIMEOUT_DUMP_SEGUNDOS: "30",
  };
  montar(Buffer.from("PGDMP-REAL"));
  const prova = provar({ estadoDir: estado, backupDir: backup, escopo, ambiente });
  assert.equal(prova.conjunto, base);
  montar(Buffer.alloc(2 * 1024 * 1024, 7));
  assert.throws(
    () =>
      provar({
        estadoDir: estado,
        backupDir: backup,
        escopo,
        ambiente: { ...ambiente, BACKUP_LIMITE_MEMBRO_REMOTO_MB: "1" },
      }),
    /excede o limite/,
  );
  fs.rmSync(path.join(remoto, `${base}.dump.gpg`));
  assert.throws(
    () => provar({ estadoDir: estado, backupDir: backup, escopo, ambiente }),
    /ausente|inacessível/,
  );
  fs.mkdirSync(path.join(remoto, `${base}.dump.gpg`), { mode: 0o700 });
  assert.throws(
    () => provar({ estadoDir: estado, backupDir: backup, escopo, ambiente }),
    /Tipo ou nome/,
  );
});

test("prova Go usa a CLI somente para estado e confere o recibo no destino", () => {
  const raiz = privado(fs.mkdtempSync(path.join(os.tmpdir(), "backup-compat-go-")));
  const estado = privado(path.join(raiz, "estado"));
  const backup = privado(path.join(raiz, "backup"));
  const conjunto = privado(path.join(backup, base));
  const dump = Buffer.from("PGDMP-GO");
  fs.writeFileSync(path.join(conjunto, `${base}.dump.gpg`), dump, { mode: 0o600 });
  const sha = createHash("sha256").update(dump).digest("hex");
  fs.writeFileSync(path.join(conjunto, `${base}.dump.gpg.sha256`), `${sha}  ${base}.dump.gpg\n`, {
    mode: 0o600,
  });
  const recibo = criarRecibo(conjunto, {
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
  fs.writeFileSync(path.join(conjunto, `${base}.confirmado.json`), reciboBytes, { mode: 0o600 });
  const binario = path.join(raiz, "manutencao-lab");
  fs.writeFileSync(
    binario,
    `#!/bin/sh\ncase "$*" in\n  "backup listar --json") printf '%s\\n' '{"dados":{"conjuntos":[{"conjunto":"${base}","reciboSha256":"${createHash("sha256").update(reciboBytes).digest("hex")}","captura_iniciada_em":"2026-12-07T12:00:00Z","local":"confirmado","remoto":"confirmado"}]}}' ;;\n  "backup verificar --conjunto ${base} --remoto --json") printf '%s\\n' '{"codigo":0}' ;;\n  *) exit 2 ;;\nesac\n`,
    { mode: 0o700 },
  );
  fs.writeFileSync(
    path.join(estado, "formato-backup.json"),
    JSON.stringify({ versao: 1, formato: "go", binario }) + "\n",
    { mode: 0o600 },
  );
  const prova = provar({ estadoDir: estado, backupDir: backup, escopo, permitirGo: true });
  assert.equal(prova.formato, "go");
  assert.equal(prova.conjunto, base);
  assert.equal(prova.captura, "2026-12-07T12:00:00Z");
  assert.equal(prova.remoto, true);
  assert.equal(prova.pasta, base);
  assert.equal(prova.reciboSha256, createHash("sha256").update(reciboBytes).digest("hex"));
});
