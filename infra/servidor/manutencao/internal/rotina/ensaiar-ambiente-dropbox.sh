#!/bin/bash
# Projeta o teste da rotina junto à fixture TLS, sem alterar o pacote espelho.
set -euo pipefail
umask 077
if [[ $# != 3 || $EUID == 0 ]]; then
  printf 'Uso: bash ensaiar-ambiente-dropbox.sh DIRETORIO_SDK ROOTFS_QA SCRATCH_PRIVADO (sem root)\n' >&2
  exit 2
fi
scratch=$(/usr/bin/realpath -e -- "$3")
if [[ $scratch == / || $(stat -c '%u:%a' "$scratch") != "$EUID:700" ]]; then
  printf 'Use um scratch privado.\n' >&2
  exit 2
fi
modulo=$(/usr/bin/realpath -e -- "$(dirname -- "$0")/../..")
projecao=$(mktemp -d "$scratch/rotina-dropbox-fonte.XXXXXXXX")
cp -a -- "$modulo/go.mod" "$modulo/internal" "$projecao/"
cp -- "$projecao/internal/rotina/testdata/dropbox_ambiente_linux_test.go" "$projecao/internal/espelho/"
/bin/bash "$projecao/internal/espelho/ensaiar-dropbox.sh" "$1" "$2" "$scratch"
