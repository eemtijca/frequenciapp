#!/bin/sh
# Injeta uma divergência sintética entre o último DDL e a conferência final.
set -eu
if [ "${PGDATABASE:-}" != qa_backup_alterado ] || [ "${PGAPPNAME:-}" != frequenciapp-migrador-go ]; then
  exec /runtime/psql-real "$@"
fi
{
  while IFS= read -r linha; do
    if [ "$linha" = 'SET LOCAL search_path = pg_catalog;' ]; then
      # O migrador só envia esta linha depois das respostas de todos os DDLs
      # e INSERTs. A sessão real ainda está dentro da transação.
      IFS= read -r troca < /tmp/troca-copia-no-sql
      : > "$troca/adulterar"
      i=0
      until [ -s "$troca/adulterado" ]; do
        [ "$i" -lt 100 ] || exit 1
        i=$((i+1))
        /usr/bin/sleep 0.05
      done
    fi
    printf '%s\n' "$linha"
  done
} | /runtime/psql-real "$@"