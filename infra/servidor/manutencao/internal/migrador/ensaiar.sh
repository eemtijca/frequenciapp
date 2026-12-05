#!/bin/bash
# Compila a regressão sem rede e a executa num PostgreSQL 17 descartável.
set -euo pipefail
umask 077
if [[ ( $# != 3 && ( $# != 4 || ${4:-} != --backup-age ) ) || $UID != 1000 || $EUID != 1000 ]]; then
  printf 'Uso: ensaiar.sh DIRETORIO_SDK ROOTFS_POSTGRES SCRATCH_PRIVADO [--backup-age] (UID 1000)\n' >&2
  exit 2
fi
sdk=$(/usr/bin/realpath -e -- "$1")
root=$(/usr/bin/realpath -e -- "$2")
scratch=$(/usr/bin/realpath -e -- "$3")
modulo=$(/usr/bin/realpath -e -- "$(dirname -- "$0")/../..")
rede=$(/usr/bin/readlink /proc/self/ns/net)
[[ $sdk != / && $root != / && $scratch != / && -x $sdk/bin/go && -d $root/runtime ]]
for cliente in postgres initdb pg_ctl psql pg_dump pg_restore; do
  if [[ ! -x $root/usr/lib/postgresql/17/bin/$cliente ]]; then
    printf 'Binário PostgreSQL 17 ausente na projeção: %s\n' "$cliente" >&2
    exit 2
  fi
done
age=()
cliente_real=()
custodia=()
if [[ ${4:-} == --backup-age ]]; then
  [[ -x $root/usr/bin/age && -x $root/usr/bin/age-keygen ]]
  age=(--setenv FA_MIGRADOR_BACKUP_AGE 1)
fi
[[ $(stat -c '%u:%a' "$scratch") == 1000:700 ]]
rodada=$(mktemp -d "$scratch/migrador.XXXXXXXX")
printf 'Recibos: %s\n' "$rodada"
if [[ ${4:-} == --backup-age ]]; then
  cp -- "$root/usr/lib/postgresql/17/bin/psql" "$rodada/psql-real"
  install -m 700 -- "$modulo/internal/migrador/testdata/psql-backup.sh" "$rodada/psql-backup"
  cliente_real=(--ro-bind "$rodada/psql-backup" /usr/lib/postgresql/17/bin/psql)
  custodia=(/usr/bin/python3 -I "$modulo/internal/migrador/testdata/custodia.py" "$rodada")
fi
repositorio=$(/usr/bin/realpath -e -- "$modulo/../../..")
git_local() { /usr/bin/env -i PATH=/usr/bin:/bin GIT_CONFIG_NOSYSTEM=1 GIT_NO_REPLACE_OBJECTS=1 HOME=/nonexistent /usr/bin/git -C "$repositorio" "$@"; }
base_sql=39eec61e86f505fc21a894b0f7ddb6006ab2f119
alvo_sql=c9ec456829188b4dbc12f15814eeef6ff4b8c5a6
git_local merge-base --is-ancestor "$base_sql" "$alvo_sql"
git_local ls-tree -r "$alvo_sql" -- prisma/migrations >"$rodada/sql.git"
git_local diff --no-renames --name-status "$base_sql" "$alvo_sql" -- prisma/migrations >"$rodada/delta.git"
[[ $(wc -l <"$rodada/delta.git") == 4 ]]
mkdir -m 700 "$rodada/sql"
while IFS=$'\t' read -r estado caminho; do
  [[ $estado == A && $caminho =~ ^prisma/migrations/[0-9]{14}_[a-z0-9_]+/migration\.sql$ ]]
done <"$rodada/delta.git"
while IFS=$'\t' read -r metadados caminho; do
  [[ $metadados =~ ^100644\ blob\ [0-9a-f]{40}$ ]]
  [[ $caminho != prisma/migrations/migration_lock.toml ]] || continue
  [[ $caminho =~ ^prisma/migrations/([0-9]{14}_[a-z0-9_]+)/migration\.sql$ ]]
  git_local cat-file blob "${metadados##* }" >"$rodada/sql/${BASH_REMATCH[1]}.sql"
done <"$rodada/sql.git"
cp "$modulo/internal/migrador/testemunho-transicao.sql" "$rodada/testemunho-transicao.sql"
base=(/usr/bin/setpriv --no-new-privs /usr/bin/bwrap --unshare-all --unshare-user --disable-userns --cap-drop ALL --die-with-parent --new-session --clearenv)
rc=0
"${base[@]}" --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --proc /proc --dev /dev --tmpfs /tmp --dir /run --ro-bind "$sdk" /sdk --ro-bind "$modulo" /src --bind "$rodada" /out \
  --setenv PATH /sdk/bin:/usr/bin:/bin --setenv HOME /tmp --setenv GOCACHE /tmp/gocache --setenv GOPATH /tmp/gopath \
  --setenv GOTOOLCHAIN local --setenv GOENV off --setenv GOPROXY off --setenv GOSUMDB off --setenv GOWORK off \
  --setenv CGO_ENABLED 0 --setenv GOMAXPROCS 2 --chdir /src \
  /bin/bash -ec '
    go test -buildvcs=false -tags=migrador_pg17 -c -o /out/migrador.test ./internal/migrador
    if [[ $1 == --backup-age ]]; then
      go build -buildvcs=false -o /out/custodiante ./internal/custodiadigital/testdata/ator
    fi
  ' -- "${4:-}" >"$rodada/build.log" 2>&1 || rc=$?
printf '%d\n' "$rc" >"$rodada/build.exit"
if [[ $rc != 0 ]]; then cat "$rodada/build.log"; exit "$rc"; fi
mkdir -m 700 "$rodada/runtime"
cp -r -- "$rodada/migrador.test" "$rodada/sql" "$rodada/testemunho-transicao.sql" "$rodada/runtime/"
if [[ ${4:-} == --backup-age ]]; then cp -- "$rodada/psql-real" "$rodada/runtime/"; fi
/usr/bin/env -i /usr/bin/timeout -k 5s 120s "${custodia[@]}" "${base[@]}" --ro-bind "$root" / --ro-bind "$rodada/runtime" /runtime --proc /proc --dev /dev \
  "${cliente_real[@]}" \
  --size 67108864 --tmpfs /dev/shm --size 268435456 --tmpfs /tmp --size 1048576 --tmpfs /run \
  --setenv HOME /tmp --setenv TMPDIR /tmp --setenv TZ UTC --setenv PATH /usr/bin:/bin --setenv LC_ALL C \
  --setenv FA_MIGRADOR_REDE_HOST "$rede" "${age[@]}" --chdir / \
  /runtime/migrador.test -test.v -test.run '^(TestExecutorPostgres17|TestDestinoPinadoPostgres17)$' -test.timeout=105s >"$rodada/ensaio.log" 2>&1 || rc=$?
printf '%d\n' "$rc" >"$rodada/ensaio.exit"
cat "$rodada/ensaio.log"
exit "$rc"
