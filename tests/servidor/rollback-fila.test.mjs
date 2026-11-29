// Confere a ordem do rollback da fila com um Docker e um Compose sintéticos.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const raiz = fileURLToPath(new URL("../..", import.meta.url));

function arquivo(caminho, conteudo, modo = 0o600) {
  mkdirSync(dirname(caminho), { recursive: true });
  writeFileSync(caminho, conteudo, { mode: modo });
  chmodSync(caminho, modo);
}

function preparar() {
  const base = mkdtempSync(join(tmpdir(), "frequenciapp-rollback-"));
  const bin = join(base, "bin");
  const compose = join(base, "compose");
  const estado = join(base, "estado");
  const log = join(base, "docker.log");
  mkdirSync(bin, { recursive: true });
  mkdirSync(compose, { recursive: true });
  mkdirSync(estado, { recursive: true });
  arquivo(join(compose, "compose.yml"), "name: teste\nservices: {}\n");
  arquivo(join(compose, "compose.fila.yml"), "name: teste\nservices: {}\n");
  arquivo(join(base, "app.env"), "");
  arquivo(join(base, "ops.env"), "");

  const config = JSON.stringify({
    name: "teste",
    services: {
      app: { volumes: [] },
      db: {
        volumes: [{ type: "volume", source: "pgdata", target: "/var/lib/postgresql/data" }],
      },
      worker: { volumes: [] },
      redis: { volumes: [] },
    },
    volumes: { pgdata: { name: "teste_pgdata" } },
  });
  const containers = JSON.stringify([
    {
      Config: {
        Labels: {
          "com.docker.compose.project": "teste",
          "com.docker.compose.service": "app",
        },
      },
      Mounts: [],
    },
    {
      Config: {
        Labels: {
          "com.docker.compose.project": "teste",
          "com.docker.compose.service": "db",
        },
      },
      Mounts: [
        {
          Type: "volume",
          Name: "teste_pgdata",
          Source: "/var/lib/docker/volumes/teste_pgdata/_data",
          Destination: "/var/lib/postgresql/data",
        },
      ],
    },
    {
      Config: {
        Labels: {
          "com.docker.compose.project": "teste",
          "com.docker.compose.service": "worker",
        },
      },
      Mounts: [],
    },
    {
      Config: {
        Labels: {
          "com.docker.compose.project": "teste",
          "com.docker.compose.service": "redis",
        },
      },
      Mounts: [],
    },
  ]);

  arquivo(
    join(bin, "docker"),
    `#!/usr/bin/env bash
set -Eeuo pipefail
printf '%s\\n' "$*" >> "$DOCKER_LOG"
if [ "$1" = info ]; then
  printf '{"ID":"daemon-teste"}\\n'
  exit 0
fi
if [ "$1" = inspect ]; then
  printf '%s\\n' "$CONTAINERS_JSON"
  exit 0
fi
case " $* " in
  *" config --format json "*)
    printf '%s\\n' "$CONFIG_JSON"
    ;;
  *" ps -aq "*)
    printf 'id-app\\nid-db\\nid-worker\\nid-redis\\n'
    ;;
  *" ps --status running --services "*)
    [ -f "$ESTADO/worker-parado" ] || printf 'worker\\n'
    [ -f "$ESTADO/redis-parado" ] || printf 'redis\\n'
    ;;
  *" stop worker "*)
    touch "$ESTADO/worker-parado"
    ;;
  *" stop redis "*)
    touch "$ESTADO/redis-parado"
    ;;
  *" up -d app "*)
    printf 'UP:%s:%s:%s\\n' "\${FILA_HABILITADA:-}" "\${FILA_PLANILHA_TRANSPORTE:-}" "\${FILA_TRABALHOS_HABILITADA:-}" >> "$DOCKER_LOG"
    ;;
  *)
    printf 'comando sintético não previsto: %s\\n' "$*" >&2
    exit 1
    ;;
esac
`,
    0o755,
  );

  const ambiente = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    DOCKER_LOG: log,
    CONFIG_JSON: config,
    CONTAINERS_JSON: containers,
    ESTADO: estado,
    COMPOSE_PROJECT_NAME: "teste",
    COMPOSE_DIR: compose,
    APP_DIR: compose,
    COMPOSE_ARQUIVOS: "compose.yml:compose.fila.yml",
    FILA_HABILITADA: "true",
    APP_ENV_FILE: join(base, "app.env"),
    OPS_ENV_FILE: join(base, "ops.env"),
    ESTADO_DIR: estado,
    LOG_DIR: join(base, "log"),
    SERVIDOR_CONFIG_DIR: join(base, "config"),
    SERVIDOR_IDENTIDADE_ARQUIVO: join(base, "config", "identidade.json"),
    SERVIDOR_LOCK_DIR: join(base, "locks"),
    SERVIDOR_AMBIENTE_INJETADO: "true",
  };
  mkdirSync(ambiente.ESTADO_DIR, { recursive: true });
  mkdirSync(ambiente.LOG_DIR, { recursive: true });
  mkdirSync(ambiente.SERVIDOR_CONFIG_DIR, { recursive: true });
  mkdirSync(ambiente.SERVIDOR_LOCK_DIR, { recursive: true, mode: 0o700 });
  chmodSync(ambiente.SERVIDOR_LOCK_DIR, 0o700);
  return { base, ambiente, log, estado };
}

