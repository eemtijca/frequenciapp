// Exercita o launcher público e a separação entre a trava do instalador e as rotinas.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const LAUNCHER = fileURLToPath(new URL("../../instalar.sh", import.meta.url));

function cenario(t) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-launcher-"));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const node = path.join(raiz, "node-do-ensaio");
  // Somente a detecção da versão é dublada; o launcher entra na CLI real.
  fs.writeFileSync(
    node,
    `#!/bin/sh
set -eu
if [ "\${1:-}" = -p ]; then printf '%s\\n' 24.22.3; exit 0; fi
exec "$NODE_ENSAIO" "$@"
`,
    { mode: 0o700 },
  );
  const config = path.join(raiz, "etc/frequenciapp");
  const legada = path.join(raiz, "var/lock/rotinas");
  fs.mkdirSync(config, { recursive: true, mode: 0o700 });
  fs.mkdirSync(legada, { recursive: true, mode: 0o700 });
  const travaLegada = path.join(legada, "instalador.lock");
  fs.writeFileSync(travaLegada, "conteúdo da trava anterior\n", { mode: 0o600 });
  fs.writeFileSync(
    path.join(config, "app.env"),
    "POSTGRES_DB=frequencia\nPOSTGRES_USER=frequencia\n",
    {
      mode: 0o600,
    },
  );
  fs.writeFileSync(path.join(config, "ops.env"), `SERVIDOR_LOCK_DIR=${legada}\n`, { mode: 0o600 });
  const invocar = (argumentos, variaveis = {}) => {
    const executado = spawnSync("bash", [LAUNCHER, ...argumentos, "--modo-teste", "--json"], {
      cwd: raiz,
      env: {
        PATH: "/usr/sbin:/usr/bin:/sbin:/bin",
        HOME: raiz,
        INSTALADOR_NODE: node,
        INSTALADOR_RAIZ: raiz,
        NODE_ENSAIO: process.execPath,
        ...variaveis,
      },
      encoding: "utf8",
      timeout: 10000,
    });
    assert.ifError(executado.error);
    assert.equal(executado.status, 7, `${executado.stdout}\n${executado.stderr}`);
    return JSON.parse(executado.stdout).erros[0].mensagem;
  };
  return {
    raiz,
    invocar,
    travaLegada,
    trava: path.join(raiz, "run/frequenciapp-instalador/instalador.lock"),
  };
}

it("executor e alias usam a mesma trava do instalador sem abrir a trava legada", (t) => {
  const { invocar, travaLegada, trava } = cenario(t);
  for (const flag of ["--simular", "--dry-run"]) {
    assert.match(invocar(["executor", "--somente-config", flag]), /par ativo/);
    assert.equal(fs.existsSync(trava), false);
  }
  assert.match(invocar(["executor", "--somente-config", "--sim"]), /par ativo/);
  const primeira = fs.statSync(trava);
  assert.equal(primeira.mode & 0o777, 0o600);
  assert.match(invocar(["manutencao", "--somente-config", "--yes"]), /par ativo/);
  const segunda = fs.statSync(trava);
  assert.equal(segunda.dev, primeira.dev);
  assert.equal(segunda.ino, primeira.ino);
  assert.equal(fs.readFileSync(travaLegada, "utf8"), "conteúdo da trava anterior\n");
  assert.equal(spawnSync("flock", ["-n", trava, "true"]).status, 0);
});

it("recusa um diretório de trava sem custódia sem modificar seus metadados", (t) => {
  const { raiz, invocar } = cenario(t);
  const diretorio = path.join(raiz, "trava-compartilhada");
  fs.mkdirSync(diretorio);
  fs.chmodSync(diretorio, 0o770);
  assert.match(
    invocar(["executor", "--somente-config", "--sim"], { INSTALADOR_LOCK_DIR: diretorio }),
    /diretório.*trava|custódia/,
  );
  assert.equal(fs.statSync(diretorio).mode & 0o777, 0o770);
  assert.deepEqual(fs.readdirSync(diretorio), []);
});

it("aplicar e retomar par-ativo recusam no launcher público sem criar trava", (t) => {
  const { raiz, invocar, trava } = cenario(t);
  const diretorio = path.join(raiz, "trava-publica");
  for (const flags of [[], ["--retomar"]]) {
    assert.match(
      invocar(["aplicar", "--estagio-cron", "par-ativo", "--sim", ...flags], {
        INSTALADOR_LOCK_DIR: diretorio,
      }),
      /par-ativo.*laboratório/,
    );
    assert.equal(fs.existsSync(diretorio), false);
    assert.equal(fs.existsSync(trava), false);
  }
});
