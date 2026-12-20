#!/bin/sh
# Prepara o token de coleta fora da configuração e inicia o Prometheus.
set -eu

umask 077

: "${METRICAS_TOKEN:?METRICAS_TOKEN ausente}"

case "$METRICAS_TOKEN" in
  *[!A-Za-z0-9_-]*)
    echo "METRICAS_TOKEN contém caracteres inválidos." >&2
    exit 1
    ;;
esac

if [ "${#METRICAS_TOKEN}" -lt 32 ]; then
  echo "METRICAS_TOKEN precisa ter pelo menos 32 caracteres." >&2
  exit 1
fi

printf '%s' "$METRICAS_TOKEN" >/tmp/metricas-token

config=/etc/prometheus/prometheus.yml
if [ "${PROXY_MODO:-container}" = "sistema" ]; then
  : "${DOMINIO:?DOMINIO ausente}"
  porta=${PROXY_HTTPS_PORTA:-443}
  case "$DOMINIO" in
    *[!A-Za-z0-9.-]*) echo "DOMINIO contém caracteres inválidos." >&2; exit 1 ;;
  esac
  case "$porta" in
    0*|*[!0-9]*) echo "PROXY_HTTPS_PORTA inválida." >&2; exit 1 ;;
  esac
  if [ "${#porta}" -gt 5 ] || [ "$porta" -gt 65535 ]; then
    echo "PROXY_HTTPS_PORTA inválida." >&2
    exit 1
  fi
  destino="$DOMINIO"
  [ "$porta" = 443 ] || destino="$destino:$porta"
  # Substitui apenas o alvo padrão. Um arquivo com alvo próprio é preservado.
  sed "s|https://proxy:443/api/saude|https://$destino/api/saude|g" "$config" >/tmp/prometheus.yml
  config=/tmp/prometheus.yml
fi

exec /bin/prometheus \
  --config.file="$config" \
  --storage.tsdb.path=/prometheus \
  --web.listen-address=0.0.0.0:9090
