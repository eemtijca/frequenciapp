// Exercita a autorização e a exclusão do preparo de Node sem clientes de rede ou de pacotes reais.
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
  // Só o que o ramo Bash consulta é exposto. Não há Node, curl ou cliente de pacotes real no PATH.
  for (const nome of ["dirname", "uname", "grep", "ldd", "id", "flock", "mkdir", "stat"]) {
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
  return { cache, observacao, invocar };
}

for (const args of [
  ["aplicar", "--sim", "--simular"],
  ["--aplicar", "--yes", "--dry-run"],
  ["aplicar", "--help"],
  ["aplicar", "--versao"],
  ["aplicar", "--sim", "--modo-teste"],
  ["aplicar", "--sim", "--estagio-cron=par-ativo"],
  ["aplicar", "--sim", "--config", "inexistente.json"],
  ["canal", "definir", "release", "--planejar"],
  ["aplicar", "--sim"],
]) {
  it(`não prepara Node por efeito de ${args.join(" ")}`, (t) => {
    const { cache, observacao, invocar } = cenario(t);
    const resultado = invocar(args);
    assert.equal(fs.existsSync(observacao), false, "o observador de pacotes não deve ser chamado");
    assert.equal(fs.existsSync(cache), false);
    assert.equal(resultado.status, 4, resultado.stderr);
    assert.match(resultado.stderr, /Node.js 24 não encontrado/);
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
  fs.writeFileSync(node, '#!/bin/sh\nprintf "sondagem\\n" > "$OBSERVACAO"\nprintf "24.22.3\\n"\n', {
    mode: 0o700,
  });

  fs.chmodSync(bin, 0o770);
  for (const comando of ["preparar-runtime", "--ajuda"]) {
    const recusado = invocar([comando]);
    assert.match(recusado.stderr, /Node em cache não está sob custódia/);
    assert.equal(recusado.status, 7);
    assert.equal(fs.existsSync(observacao), false);
  }
  assert.equal(fs.statSync(bin).mode & 0o777, 0o770);

  const explicito = invocar(["preparar-runtime"], { INSTALADOR_NODE: node });
  assert.equal(explicito.status, 0, explicito.stderr);
  assert.equal(fs.readFileSync(observacao, "utf8"), "sondagem\n");
  fs.unlinkSync(observacao);

  fs.chmodSync(bin, 0o700);
  const privado = invocar(["preparar-runtime"]);
  assert.equal(privado.status, 0, privado.stderr);
  assert.equal(fs.readFileSync(observacao, "utf8"), "sondagem\n");
});

it("exige um pedido de preparo isolado e autorização explícita", (t) => {
  const { cache, observacao, invocar } = cenario(t);
  assert.match(invocar(["preparar-runtime", "--modo-teste"]).stderr, /E_USO/);
  assert.match(
    invocar(["preparar-runtime"], { INSTALADOR_PERMITIR_BOOTSTRAP: "0" }).stderr,
    /INSTALADOR_PERMITIR_BOOTSTRAP=1/,
  );
  assert.equal(fs.existsSync(cache), false);
  assert.equal(fs.existsSync(observacao), false);

  const autorizado = invocar(["preparar-runtime"]);
  assert.equal(autorizado.status, 8, autorizado.stderr);
  assert.match(autorizado.stderr, /E_PACOTE/);
  assert.equal(fs.readFileSync(observacao, "utf8"), "update\n");
});

it("preparo ocupado recusa antes de chamar o observador de pacotes", (t) => {
  const { cache, observacao, invocar } = cenario(t);
  fs.mkdirSync(cache, { mode: 0o700 });
  const fd = fs.openSync(cache, "r");
  try {
    assert.equal(
      spawnSync("flock", ["-xn", "3"], { stdio: ["ignore", "ignore", "ignore", fd] }).status,
      0,
    );
    const resultado = invocar(["preparar-runtime"]);
    assert.match(resultado.stderr, /preparação.*em andamento/i);
    assert.equal(fs.existsSync(observacao), false);
  } finally {
    fs.closeSync(fd);
  }
});
