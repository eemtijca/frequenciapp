#!/bin/sh
# Substitui o domínio no arquivo do blackbox, que não expande variáveis, e inicia a sonda.
set -eu

: "${DOMINIO:?DOMINIO ausente}"

case "$DOMINIO" in
  *[!A-Za-z0-9.-]*)
    echo "DOMINIO contém caracteres inválidos." >&2
    exit 1
    ;;
esac

umask 077
# O Host público é independente do destino da sonda (alias ou IP).
host_http="$DOMINIO"
if [ "${PROXY_MODO:-container}" = sistema ]; then
  porta=${PROXY_HTTPS_PORTA:-443}
  case "$porta" in
    0* | *[!0-9]*) echo "PROXY_HTTPS_PORTA inválida." >&2; exit 1 ;;
  esac
  if [ "${#porta}" -gt 5 ] || [ "$porta" -gt 65535 ]; then
    echo "PROXY_HTTPS_PORTA inválida." >&2
    exit 1
  fi
  [ "$porta" = 443 ] || host_http="$host_http:$porta"
fi
sed -e "s|__DOMINIO__|$DOMINIO|g" -e "s|__HOST_HTTP__|$host_http|g" \
  /etc/blackbox_exporter/config/blackbox.yml >/tmp/blackbox.yml

exec /bin/blackbox_exporter "$@"
