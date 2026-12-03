#!/bin/bash
# Projeta a fixture do ciclo junto ao transporte Dropbox TLS de teste.
set -euo pipefail
umask 077
if [[ $# != 3 || $EUID == 0 || $EUID != "$UID" ]]; then
  printf 'Uso: bash ensaiar-elegivel.sh DIRETORIO_SDK ROOTFS_QA SCRATCH_PRIVADO (sem root)\n' >&2
  exit 2
fi
scratch=$(/usr/bin/realpath -e -- "$3")
if [[ $scratch == / || $(stat -c '%u:%a' "$scratch") != "$EUID:700" ]]; then
  printf 'Use um scratch privado.\n' >&2
  exit 2
fi
modulo=$(/usr/bin/realpath -e -- "$(dirname -- "$0")/../..")
projecao=$(mktemp -d "$scratch/ciclo-elegivel-fonte.XXXXXXXX")
# O runner delegado guarda os recibos em outra pasta. Só a projeção é temporária.
trap '/usr/bin/rm -rf -- "$projecao"' EXIT
cp -a -- "$modulo/go.mod" "$modulo/internal" "$projecao/"
ciclo=$projecao/internal/ciclomanutencao
espelho=$projecao/internal/espelho
# Reutiliza o PostgreSQL/GPG de teste e o transporte sintético, sem expô-los no binário.
for fonte in ensaio_linux_test.go ciclo_linux_test.go; do
  /usr/bin/sed 's/^package ciclomanutencao_test$/package espelho_test/' "$ciclo/$fonte" > "$espelho/ciclo_$fonte"
done
cp -- "$ciclo/testdata/ciclo_dropbox_linux_test.go" "$espelho/"
/bin/bash "$espelho/ensaiar-dropbox.sh" "$1" "$2" "$scratch"
