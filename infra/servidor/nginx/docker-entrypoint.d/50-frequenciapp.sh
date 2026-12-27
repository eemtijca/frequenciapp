#!/bin/sh
# Escolhe a configuração do Nginx conforme o certificado do domínio existir.
set -eu

sufixo=""
if [ "${LOGS_API_HABILITADOS:-false}" = "true" ]; then
  sufixo="-logs"
fi

if [ -f /etc/letsencrypt/live/frequenciapp/fullchain.pem ] &&
  [ -f /etc/letsencrypt/live/frequenciapp/privkey.pem ]; then
  cp "/etc/nginx/modelos/https${sufixo}.conf" /etc/nginx/conf.d/default.conf
else
  cp "/etc/nginx/modelos/http${sufixo}.conf" /etc/nginx/conf.d/default.conf
fi
