// Exercita a autorização e a custódia do cache de Node sem clientes de rede ou pacotes reais.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const LAUNCHER = fileURLToPath(new URL("../../instalar.sh", import.meta.url));

function cenario(t) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-bootstrap-"));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const bin = path.join(raiz, "bin");
  const cache = path.join(raiz, "cache");
  const observacao = path.join(raiz, "pacotes");
  fs.mkdirSync(bin, { mode: 0o700 });
  for (const nome of ["dirname", "uname", "grep", "ldd", "id", "mkdir", "stat"]) {
    fs.symlinkSync(`/usr/bin/${nome}`, path.join(bin, nome));
  }
  fs.writeFileSync(
    path.join(bin, "apt-get"),
    '#!/bin/sh\nprintf "%s\\n" "$1" >> "$OBSERVACAO"\nexit 71\n',
    { mode: 0o700 },
  );
  const invocar = (args, variaveis = {}) => {
    const resultado = spawnSync("/bin/bash", [LAUNCHER, ...args], {
      cwd: raiz,
      env: {
        PATH: bin,
        HOME: raiz,
        TMPDIR: raiz,
        INSTALADOR_NODE_DIR: cache,
        INSTALADOR_PERMITIR_BOOTSTRAP: "1",
        OBSERVACAO: observacao,
        ...variaveis,
      },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.ifError(resultado.error);
    return resultado;
  };
  return { bin, cache, observacao, invocar };
}

for (const args of [
  ["aplicar", "--sim", "--simular"],
  ["--aplicar", "--yes", "--dry-run"],
  ["aplicar", "--help"],
  ["-h"],
  ["aplicar", "--versao"],
  ["aplicar", "--sim", "--modo-teste"],
  ["aplicar", "--sim", "--estagio-cron=par-ativo"],
  ["aplicar", "--sim", "--config", "inexistente.json"],
  ["canal", "definir", "release", "--planejar"],
  ["aplicar"],
  ["executor", "--aplicar", "--sim"],
  ["executor", "--simular"],
  ["manutencao", "--simular"],
]) {
  it(`não prepara Node por efeito de ${args.join(" ")}`, (t) => {
    const { cache, observacao, invocar } = cenario(t);
    const resultado = invocar(args);
    assert.equal(fs.existsSync(observacao), false, "o observador de pacotes não deve ser chamado");
    assert.equal(fs.existsSync(cache), false);
    assert.equal(resultado.status, 4, resultado.stderr);
    assert.match(resultado.stderr, /Node\.js 24 não encontrado/);
  });
}

it("confere a custódia do cache antes de sondar o Node privado", (t) => {
  const { cache, observacao, invocar } = cenario(t);
  const plataforma =
    process.arch === "arm64"
      ? "linux-arm64"
      : fs.existsSync("/lib/ld-musl-x86_64.so.1")
        ? "linux-x64-musl"
        : "linux-x64";
  const bin = path.join(cache, `v24.22.3-${plataforma}`, "bin");
  const node = path.join(bin, "node");
  fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    node,
    '#!/bin/sh\nif [ "${1:-}" = "-p" ]; then printf "24.22.3\\n"; else printf "sondagem\\n" > "$OBSERVACAO"; fi\n',
    { mode: 0o700 },
  );

  fs.chmodSync(bin, 0o770);
  const recusado = invocar(["--ajuda"]);
  assert.match(recusado.stderr, /Node em cache não está sob custódia/);
  assert.equal(recusado.status, 7);
  assert.equal(fs.existsSync(observacao), false);
  assert.equal(fs.statSync(bin).mode & 0o777, 0o770);

  fs.chmodSync(bin, 0o700);
  const aceito = invocar(["--ajuda"]);
  assert.equal(aceito.status, 0, aceito.stderr);
  assert.equal(fs.readFileSync(observacao, "utf8"), "sondagem\n");
});