function executar(programa, argumentos, ambiente) {
  const resultado = spawnSync("bash", [programa, ...argumentos], {
    encoding: "utf8",
    env: ambiente,
    timeout: 30_000,
  });
  assert.ifError(resultado.error);
  assert.equal(resultado.status, 0, resultado.stderr);
  return resultado;
}

function lerLog(caminho) {
  return readFileSync(caminho, "utf8").trim().split("\n");
}

test("o rollback parcial para o worker antes de o app assumir o modo direto", () => {
  const { base, ambiente, log } = preparar();
  try {
    executar(join(raiz, "scripts/servidor/identidade.sh"), ["--adotar", "--confirmar"], ambiente);
    executar(join(raiz, "scripts/servidor/rollback-fila.sh"), ["parcial"], ambiente);
    const linhas = lerLog(log);
    const worker = linhas.findIndex((linha) => linha.endsWith(" stop worker"));
    const app = linhas.findIndex((linha) => linha.startsWith("UP:"));
    assert.ok(worker >= 0, "o worker não foi parado");
    assert.ok(app >= 0, "o app não foi recriado");
    assert.ok(worker < app, "o app assumiu antes de o worker parar");
    assert.match(linhas[app], /^UP:true:direto:false$/);
    assert.ok(!linhas.some((linha) => /(^| )down( |$)|--remove-orphans/.test(linha)));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("o rollback total para worker e Redis antes de subir sem o overlay", () => {
  const { base, ambiente, log, estado } = preparar();
  try {
    executar(join(raiz, "scripts/servidor/identidade.sh"), ["--adotar", "--confirmar"], ambiente);
    rmSync(join(estado, "worker-parado"), { force: true });
    rmSync(join(estado, "redis-parado"), { force: true });
    executar(join(raiz, "scripts/servidor/rollback-fila.sh"), ["total"], ambiente);
    const linhas = lerLog(log);
    const worker = linhas.findIndex((linha) => linha.endsWith(" stop worker"));
    const redis = linhas.findIndex((linha) => linha.endsWith(" stop redis"));
    const app = linhas.findIndex((linha) => linha.startsWith("UP:"));
    assert.ok(worker >= 0, "o worker não foi parado");
    assert.ok(redis >= 0, "o Redis não foi parado");
    assert.ok(app >= 0, "o app não foi recriado");
    assert.ok(worker < redis && redis < app, "o app subiu antes de worker e Redis pararem");
    assert.match(linhas[app], /^UP:false::$/);
    assert.ok(
      !linhas.some((linha) => /(^| )down(?:[[:space:]]+-v)?( |$)|--remove-orphans/.test(linha)),
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
