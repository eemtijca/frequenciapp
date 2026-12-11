#!/usr/bin/env bash
# Ponte temporária para o entrypoint antigo: delega ao módulo próprio em backup-planilhas/.
# Mantida para imagens e agendamentos já publicados continuarem válidos durante a transição;
# a remoção dela e dos demais caminhos antigos está na limpeza final do legado.
set -Eeuo pipefail

raiz="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$raiz"
exec bash backup-planilhas/interno.sh "$@"
