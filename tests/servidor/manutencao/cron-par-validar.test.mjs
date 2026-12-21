// Testa o validador da agenda sintética do ensaio de cron do laboratório.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const VALIDADOR = path.join(RAIZ, "tests/servidor/manutencao/cron-par-validar.sh");
const PROJETO = "escola-teste";
const CAMINHO = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const DIRETORIOS = [];

function temporario() {
  const diretorio = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-cron-validar-"));
  DIRETORIOS.push(diretorio);
  return diretorio;
}

function rotinas(raiz) {
  const bin = `${raiz}/opt/frequenciapp-executor/atual/frequenciapp-manutencao`;
  const log = `${raiz}/var/log/frequenciapp-backup.log`;
  const logAtualizar = `${raiz}/var/log/frequenciapp-atualizar.log`;
  const logServico = `${raiz}/var/log/frequenciapp`;
  return [
    `* * * * * root umask 077 && "${bin}" backup >>"${log}" 2>&1`,
    `* * * * * root "${raiz}/opt/frequenciapp/scripts/servidor/agenda.sh" >>"${logServico}/agenda.log" 2>&1`,
    `* * * * * root "${raiz}/opt/frequenciapp/scripts/servidor/backup-planilhas.sh" >>"${logServico}/backup-planilhas.log" 2>&1`,
    `* * * * * root "${raiz}/opt/frequenciapp/scripts/servidor/renovar-certificado.sh" >>"${logServico}/certificado.log" 2>&1`,
    `* * * * * root umask 077 && "${bin}" atualizar automatico >>"${logAtualizar}" 2>&1`,
  ];
}

function preparar({ modo = "final", linhas = null } = {}) {
  const raiz = temporario();
  const config = path.join(raiz, "etc/frequenciapp");
  const cron = path.join(raiz, "etc/cron.d/frequenciapp");
  fs.mkdirSync(config, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(cron), { recursive: true, mode: 0o755 });
  fs.writeFileSync(path.join(config, "ops.env"), `COMPOSE_PROJECT_NAME=${PROJETO}\n`, {
    mode: 0o600,
  });
  const todas = rotinas(raiz);
  const conteudo =
    linhas ??
    [
      ...(modo === "final" ? [`COMPOSE_PROJECT_NAME=${PROJETO}`] : []),
      "SHELL=/bin/bash",
      `PATH=${CAMINHO}`,
      'MAILTO=""',
      ...(modo === "final" ? todas : todas.slice(0, 4)),
      "",
    ].join("\n");
  fs.writeFileSync(cron, conteudo, { mode: 0o644 });
  return { raiz, cron, todas };
}

function validar(raiz, modo) {
  return spawnSync("bash", [VALIDADOR, raiz, modo], { encoding: "utf8" });
}

after(() => {
  for (const diretorio of DIRETORIOS) fs.rmSync(diretorio, { recursive: true, force: true });
});

describe("validador da agenda de laboratório", () => {
  it("aceita a agenda final e a agenda postgres sem cabeçalho", () => {
    const final = preparar({ modo: "final" });
    const resultado = validar(final.raiz, "final");
    assert.equal(resultado.status, 0, resultado.stderr);
    const postgres = preparar({ modo: "postgres" });
    const outro = validar(postgres.raiz, "postgres");
    assert.equal(outro.status, 0, outro.stderr);
  });

  it("recusa COMPOSE_PROJECT_NAME depois da primeira rotina com o mesmo valor e rotinas", () => {
    const base = preparar({ modo: "final" });
    const linhas = fs.readFileSync(base.cron, "utf8").trimEnd().split("\n");
    const cabecalho = linhas.find((linha) => linha.startsWith("COMPOSE_PROJECT_NAME="));
    assert.equal(cabecalho, `COMPOSE_PROJECT_NAME=${PROJETO}`);
    const semCabecalho = linhas.filter((linha) => linha !== cabecalho);
    const inicioRotinas = semCabecalho.findIndex((linha) => linha.startsWith("* * * * * root "));
    assert.ok(inicioRotinas > 0);
    const tardio = [
      ...semCabecalho.slice(0, inicioRotinas + 1),
      cabecalho,
      ...semCabecalho.slice(inicioRotinas + 1),
      "",
    ].join("\n");
    fs.writeFileSync(base.cron, tardio, { mode: 0o644 });
    const resultado = validar(base.raiz, "final");
    assert.notEqual(resultado.status, 0);
    assert.match(resultado.stderr, /depois da primeira rotina/i);
  });

  it("recusa cabeçalho divergente, duplicado, ausente e fora do modo final", () => {
    const divergente = preparar({ modo: "final" });
    fs.writeFileSync(
      divergente.cron,
      fs.readFileSync(divergente.cron, "utf8").replace(`=${PROJETO}`, "=outro-projeto"),
      { mode: 0o644 },
    );
    assert.notEqual(validar(divergente.raiz, "final").status, 0);

    const duplicado = preparar({ modo: "final" });
    fs.writeFileSync(
      duplicado.cron,
      fs
        .readFileSync(duplicado.cron, "utf8")
        .replace("SHELL=/bin/bash\n", `SHELL=/bin/bash\nCOMPOSE_PROJECT_NAME=${PROJETO}\n`),
      { mode: 0o644 },
    );
    assert.notEqual(validar(duplicado.raiz, "final").status, 0);

    const ausente = preparar({ modo: "final" });
    fs.writeFileSync(
      ausente.cron,
      fs
        .readFileSync(ausente.cron, "utf8")
        .split("\n")
        .filter((linha) => !linha.startsWith("COMPOSE_PROJECT_NAME="))
        .join("\n"),
      { mode: 0o644 },
    );
    assert.notEqual(validar(ausente.raiz, "final").status, 0);

    const naoFinal = preparar({ modo: "postgres" });
    fs.writeFileSync(
      naoFinal.cron,
      `COMPOSE_PROJECT_NAME=${PROJETO}\n${fs.readFileSync(naoFinal.cron, "utf8")}`,
      { mode: 0o644 },
    );
    assert.notEqual(validar(naoFinal.raiz, "postgres").status, 0);
  });
});
