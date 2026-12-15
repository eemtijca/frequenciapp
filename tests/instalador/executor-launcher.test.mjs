// Exercita o launcher público e o alias com a trava real e um Node observador.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const LAUNCHER = fileURLToPath(new URL("../../instalar.sh", import.meta.url));

for (const comando of ["executor", "manutencao"]) {
  it(`${comando}: retém a trava na publicação, mas não escreve na prévia`, () => {
    const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "frequenciapp-launcher-"));
    try {
      const node = path.join(raiz, "node-observador");
      const trava = path.join(raiz, "trava");
      fs.writeFileSync(
        node,
        `#!/bin/sh
set -eu
if [ "\${1:-}" = -p ]; then printf '%s\\n' 24.22.3; exit 0; fi
case "$1" in */scripts/instalador/cli.mjs) ;; *) exit 2 ;; esac
shift
arquivo="$INSTALADOR_LOCK_DIR/instalador.lock"
if [ ! -e "$arquivo" ]; then
  printf '%s\\n' "$1 sem gravação"
elif ! flock -n "$arquivo" true; then
  printf '%s\\n' "$1 com exclusão"
else
  exit 3
fi
`,
        { mode: 0o700 },
      );
      const invocar = (flag) => {
        const executado = spawnSync("bash", [LAUNCHER, comando, flag], {
          env: {
            PATH: "/usr/sbin:/usr/bin:/sbin:/bin",
            HOME: raiz,
            INSTALADOR_NODE: node,
            INSTALADOR_LOCK_DIR: trava,
          },
          encoding: "utf8",
          timeout: 10000,
        });
        assert.ifError(executado.error);
        assert.equal(executado.status, 0, executado.stderr);
        return executado.stdout.trim();
      };
      assert.equal(invocar("--simular"), `${comando} sem gravação`);
      assert.equal(invocar("--dry-run"), `${comando} sem gravação`);
      assert.equal(fs.existsSync(trava), false);
      assert.equal(invocar("--sim"), `${comando} com exclusão`);
      assert.equal(
        spawnSync("flock", ["-n", path.join(trava, "instalador.lock"), "true"]).status,
        0,
      );
    } finally {
      fs.rmSync(raiz, { recursive: true, force: true });
    }
  });
}
