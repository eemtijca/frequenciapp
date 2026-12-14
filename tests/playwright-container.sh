#!/bin/bash
# Roda o Playwright na imagem oficial da Microsoft com o aplicativo já no ar.

set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
IMAGEM="${PLAYWRIGHT_IMAGE:-mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579}"
REDE="${PLAYWRIGHT_DOCKER_NETWORK:-host}"
USUARIO="${PLAYWRIGHT_DOCKER_USER:-$(id -u):$(id -g)}"
BASE_URL="${TEST_BASE_URL:-http://localhost:3000}"

# Não substitui nem iguala as URLs fornecidas antes da guarda do Playwright.
if [[ ! "${DATABASE_URL:-}" =~ [^[:space:]] || ! "${DIRECT_URL:-}" =~ [^[:space:]] ]]; then
  printf '%s\n' 'Defina DATABASE_URL e DIRECT_URL para o banco sintético da suíte.' >&2
  exit 1
fi
if [[ "$DATABASE_URL" != "$DIRECT_URL" ]]; then
  printf '%s\n' 'DATABASE_URL e DIRECT_URL precisam apontar para o mesmo banco sintético.' >&2
  exit 1
fi

exec docker run --rm --ipc=host --network "$REDE" \
  --user "$USUARIO" \
  -e HOME=/tmp \
  -v "$RAIZ":/work \
  -w /work \
  -e TEST_BASE_URL="$BASE_URL" \
  -e PLAYWRIGHT_SKIP_WEBSERVER=1 \
  -e E2E_BANCO_SINTETICO="${E2E_BANCO_SINTETICO:-}" \
  -e DATABASE_URL="$DATABASE_URL" \
  -e DIRECT_URL="$DIRECT_URL" \
  -e TZ_APP="${TZ_APP:-America/Fortaleza}" \
  -e AUTH_SECRET="${AUTH_SECRET:-segredo-dummy-de-32-bytes-para-testes-00}" \
  -e CAPTURAS="${CAPTURAS:-}" \
  "$IMAGEM" \
  npx playwright test "$@"
