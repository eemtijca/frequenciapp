// Exercita o caminho do notificador com umask restritivo e raiz sintética.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { gravarArquivoAtomico } from "../../scripts/instalador/estado.mjs";
import {
  CAMINHO_NOTIFICADOR,
  provisionarNotificador,
  versaoGoCompativel,
} from "../../scripts/instalador/passos/notificador.mjs";

function contexto(raiz) {
  return {
    raiz,
    gravarArquivoAtomico,
    ambienteBase: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
  };
}

function comRaiz(callback) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-notificador-"));
  const anterior = process.umask(0o077);
  try {
    callback(raiz);
  } finally {
    process.umask(anterior);
    fs.rmSync(raiz, { recursive: true, force: true });
  }
}

test("cria o caminho do notificador com travessia para o serviço", () => {
  comRaiz((raiz) => {
    assert.equal(provisionarNotificador(contexto(raiz), Buffer.from("ELF\n")), true);
    const pasta = path.dirname(path.join(raiz, CAMINHO_NOTIFICADOR));
    const binario = path.join(raiz, CAMINHO_NOTIFICADOR);
    assert.equal(fs.statSync(pasta).mode & 0o777, 0o755);
    assert.equal(fs.statSync(binario).mode & 0o777, 0o755);
    assert.deepEqual(fs.readFileSync(binario), Buffer.from("ELF\n"));
  });
});

test("repara apenas o diretório dedicado 0700 de uma execução anterior", () => {
  comRaiz((raiz) => {
    const usr = path.join(raiz, "usr");
    const local = path.join(usr, "local");
    const libexec = path.join(local, "libexec");
    const pasta = path.dirname(path.join(raiz, CAMINHO_NOTIFICADOR));
    for (const diretorio of [usr, local, libexec]) {
      fs.mkdirSync(diretorio, { recursive: true, mode: 0o755 });
      fs.chmodSync(diretorio, 0o755);
    }
    fs.mkdirSync(pasta, { recursive: true, mode: 0o700 });
    fs.chmodSync(pasta, 0o700);
    provisionarNotificador(contexto(raiz), Buffer.from("ELF\n"));
    assert.equal(fs.statSync(pasta).mode & 0o777, 0o755);
  });
});

test("não altera ancestral compartilhado 0750", () => {
  comRaiz((raiz) => {
    const usr = path.join(raiz, "usr");
    const local = path.join(usr, "local");
    fs.mkdirSync(usr, { recursive: true, mode: 0o755 });
    fs.chmodSync(usr, 0o755);
    fs.mkdirSync(local, { recursive: true, mode: 0o750 });
    fs.chmodSync(local, 0o750);
    assert.throws(
      () => provisionarNotificador(contexto(raiz), Buffer.from("ELF\n")),
      (erro) => erro?.codigo === "E_VALIDACAO",
    );
    assert.equal(fs.statSync(local).mode & 0o777, 0o750);
  });
});

test("aceita patches de Go 1.26 a partir de 1.26.11", () => {
  assert.equal(versaoGoCompativel("go version go1.26.11 linux/amd64\n"), true);
  assert.equal(versaoGoCompativel("go version go1.26.12 linux/arm64\n"), true);
  assert.equal(versaoGoCompativel("go version go1.26.10 linux/amd64\n"), false);
  assert.equal(versaoGoCompativel("go version go1.27.0 linux/amd64\n"), false);
});

test("recusa caminho não regular com erro estruturado", () => {
  comRaiz((raiz) => {
    const bloqueio = path.join(raiz, "usr", "local", "libexec");
    fs.mkdirSync(path.dirname(bloqueio), { recursive: true });
    fs.writeFileSync(bloqueio, "não é diretório\n");
    assert.throws(
      () => provisionarNotificador(contexto(raiz), Buffer.from("ELF\n")),
      (erro) => erro?.codigo === "E_VALIDACAO",
    );
  });
});
