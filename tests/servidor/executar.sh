#!/usr/bin/env bash
# Executa os ensaios do servidor em ordem, do mais rápido ao descartável.
set -Eeuo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

node --test "$DIR/rollback-fila.test.mjs"
node --test "$DIR/backup-compat.test.mjs"
bash "$DIR/rollback-fila.sh"
bash "$DIR/confirmacao.sh"
bash "$DIR/concorrencia.sh"
bash "$DIR/locks-operador.sh"
bash "$DIR/atualizacao.sh"
bash "$DIR/backup-restauracao.sh"
bash "$DIR/nginx-acme.sh"
bash "$DIR/restauracao-url.sh"
bash "$DIR/privilegios-preview.sh"
bash "$DIR/atualizacao-integracao.sh"

printf 'Todos os ensaios do servidor foram concluídos.\n'
