#!/bin/bash
# Executa a prova PostgreSQL 17 e Dropbox TLS sintético em namespaces descartáveis.
set -euo pipefail
umask 077
if [[ $# != 3 || $EUID == 0 ]]; then
  printf 'Uso: ensaiar-dropbox.sh DIRETORIO_SDK ROOTFS_QA SCRATCH_PRIVADO (sem root)\n' >&2
  exit 2
fi
sdk=$(/usr/bin/realpath -e -- "$1")
root=$(/usr/bin/realpath -e -- "$2")
scratch=$(/usr/bin/realpath -e -- "$3")
modulo=$(/usr/bin/realpath -e -- "$(dirname -- "$0")/../..")
if [[ $sdk == / || ! -x $sdk/bin/go || $scratch == / || $root != "$scratch"/* || $(stat -c '%u:%a' "$scratch") != "$EUID:700" || $(stat -c '%u' "$root") != "$EUID" ]]; then
  printf 'A projeção dos binários precisa pertencer ao scratch privado.\n' >&2
  exit 2
fi
for caminho in /runtime /usr/lib/postgresql/17/bin /usr/bin; do
  [[ -d $root$caminho && ! -L $root$caminho ]]
done
for bin in /usr/lib/postgresql/17/bin/{postgres,initdb,pg_ctl,psql,pg_dump,pg_restore} /usr/bin/{gpg,gpg-agent}; do
  if [[ ! -x $root$bin || $(/usr/bin/realpath -e -- "$root$bin") != "$root"/* ]]; then
    printf 'Ferramenta ausente ou fora da projeção: %s\n' "$bin" >&2
    exit 2
  fi
done
rodada=$(mktemp -d "$scratch/dropbox-pg17.XXXXXXXX")
printf 'Recibos: %s\n' "$rodada"
base=(/usr/bin/setpriv --no-new-privs /usr/bin/bwrap --unshare-all --unshare-user --disable-userns --cap-drop ALL --die-with-parent --new-session --clearenv)
rc=0
"${base[@]}" --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --proc /proc --dev /dev --tmpfs /tmp --dir /run --ro-bind "$sdk" /sdk --ro-bind "$modulo" /src --bind "$rodada" /out \
  --setenv PATH /sdk/bin:/usr/bin:/bin --setenv HOME /tmp --setenv GOCACHE /tmp/cache --setenv GOPATH /tmp/gopath \
  --setenv GOTOOLCHAIN local --setenv GOENV off --setenv GOPROXY off --setenv GOSUMDB off --setenv GOWORK off \
  --setenv CGO_ENABLED 0 --setenv GOMAXPROCS 2 --chdir /src \
  /sdk/bin/go test -c -o /out/espelho.test ./internal/espelho > "$rodada/build.log" 2>&1 || rc=$?
printf '%s\n' "$rc" > "$rodada/build.exit"
if [[ $rc != 0 ]]; then cat "$rodada/build.log"; exit "$rc"; fi
/usr/bin/timeout -k 5s 105s "${base[@]}" --ro-bind "$root" / --ro-bind "$rodada" /runtime --proc /proc --dev /dev \
  --size 67108864 --tmpfs /dev/shm --size 268435456 --tmpfs /tmp --size 1048576 --tmpfs /run \
  --setenv HOME /tmp --setenv TMPDIR /tmp --setenv LC_ALL C --setenv TZ UTC --setenv PATH /usr/bin:/bin \
  --setenv FREQUENCIAPP_DROPBOX_QA 1 --chdir / \
  /runtime/espelho.test -test.v -test.run '^TestDropbox' -test.timeout=95s > "$rodada/ensaio.log" 2>&1 || rc=$?
printf '%s\n' "$rc" > "$rodada/ensaio.exit"
cat "$rodada/ensaio.log"
exit "$rc"
