#!/usr/bin/env bash
# Ensina o rollback da fila em uma pilha descartável, com worker e Redis ativos.
set -Eeuo pipefail

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/frequenciapp-rollback-fila.XXXXXX")
projeto="frequenciapp-rollback-$$"
arquivos="$tmp/compose"
estado="$tmp/estado"

limpar() {
  docker compose --project-directory "$arquivos" --project-name "$projeto" \
    -f "$arquivos/compose.yml" -f "$arquivos/compose.fila.yml" \
    down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap limpar EXIT

falhar() {
  printf 'FALHOU: %s\n' "$*" >&2
  exit 1
}

mkdir -p "$arquivos" "$estado" "$tmp/config" "$tmp/locks"
chmod 700 "$tmp/locks"
: >"$tmp/app.env"
: >"$tmp/ops.env"
chmod 600 "$tmp/app.env" "$tmp/ops.env"

cat >"$arquivos/compose.yml" <<'YAML'
name: ${COMPOSE_PROJECT_NAME}
services:
  db:
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: frequencia
      POSTGRES_PASSWORD: frequencia
      POSTGRES_DB: frequencia
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U frequencia -d frequencia"]
      interval: 1s
      timeout: 3s
      retries: 30
  app:
    image: postgres:17-alpine
    depends_on:
      db:
        condition: service_healthy
    environment:
      PGPASSWORD: frequencia
      FILA_PLANILHA_TRANSPORTE: ${FILA_PLANILHA_TRANSPORTE:-direto}
    command:
      - sh
      - -c
      - |
        set -e
        if [ "$${FILA_PLANILHA_TRANSPORTE:-direto}" = "direto" ]; then
          psql -h db -U frequencia -d frequencia -v ON_ERROR_STOP=1 -c \
            "update fila_planilha set estado = 'CONCLUIDO' where estado = 'PENDENTE'" >/dev/null
          psql -h db -U frequencia -d frequencia -v ON_ERROR_STOP=1 -c \
            "insert into app_execucoes default values" >/dev/null
        fi
        while true; do sleep 3600; done
volumes:
  pgdata:
YAML

cat >"$arquivos/compose.fila.yml" <<'YAML'
services:
  app:
    environment:
      FILA_PLANILHA_TRANSPORTE: ${FILA_PLANILHA_TRANSPORTE:-bullmq}
  worker:
    image: postgres:17-alpine
    depends_on:
      db:
        condition: service_healthy
    environment:
      PGPASSWORD: frequencia
    command:
      - sh
      - -c
      - |
        while true; do
          psql -h db -U frequencia -d frequencia -v ON_ERROR_STOP=1 -c \
            "insert into worker_batimentos default values" >/dev/null 2>&1 || true
          sleep 1
        done
  redis:
    image: valkey/valkey:9-alpine
    command: ["valkey-server", "--appendonly", "yes", "--dir", "/data"]
    volumes:
      - redisdata:/data
volumes:
  redisdata:
YAML

export COMPOSE_PROJECT_NAME="$projeto"
export APP_DIR="$arquivos"
export COMPOSE_DIR="$arquivos"
export COMPOSE_ARQUIVOS="compose.yml:compose.fila.yml"
export APP_ENV_FILE="$tmp/app.env"
export OPS_ENV_FILE="$tmp/ops.env"
export ESTADO_DIR="$estado"
export LOG_DIR="$tmp/log"
export SERVIDOR_CONFIG_DIR="$tmp/config"
export SERVIDOR_IDENTIDADE_ARQUIVO="$tmp/config/identidade.json"
export SERVIDOR_LOCK_DIR="$tmp/locks"
export SERVIDOR_AMBIENTE_INJETADO=true
export FILA_HABILITADA=true
mkdir -p "$LOG_DIR"

compose() {
  docker compose --project-directory "$arquivos" --project-name "$projeto" \
    --env-file "$APP_ENV_FILE" --env-file "$OPS_ENV_FILE" \
    -f "$arquivos/compose.yml" -f "$arquivos/compose.fila.yml" "$@"
}

sql() {
  compose exec -T db psql -U frequencia -d frequencia -v ON_ERROR_STOP=1 -tAc "$1"
}

FILA_PLANILHA_TRANSPORTE=bullmq compose up -d --wait
"$raiz/scripts/servidor/identidade.sh" --adotar --confirmar >/dev/null

sql "create table fila_planilha (
  id bigserial primary key,
  estado text not null,
  atualizado_em timestamptz not null default now()
)"
sql "create table trabalhos (
  id uuid primary key default gen_random_uuid(),
  estado text not null,
  tentativas integer not null default 0
)"
sql "create table worker_batimentos (
  id bigserial primary key,
  em timestamptz not null default now()
)"
sql "create table app_execucoes (
  id bigserial primary key,
  em timestamptz not null default now()
)"
sql "insert into fila_planilha (estado) values ('PENDENTE')"
sql "insert into trabalhos (estado, tentativas) values ('PENDENTE', 0)"
sql "insert into worker_batimentos default values"

esperar_batimento() {
  local anterior atual
  anterior=$(sql "select count(*) from worker_batimentos")
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    sleep 1
    atual=$(sql "select count(*) from worker_batimentos")
    [ "$atual" -gt "$anterior" ] && return 0
  done
  falhar "o worker sintético não registrou batimentos."
}

esperar_batimento

bash "$raiz/scripts/servidor/rollback-fila.sh" parcial >/dev/null

if compose ps --status running --services | grep -qx worker; then
  falhar "o worker continuou ativo no rollback parcial."
fi
if [ "$(sql "select estado from fila_planilha order by id limit 1")" != "CONCLUIDO" ]; then
  falhar "o caminho direto não processou a fila de planilhas no rollback parcial."
fi
if [ "$(sql "select estado || ':' || tentativas from trabalhos order by id limit 1")" != "PENDENTE:0" ]; then
  falhar "o rollback parcial alterou o trabalho genérico."
fi
if [ "$(sql "select count(*) from app_execucoes")" -lt 1 ]; then
  falhar "o app não assumiu o caminho direto no rollback parcial."
fi
if [ "$(sql "select bool_and(b.em <= a.em) from worker_batimentos b cross join app_execucoes a")" != "t" ]; then
  falhar "o app assumiu antes de o worker parar."
fi

compose stop app >/dev/null
sql "insert into fila_planilha (estado) values ('PENDENTE')"
antes=$(sql "select max(id) from worker_batimentos")

bash "$raiz/scripts/servidor/rollback-fila.sh" total >/dev/null

if compose ps --status running --services | grep -qxE 'worker|redis'; then
  falhar "worker ou Redis continuaram ativos no rollback total."
fi
if [ "$(sql "select estado from fila_planilha order by id desc limit 1")" != "CONCLUIDO" ]; then
  falhar "o caminho direto não processou a fila de planilhas no rollback total."
fi
if [ "$(sql "select estado || ':' || tentativas from trabalhos order by id limit 1")" != "PENDENTE:0" ]; then
  falhar "o rollback total alterou o trabalho genérico."
fi
if [ "$(sql "select count(*) from worker_batimentos where id > $antes")" -gt 0 ]; then
  falhar "o worker continuou registrando batimentos no rollback total."
fi
if ! docker volume ls --format '{{.Name}}' | grep -qx "${projeto}_pgdata"; then
  falhar "o volume do PostgreSQL não foi preservado."
fi
if ! docker volume ls --format '{{.Name}}' | grep -qx "${projeto}_redisdata"; then
  falhar "o volume do Redis não foi preservado."
fi

printf 'Rollback da fila conferido com worker e Redis ativos.\n'
