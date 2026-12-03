#!/bin/bash
# Ensaios opt-in do supervisor compilado sem montar dados ou serviços do host.
set -euo pipefail
umask 077
if [[ $# != 3 || $EUID == 0 ]]; then
  printf 'Uso: bash ensaiar.sh DIRETORIO_SDK ROOTFS_QA SCRATCH_PRIVADO (sem root)\n' >&2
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
for bin in /usr/lib/postgresql/17/bin/{postgres,initdb,pg_ctl,psql,pg_dump,pg_restore} /usr/bin/{gpg,gpg-agent,gpgconf}; do
  [[ -x $root$bin && $(/usr/bin/realpath -e -- "$root$bin") == "$root"/* ]]
done
[[ -d $root/runtime && ! -L $root/runtime ]]
rodada=$(mktemp -d "$scratch/supervisor-go.XXXXXXXX")
printf 'Evidências: %s\n' "$rodada"
base=(/usr/bin/setpriv --no-new-privs /usr/bin/bwrap --unshare-all --unshare-user --disable-userns --cap-drop ALL --die-with-parent --new-session --clearenv)
compilar=("${base[@]}" --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64
  --proc /proc --dev /dev --tmpfs /tmp --dir /run --ro-bind "$sdk" /sdk --ro-bind "$modulo" /src --bind "$rodada" /out
  --setenv PATH /sdk/bin:/usr/bin:/bin --setenv HOME /tmp --setenv GOCACHE /tmp/cache --setenv GOPATH /tmp/gopath
  --setenv GOTOOLCHAIN local --setenv GOENV off --setenv GOPROXY off --setenv GOSUMDB off --setenv GOWORK off
  --setenv CGO_ENABLED 0 --setenv GOMAXPROCS 2)
registrar() {
  local nome=$1 rc=0
  shift
  "$@" > "$rodada/$nome.log" 2>&1 || rc=$?
  printf '%s\n' "$rc" > "$rodada/$nome.exit"
  cat "$rodada/$nome.log"
  return "$rc"
}
registrar build-estavel "${compilar[@]}" --chdir /src /sdk/bin/go build -o /out/frequenciapp-manutencao-supervisor ./cmd/frequenciapp-manutencao-supervisor
projecao=$(mktemp -d "$scratch/supervisor-fonte.XXXXXXXX")
trap '/usr/bin/rm -rf -- "$projecao"' EXIT
# Só o binário de teste recebe o transporte TLS sintético de outro pacote.
cp -a -- "$modulo/go.mod" "$modulo/internal" "$projecao/"
espelho=$projecao/internal/espelho
mv -- "$espelho/dropbox_tls_linux_test.go" "$espelho/dropbox_tls_fixture_linux.go"
cp -- "$modulo/internal/lancador/testdata/ciclo_despacho_linux_test.go" "$projecao/internal/lancador/"
registrar build-qa "${compilar[@]}" --ro-bind "$projecao" /projecao --chdir /projecao \
  /sdk/bin/go test -c -o /out/lancador.test ./internal/lancador
execucao=(--ro-bind "$root" / --ro-bind "$rodada" /runtime --proc /proc --dev /dev
  --size 67108864 --tmpfs /dev/shm --size 268435456 --tmpfs /tmp --size 1048576 --tmpfs /run
  --setenv HOME /tmp --setenv TMPDIR /tmp --setenv LC_ALL C --setenv TZ UTC --setenv PATH /usr/bin:/bin --chdir /)
registrar ensaio-qa /usr/bin/timeout -k 5s 85s "${base[@]}" "${execucao[@]}" --setenv FREQUENCIAPP_SUPERVISOR_QA 1 \
  /runtime/lancador.test -test.v -test.run '^Test(ProcessoSupervisor|DespachoProtegido|DespachoCiclo)QA$' -test.timeout=75s
# UID zero apenas no namespace descartável, sem capacidades. Tanto /etc
# como /tmp são tmpfs, nunca bind de configuração ou journal do host.
registrar ensaio-estavel /usr/bin/timeout -k 5s 20s "${base[@]}" --uid 0 --gid 0 "${execucao[@]}" --tmpfs /etc \
  --setenv FREQUENCIAPP_SUPERVISOR_ESTATICO_QA 1 /runtime/lancador.test -test.v -test.run '^TestBinarioEstavelSemAutoridadeQA$' -test.timeout=15s
