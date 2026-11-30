#!/bin/bash
# Compila os atores offline e verifica o corte sem instalar um escritor.
set -euo pipefail
umask 077
if [[ ( $# != 2 && $# != 3 ) || $EUID == 0 ]]; then
  printf 'Uso: bash ensaiar.sh DIRETORIO_SDK SCRATCH_PRIVADO [ROOTFS_QA | --expurgo] (sem root)\n' >&2
  exit 2
fi
sdk=$(/usr/bin/realpath -e -- "$1")
scratch=$(/usr/bin/realpath -e -- "$2")
modulo=$(/usr/bin/realpath -e -- "$(dirname -- "$0")/../..")
[[ $sdk != / && $scratch != / && -x $sdk/bin/go && $(stat -c '%u:%a' "$scratch") == "$EUID:700" ]]
runtime=()
simulacao=ensaiar.py
if [[ ${3:-} == --expurgo ]]; then
  simulacao=ensaiar-expurgo.py
elif (($# == 3)); then
  root=$(/usr/bin/realpath -e -- "$3")
  [[ $root == "$scratch"/* && $(stat -c '%u' "$root") == "$EUID" ]]
  for bin in /usr/lib/postgresql/17/bin/{postgres,initdb,pg_ctl,psql,pg_dump,pg_restore} /usr/bin/{gpg,gpg-agent}; do
    [[ -x $root$bin && $(/usr/bin/realpath -e -- "$root$bin") == "$root"/* ]]
  done
  if [[ -e $root/gpg-projetado ]]; then
    [[ -d $root/gpg-projetado && ! -L $root/gpg-projetado ]]
  fi
  runtime=("$root")
fi
rodada=$(mktemp -d "$scratch/corte-escritor.XXXXXXXX")
printf 'Evidências: %s\n' "$rodada"
base=(/usr/bin/setpriv --no-new-privs /usr/bin/bwrap --unshare-all --unshare-user --disable-userns --cap-drop ALL --die-with-parent --new-session --clearenv)
registrar() {
  local nome=$1 rc=0
  shift
  "$@" > "$rodada/$nome.log" 2>&1 || rc=$?
  printf '%s\n' "$rc" > "$rodada/$nome.exit"
  cat "$rodada/$nome.log"
  return "$rc"
}
registrar build "${base[@]}" --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --proc /proc --dev /dev --tmpfs /tmp --dir /run --ro-bind "$sdk" /sdk --ro-bind "$modulo" /src --bind "$rodada" /out \
  --setenv PATH /sdk/bin:/usr/bin:/bin --setenv HOME /tmp --setenv GOCACHE /tmp/cache --setenv GOPATH /tmp/gopath \
  --setenv GOTOOLCHAIN local --setenv GOENV off --setenv GOPROXY off --setenv GOSUMDB off --setenv GOWORK off \
  --setenv CGO_ENABLED 0 --setenv GOMAXPROCS 2 --chdir /src /bin/bash -ec '
    test ! -e /run/docker.sock && test ! -e /home/ubuntu && test "$(wc -l </proc/net/route)" = 1
    go test -buildvcs=false -count=1 -v ./internal/adocao/testdata/ator
    go build -buildvcs=false -o /out/ator ./internal/adocao/testdata/ator
    go test -buildvcs=false -c -o /out/lancador.test ./internal/lancador
    go build -buildvcs=false -o /out/frequenciapp-manutencao-supervisor ./cmd/frequenciapp-manutencao-supervisor
  '
rc=0
registrar corte env -i /usr/bin/setpriv --no-new-privs /usr/bin/timeout -k 5s 65s \
  /usr/bin/python3 -I "$modulo/internal/adocao/$simulacao" "$rodada" "${runtime[@]}" || rc=$?
# O binário estável é o da compilação normal; o perfil só existe no tmpfs.
registrar estavel /usr/bin/timeout -k 2s 20s "${base[@]}" --uid 0 --gid 0 \
  --ro-bind "$rodada/lancador.test" /runtime/lancador.test \
  --ro-bind "$rodada/frequenciapp-manutencao-supervisor" /runtime/frequenciapp-manutencao-supervisor \
  --proc /proc --dev /dev --tmpfs /etc --tmpfs /tmp \
  --setenv HOME /tmp --setenv TMPDIR /tmp --setenv LC_ALL C --setenv TZ UTC --setenv FREQUENCIAPP_SUPERVISOR_ESTATICO_QA 1 \
  /runtime/lancador.test -test.v -test.run '^TestBinarioEstavelSemAutoridadeQA$' -test.timeout=15s || { erro=$?; ((rc != 0)) || rc=$erro; }
exit "$rc"
