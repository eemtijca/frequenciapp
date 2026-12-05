#!/bin/bash
# Compila o coordenador e ensaia backup e diagnósticos em namespaces independentes.
set -euo pipefail
umask 077
if [[ $# != 3 || $EUID == 0 || $EUID != "$UID" ]]; then
  printf 'Uso: bash ensaiar.sh DIRETORIO_SDK ROOTFS_QA SCRATCH_PRIVADO (sem root)\n' >&2
  exit 2
fi
sdk=$(/usr/bin/realpath -e -- "$1")
root=$(/usr/bin/realpath -e -- "$2")
scratch=$(/usr/bin/realpath -e -- "$3")
modulo=$(/usr/bin/realpath -e -- "$(dirname -- "$0")/../..")
[[ $sdk != / && -x $sdk/bin/go && $scratch != / && $(stat -c '%u:%a' "$scratch") == "$EUID:700" &&
   $(dirname -- "$(dirname -- "$root")") == "$scratch" && $(stat -c '%u:%a' "$root") == "$EUID:700" &&
   -d $root/runtime && ! -L $root/runtime ]]
for bin in /usr/lib/postgresql/17/bin/{postgres,initdb,pg_ctl,psql,pg_dump,pg_restore} /usr/bin/{gpg,gpg-agent,gpgconf}; do
  [[ -x $root$bin && $(/usr/bin/realpath -e -- "$root$bin") == "$root"/* ]]
done
rodada=$(mktemp -d "$scratch/ciclo-pg17.XXXXXXXX")
printf 'Evidências: %s\n' "$rodada"
printf '%s\n' 'package main' 'import "fmt"' 'func main() { fmt.Println(`{"autoriza_mutacao":true,"modo":"manual"}`) }' > "$rodada/incompativel.go"
rc=0
/usr/bin/setpriv --no-new-privs /usr/bin/bwrap --unshare-all --unshare-user --disable-userns --cap-drop ALL --die-with-parent --new-session --clearenv \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev --tmpfs /tmp \
  --ro-bind "$sdk" /sdk --ro-bind "$modulo" /src --bind "$rodada" /out --chdir /src \
  --setenv PATH /sdk/bin:/usr/bin:/bin --setenv HOME /tmp --setenv GOCACHE /tmp/cache --setenv GOPATH /tmp/gopath \
  --setenv GOTOOLCHAIN local --setenv GOENV off --setenv GOPROXY off --setenv GOSUMDB off --setenv GOWORK off \
  --setenv CGO_ENABLED 0 --setenv GOMAXPROCS 2 /bin/bash -ec '
    for versao in 1 2; do
      go build -ldflags="-buildid=ciclo-$versao" -o "/out/motor-$versao" ./cmd/frequenciapp-manutencao
    done
    go build -o /out/motor-3 /out/incompativel.go
    go test -c -o /out/ciclo.test ./internal/ciclomanutencao
  ' > "$rodada/build.log" 2>&1 || rc=$?
printf '%s\n' "$rc" > "$rodada/build.exit"
if [[ $rc != 0 ]]; then cat "$rodada/build.log"; exit "$rc"; fi
(
  cd "$rodada"
  env -i PATH=/usr/bin:/bin HOME="$rodada" TMPDIR="$rodada" GOMAXPROCS=2 FREQUENCIAPP_CICLO_ROOTFS_QA="$root" \
    /usr/bin/setpriv --no-new-privs /usr/bin/timeout -k 2s 55s ./ciclo.test -test.run '^TestProbadorIrmaoQA$' -test.v -test.timeout=50s
) > "$rodada/ensaio.log" 2>&1 || rc=$?
printf '%s\n' "$rc" > "$rodada/ensaio.exit"
cat "$rodada/ensaio.log"
exit "$rc"
