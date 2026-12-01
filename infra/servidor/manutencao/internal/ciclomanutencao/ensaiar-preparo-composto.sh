#!/bin/bash
# Projeta o ensaio do vínculo composto com clientes e transporte descartáveis.
set -euo pipefail
umask 077
if [[ $# != 2 || $EUID == 0 || $EUID != "$UID" ]]; then
  printf 'Uso: bash ensaiar-preparo-composto.sh SDK_GO SCRATCH_PRIVADO (sem root)\n' >&2
  exit 2
fi
sdk=$(/usr/bin/realpath -e -- "$1")
scratch=$(/usr/bin/realpath -e -- "$2")
if [[ $sdk == / || ! -x $sdk/bin/go || $scratch == / || $(stat -c '%u:%a' "$scratch") != "$EUID:700" ]]; then
  printf 'Use um SDK Go local e um scratch privado.\n' >&2
  exit 2
fi
modulo=$(/usr/bin/realpath -e -- "$(dirname -- "$0")/../..")
fonte=$(mktemp -d "$scratch/ciclo-composto-fonte.XXXXXXXX")
trap '/usr/bin/rm -rf -- "$fonte"' EXIT
cp -a -- "$modulo/go.mod" "$modulo/internal" "$fonte/"
cp -- "$fonte/internal/ciclomanutencao/testdata/preparo_composto_linux_test.go" "$fonte/internal/espelho/"
rede=$(/usr/bin/readlink /proc/self/ns/net)
setpriv --no-new-privs bwrap --unshare-all --unshare-user --disable-userns --cap-drop ALL \
 --die-with-parent --new-session --clearenv --ro-bind /usr /usr --symlink usr/bin /bin \
 --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev --dir /run \
 --perms 0700 --size 536870912 --tmpfs /tmp --ro-bind "$fonte" /fonte --ro-bind "$sdk" /sdk \
 --perms 0700 --tmpfs /custodia --remount-ro /custodia --remount-ro / --chdir /fonte --setenv PATH /sdk/bin:/usr/bin:/bin --setenv HOME /tmp \
 --setenv TMPDIR /tmp --setenv GOCACHE /tmp/cache --setenv GOPATH /tmp/gopath \
 --setenv GOTOOLCHAIN local --setenv GOENV off --setenv GOWORK off --setenv GOPROXY off \
 --setenv FA_PREPARO_REDE_HOST "$rede" --setenv GOSUMDB off --setenv CGO_ENABLED 0 --setenv GOMAXPROCS 2 \
 /bin/bash -ec 'umask 022; /sdk/bin/go "$@"' bash test -count=1 -timeout=45s -v -run '^TestDropboxPreparoComposto$' ./internal/espelho
