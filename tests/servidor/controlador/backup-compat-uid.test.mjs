// Prova que root lê o marcador da conta de serviço sem executar a CLI como root.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  exigirContratoProdutorVerificador,
  exigirMarcadorLegadoDuravel,
  inicializarFormato,
  provar,
  suporteProdutor,
  suporteVerificador,
} from "../../../scripts/servidor/backup-compat.mjs";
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

test("sondas distinguem compatível, predecessor e ilegível", (t) => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "backup-compat-sonda-"));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const gravar = (nome, texto) => {
    const caminho = path.join(raiz, nome);
    fs.writeFileSync(caminho, texto, { mode: 0o600 });
    return caminho;
  };
  const compativel = gravar("compativel.sh", "BACKUP_PRODUZIDO_JSON x --recibo-sha256 y\n");
  const anterior = gravar("anterior.sh", "#!/usr/bin/env bash\ntrue\n");
  const diretorio = path.join(raiz, "diretorio");
  fs.mkdirSync(diretorio);
  const ausente = path.join(raiz, "ausente.sh");
  assert.equal(suporteProdutor(compativel), "suporta");
  assert.equal(suporteVerificador(compativel), "suporta");
  assert.equal(suporteProdutor(anterior), "incompativel");
  assert.equal(suporteProdutor(diretorio), "ilegivel");
  assert.equal(suporteProdutor(ausente), "ilegivel");
  assert.equal(suporteVerificador(ausente), "ilegivel");
  exigirContratoProdutorVerificador(compativel);
  assert.throws(() => exigirContratoProdutorVerificador(anterior), /anterior ao contrato/);
  assert.throws(() => exigirContratoProdutorVerificador(diretorio), /ilegível/);
  assert.throws(
    () => exigirContratoProdutorVerificador(anterior),
    (erro) => erro.causa === "incompativel",
  );
  assert.throws(
    () => exigirContratoProdutorVerificador(ausente),
    (erro) => erro.causa === "ilegivel",
  );
});

test("marcador legado durável exige modo e posse corretos e inicializa criando o estado", (t) => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "backup-marcador-"));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const estado = path.join(raiz, "estado");
  // Criação do diretório de estado e do marcador pela inicialização.
  inicializarFormato(estado);
  const arquivo = path.join(estado, "formato-backup.json");
  assert.equal(fs.statSync(arquivo).mode & 0o777, 0o600);
  assert.deepEqual(exigirMarcadorLegadoDuravel(estado).formato, "legado");
  // Idempotente: marcador prévio válido nunca é reescrito.
  const antes = fs.readFileSync(arquivo, "utf8");
  inicializarFormato(estado);
  assert.equal(fs.readFileSync(arquivo, "utf8"), antes);
  // Modo errado não basta existir.
  fs.chmodSync(arquivo, 0o644);
  assert.throws(() => exigirMarcadorLegadoDuravel(estado), /modo 0600/);
  fs.chmodSync(arquivo, 0o600);
  // Ausência é recusa explícita, nunca aceitação silenciosa.
  fs.rmSync(arquivo);
  assert.throws(() => exigirMarcadorLegadoDuravel(estado), /ausente/);
  // Dono diferente do dono do diretório só é montável como root.
  if (process.getuid() === 0) {
    inicializarFormato(estado);
    fs.chownSync(arquivo, 65534, 65534);
    assert.throws(() => exigirMarcadorLegadoDuravel(estado), /pertencer/);
  }
});
