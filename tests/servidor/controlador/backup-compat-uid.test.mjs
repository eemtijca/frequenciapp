// Prova que root lê o marcador da conta de serviço sem executar a CLI como root.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { provar } from "../../../scripts/servidor/backup-compat.mjs";
import { criarRecibo } from "../../../scripts/servidor/recibos.mjs";

test("prova Go desce para o dono do marcador antes de executar a CLI", (t) => {
  if (process.getuid() !== 0) {
    t.skip("requer root no contêiner do controlador");
    return;
  }
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "backup-compat-uid-"));
  fs.chmodSync(raiz, 0o755);
  const estado = path.join(raiz, "estado");
  const backup = path.join(raiz, "backup");
  const base = "frequenciapp-20261208T120000Z-abcdef12";
  const conjunto = path.join(backup, base);
  for (const d of [estado, backup, conjunto]) fs.mkdirSync(d, { mode: 0o755 });
  const dump = Buffer.from("dump Go sintético para UID");
  fs.writeFileSync(path.join(conjunto, `${base}.dump.gpg`), dump, { mode: 0o600 });
  fs.writeFileSync(
    path.join(conjunto, `${base}.dump.gpg.sha256`),
    `${criarHash(dump)}  ${base}.dump.gpg\n`,
    { mode: 0o600 },
  );
  const recibo = criarRecibo(conjunto, {
    base,
    schema: "public",
    alvo: "url-cluster-101",
    banco: "qa",
    remoto: "",
    verificadoRemoto: false,
    destinatario: "qa",
    criptografia: "gpg",
  });
  const bytesRecibo = JSON.stringify(recibo) + "\n";
  fs.writeFileSync(path.join(conjunto, `${base}.confirmado.json`), bytesRecibo, { mode: 0o600 });
  const uidFile = path.join(os.tmpdir(), `backup-compat-uid-${process.pid}`);
  fs.writeFileSync(uidFile, "", { mode: 0o666 });
  fs.chmodSync(uidFile, 0o666);
  const cli = path.join(raiz, "cli");
  fs.writeFileSync(
    cli,
    `#!/bin/sh
printf '%s:%s' "$(id -u)" "$(id -g)" > ${JSON.stringify(uidFile)}
case "$*" in
  "backup listar --json") printf '%s\\n' '{"dados":{"conjuntos":[{"conjunto":"${base}","reciboSha256":"${criarHash(Buffer.from(bytesRecibo))}","captura_iniciada_em":"2026-12-08T12:00:00Z","local":"confirmado","remoto":"confirmado"}]}}' ;;
  "backup verificar --conjunto ${base} --remoto --json") printf '%s\\n' '{"codigo":0}' ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
  const formato = path.join(estado, "formato-backup.json");
  fs.writeFileSync(formato, JSON.stringify({ versao: 1, formato: "go", binario: cli }) + "\n", {
    mode: 0o600,
  });
  fs.chownSync(cli, 65534, 65534);
  const prova = provar({
    estadoDir: estado,
    backupDir: backup,
    escopo: {
      alvo: "url-cluster-101",
      banco: "qa",
      schema: "public",
      remoto: "teste:exclusivo",
    },
    ambiente: { ...process.env, BACKUP_MODO: "compose" },
    permitirGo: true,
  });
  assert.equal(prova.formato, "go");
  assert.equal(prova.conjunto, base);
  assert.equal(fs.readFileSync(uidFile, "utf8"), "65534:65534");
  fs.rmSync(uidFile, { force: true });
});

function criarHash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
