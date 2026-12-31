#!/usr/bin/env bash
# Executa os ensaios do servidor em ordem, do mais rápido ao descartável.
set -Eeuo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

node --test "$DIR/rollback-fila.test.mjs"
bash "$DIR/rollback-fila.sh"
bash "$DIR/concorrencia.sh"
bash "$DIR/locks-operador.sh"
bash "$DIR/nginx-acme.sh"
bash "$DIR/privilegios-preview.sh"
node "$DIR/logs-correlacionados.mjs"

printf 'Todos os ensaios do servidor foram concluídos.\n'
