#!/usr/bin/env bash
# Projeta só o inventário SQL do ensaio em um diretório temporário privado.
set -euo pipefail
umask 077
[[ $# == 1 && -d $1 && ! -L $1 && $(stat -c '%u:%a' -- "$1") == "$(id -u):700" ]]
repo=$(cd -- "$(dirname -- "$0")/../../.." && pwd -P)
mkdir -- "$1/sql"
# O Go confere nomes, quantidade e SHA-256 do inventário inteiro antes de usar SQL.
for fonte in "$repo"/prisma/migrations/*/migration.sql; do
  nome=${fonte%/*}
  [[ ${nome##*/} =~ ^[0-9]{14}_[a-z0-9_]+$ && -f $fonte && ! -L $fonte && ! -L $nome ]]
  cp -- "$fonte" "$1/sql/${nome##*/}.sql"
done
( set -o noclobber; cat -- "$repo/infra/servidor/manutencao/internal/migrador/testemunho-transicao.sql" >"$1/testemunho-transicao.sql" )
