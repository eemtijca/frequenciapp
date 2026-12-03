#!/bin/bash
# Compila e executa somente os atores sintéticos de custódia em namespaces descartáveis.
set -euo pipefail
umask 077
if [[ $# != 2 || $EUID == 0 ]]; then
  printf 'Uso: bash ensaiar.sh DIRETORIO_SDK SCRATCH_PRIVADO (sem root)\n' >&2
  exit 2
fi
sdk=$(/usr/bin/realpath -e -- "$1")
scratch=$(/usr/bin/realpath -e -- "$2")
modulo=$(/usr/bin/realpath -e -- "$(dirname -- "$0")/../..")
[[ $sdk != / && $scratch != / && -x $sdk/bin/go && $(stat -c '%u:%a' "$scratch") == "$EUID:700" ]]
rodada=$(mktemp -d "$scratch/custodia.XXXXXXXX")
printf 'Evidências: %s\n' "$rodada"
registrar() {
  local nome=$1 rc=0
  shift
  "$@" > "$rodada/$nome.log" 2>&1 || rc=$?
  printf '%s\n' "$rc" > "$rodada/$nome.exit"
  cat "$rodada/$nome.log"
  return "$rc"
}
registrar build /usr/bin/setpriv --no-new-privs /usr/bin/bwrap --unshare-all --unshare-user --disable-userns \
  --cap-drop ALL --die-with-parent --new-session --clearenv --ro-bind /usr /usr --symlink usr/bin /bin \
  --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev --tmpfs /tmp --dir /run \
  --ro-bind "$sdk" /sdk --ro-bind "$modulo" /src --bind "$rodada" /out \
  --setenv PATH /sdk/bin:/usr/bin:/bin --setenv HOME /tmp --setenv GOCACHE /tmp/cache --setenv GOPATH /tmp/gopath \
  --setenv GOTOOLCHAIN local --setenv GOENV off --setenv GOPROXY off --setenv GOSUMDB off --setenv GOWORK off \
  --setenv CGO_ENABLED 0 --setenv GOMAXPROCS 2 --chdir /src /bin/bash -ec '
    test ! -e /run/docker.sock && test ! -e /home/ubuntu && test "$(wc -l </proc/net/route)" = 1
    go build -buildvcs=false -o /out/ator ./internal/custodia/testdata/ator
    go build -buildvcs=false -o /out/supervisor ./cmd/frequenciapp-manutencao-supervisor
    ! go tool nm /out/supervisor | grep -Eq "internal/custodia\.\(\*Custodia\)\.(Fixar|ConfirmarTerminal)"
  '
registrar processos env -i /usr/bin/setpriv --no-new-privs /usr/bin/timeout -k 3s 40s \
  /usr/bin/python3 -I "$modulo/internal/custodia/ensaiar.py" "$rodada"
