#!/usr/bin/env bash
# Compila o teste hospedado com o provedor Dropbox TLS já exercitado em testes.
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
( cd -- "$fonte" && go test -tags fa_qa_ciclo -c -trimpath -buildvcs=false -o "$work/ensaio" ./internal/runtimecompose )
