#!/usr/bin/env bash
# Compila o ensaio hospedado com provedores exclusivos da projeção de teste.
set -euo pipefail
umask 077
[[ $# == 2 && $1 == /* && $2 == /* && -d $2 && ! -L $2 && $(stat -c '%u:%a' -- "$2") == "$EUID:700" ]]
modulo=$1
work=$2
[[ ! -e $work/ensaio && ! -L $work/ensaio ]]
fonte=$(mktemp -d "$work/fonte-ciclo.XXXXXXXX")
trap 'rm -rf -- "$fonte"' EXIT
cp -a -- "$modulo/go.mod" "$modulo/internal" "$fonte/"
# Só no módulo copiado: permite que o teste do runtime use o mesmo dublê TLS.
espelho=$fonte/internal/espelho
mv -- "$espelho/dropbox_tls_linux_test.go" "$espelho/dropbox_tls_fixture_linux.go"
cp -- "$modulo/internal/lancador/testdata/ciclo_engine_qa_linux.go" "$fonte/internal/lancador/"
for pacote in execucao custodiadigital; do
  cp -- "$modulo/internal/$pacote/testdata/terminal_retido_qa_linux.go" "$fonte/internal/$pacote/"
done
# A prova offline é compilada separadamente; o ensaio de Engine não leva esse teste.
if [[ ${FA_QA_COMPILAR_CADEIA_OFFLINE:-} == 1 ]]; then
  cp -- "$modulo/internal/ciclomanutencao/testdata/preparo_composto_linux_test.go" "$espelho/"
  ( cd -- "$fonte" && go test -c -trimpath -buildvcs=false -o "$work/cadeia-offline" ./internal/espelho )
fi
( cd -- "$fonte" && go test -tags fa_qa_ciclo -c -trimpath -buildvcs=false -o "$work/ensaio" ./internal/runtimecompose )
