#!/usr/bin/env bash
# Prepara o PostgreSQL e o Redis exclusivos da rodada e executa a integração da fila.
set -Eeuo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RAIZ="$(cd "$DIR/../../.." && pwd)"
export FILA_RUN_ID="${FILA_RUN_ID:-$(date +%s)-$$}"
export FILA_AMBIENTE_ARQUIVO="${FILA_AMBIENTE_ARQUIVO:-/tmp/opencode/frequenciapp-fila-${FILA_RUN_ID}.env}"

node "$DIR/provisionar.mjs" criar
trap 'node "$DIR/provisionar.mjs" limpar >/dev/null 2>&1 || true' EXIT

set -a
# shellcheck disable=SC1090
. "$FILA_AMBIENTE_ARQUIVO"
set +a

cd "$RAIZ"
pnpm exec vitest run --config vitest.fila.config.ts "$@"
