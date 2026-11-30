#!/bin/bash
# Prova o backup e a recuperação local Go, incluindo a recuperação legada opcional.
set -euo pipefail
umask 077
if [[ ( $# != 3 && ( $# != 4 || ${4:-} != --legado ) ) || $EUID == 0 || $UID != "$EUID" ]]; then
  printf 'Uso: bash ensaiar-restauracao-local.sh DIRETORIO_SDK ROOTFS_QA SCRATCH_PRIVADO [--legado] (sem root)\n' >&2
  exit 2
fi
sdk=$(/usr/bin/realpath -e -- "$1")
root=$(/usr/bin/realpath -e -- "$2")
scratch=$(/usr/bin/realpath -e -- "$3")
modulo=$(/usr/bin/realpath -e -- "$(dirname -- "$0")/../..")
if [[ $sdk == / || ! -x $sdk/bin/go || $scratch == / || $root != "$scratch"/* || $(stat -c '%u:%a' "$scratch") != "$EUID:700" || $(stat -c '%u' "$root") != "$EUID" ]]; then
  printf 'Use uma projeção PostgreSQL em scratch privado.\n' >&2
  exit 2
fi
for caminho in /runtime /usr/lib/postgresql/17/bin /usr/bin; do
  [[ -d $root$caminho && ! -L $root$caminho ]] || exit 2
done
for bin in /usr/lib/postgresql/17/bin/{postgres,initdb,pg_ctl,psql,pg_dump,pg_restore} /usr/bin/{gpg,gpg-agent,gpgconf,age,age-keygen}; do
  if [[ ! -x $root$bin || $(/usr/bin/realpath -e -- "$root$bin") != "$root"/* ]]; then
    printf 'Ferramenta ausente ou fora da projeção: %s\n' "$bin" >&2
    exit 2
  fi
done
legado=()
filtro='^Test(EntradaAgendadaProduzBackup|RestauracaoLocal)Postgres17$'
if [[ ${4:-} == --legado ]]; then
  produtor="$modulo/../../../scripts/servidor/recibos.mjs"
  if ! node=$(/usr/bin/realpath -e -- "$root/runtime/node") ||
    [[ $node != "$root"/* || ! -f $node || ! -x $node || ! -f $produtor || -L $produtor ]]; then
    printf 'O ensaio legado exige Node na projeção e o produtor versionado de recibos.\n' >&2
    exit 2
  fi
  legado=(--ro-bind "$node" /runtime/node --ro-bind "$produtor" /runtime/recibos.mjs --setenv FREQUENCIAPP_RESTAURACAO_LEGADA_QA 1)
  filtro='^Test(EntradaAgendadaProduzBackup|RestauracaoLocal|RestauracaoLegada)Postgres17$'
fi
rodada=$(mktemp -d "$scratch/restauracao-local.XXXXXXXX")
if [[ ${4:-} == --legado ]]; then
  touch -- "$rodada/node" "$rodada/recibos.mjs"
fi
printf 'Recibos: %s\n' "$rodada"
base=(/usr/bin/setpriv --no-new-privs /usr/bin/bwrap --unshare-all --unshare-user --disable-userns --cap-drop ALL --die-with-parent --new-session --clearenv)
rc=0
"${base[@]}" --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --proc /proc --dev /dev --tmpfs /tmp --dir /run --ro-bind "$sdk" /sdk --ro-bind "$modulo" /src --bind "$rodada" /out \
  --setenv PATH /sdk/bin:/usr/bin:/bin --setenv HOME /tmp --setenv GOCACHE /tmp/cache --setenv GOPATH /tmp/gopath \
  --setenv GOTOOLCHAIN local --setenv GOENV off --setenv GOPROXY off --setenv GOSUMDB off --setenv GOWORK off \
  --setenv CGO_ENABLED 0 --setenv GOMAXPROCS 2 --chdir /src \
  /sdk/bin/go test -c -o /out/rotina.test ./internal/rotina > "$rodada/build.log" 2>&1 || rc=$?
printf '%s\n' "$rc" > "$rodada/build.exit"
if [[ $rc != 0 ]]; then cat "$rodada/build.log"; exit "$rc"; fi
/usr/bin/timeout -k 5s 120s "${base[@]}" --ro-bind "$root" / --ro-bind "$rodada" /runtime "${legado[@]}" --proc /proc --dev /dev \
  --size 67108864 --tmpfs /dev/shm --size 268435456 --tmpfs /tmp --size 1048576 --tmpfs /run \
  --setenv HOME /tmp --setenv TMPDIR /tmp --setenv LC_ALL C --setenv TZ UTC --setenv PATH /usr/bin:/bin \
  --setenv FREQUENCIAPP_ROTINA_QA 1 --setenv FREQUENCIAPP_RESTAURACAO_LOCAL_QA 1 --chdir / \
  /runtime/rotina.test -test.v -test.run "$filtro" -test.timeout=110s \
  > "$rodada/ensaio.log" 2>&1 || rc=$?
printf '%s\n' "$rc" > "$rodada/ensaio.exit"
cat "$rodada/ensaio.log"
exit "$rc"
