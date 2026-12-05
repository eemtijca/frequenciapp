#!/bin/bash
# Compila releases sintéticas sem rede e ensaia seleção e retomada em namespaces.
set -euo pipefail
umask 077
if [[ $# != 2 || $EUID == 0 ]]; then
  printf 'Uso: ensaiar.sh DIRETORIO_SDK SCRATCH_PRIVADO (sem root)\n' >&2
  exit 2
fi
sdk=$(/usr/bin/realpath -e -- "$1")
scratch=$(/usr/bin/realpath -e -- "$2")
modulo=$(/usr/bin/realpath -e -- "$(dirname -- "$0")/../..")
[[ $sdk != / && $scratch != / && -x $sdk/bin/go && $(stat -c '%u:%a' "$scratch") == "$EUID:700" ]]
rodada=$(mktemp -d "$scratch/autoprova.XXXXXXXX")
printf 'Recibos: %s\n' "$rodada"
printf 'package main\nfunc main() {}\n' > "$rodada/defeito.go"
base=(/usr/bin/setpriv --no-new-privs /usr/bin/bwrap --unshare-all --unshare-user --disable-userns --cap-drop ALL --die-with-parent --new-session --clearenv)
rc=0
"${base[@]}" --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --proc /proc --dev /dev --tmpfs /tmp --dir /run --ro-bind "$sdk" /sdk --ro-bind "$modulo" /src --bind "$rodada" /out \
  --setenv PATH /sdk/bin:/usr/bin:/bin --setenv HOME /tmp --setenv GOCACHE /tmp/cache --setenv GOPATH /tmp/gopath \
  --setenv GOTOOLCHAIN local --setenv GOENV off --setenv GOPROXY off --setenv GOSUMDB off --setenv GOWORK off \
  --setenv CGO_ENABLED 0 --setenv GOMAXPROCS 2 --chdir /src /bin/bash -ec '
    test ! -S /run/docker.sock && test ! -e /home/ubuntu && test "$(wc -l </proc/net/route)" = 1
    go build -ldflags=-buildid=prova-1 -o /out/motor-v1 ./cmd/frequenciapp-manutencao
    go build -ldflags=-buildid=prova-2 -o /out/motor-v2 ./cmd/frequenciapp-manutencao
    go build -o /out/motor-defeituoso /out/defeito.go
    printf "%s\n" "{\"Replace\":{\"/src/cmd/frequenciapp-manutencao/operacao_qa.go\":\"/src/internal/geracoes/testdata/operacao_qa.go\"}}" > /out/overlay.json
    for versao in 1 2; do
      go build -overlay=/out/overlay.json -ldflags="-X main.geracaoQA=$versao" -o "/out/retomada-v$versao" ./cmd/frequenciapp-manutencao
    done
    go test -c -o /out/prova.test ./internal/geracoes
  ' > "$rodada/build.log" 2>&1 || rc=$?
printf '%s\n' "$rc" > "$rodada/build.exit"
if [[ $rc != 0 ]]; then cat "$rodada/build.log"; exit "$rc"; fi
mkdir -m700 "$rodada/tmp"
# O supervisor de ensaio precisa criar os namespaces dos candidatos. Roda sem
# privilégios, com ambiente vazio e uma raiz sintética. As releases não rodam fora do bwrap.
env -i PATH=/usr/bin:/bin HOME="$rodada" TMPDIR="$rodada/tmp" GOMAXPROCS=2 FREQUENCIAPP_PROVA_GERACOES_QA="$rodada" \
  /usr/bin/setpriv --no-new-privs /usr/bin/timeout -k 2s 35s "$rodada/prova.test" -test.run '^(TestSelecaoComMotorRealEmSandbox|TestRetomadaEntreGeracoesAssinadasQA|TestDoisDisparosComSelecaoIndependenteQA)$' -test.v \
  > "$rodada/ensaio.log" 2>&1 || rc=$?
printf '%s\n' "$rc" > "$rodada/ensaio.exit"
cat "$rodada/ensaio.log"
exit "$rc"
