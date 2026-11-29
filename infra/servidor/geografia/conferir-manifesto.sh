#!/bin/sh
# Aceita somente o índice preparado na geração e com as imagens esperadas.
set -eu
manifesto=$1 marcador=$2 osrm=$3 nominatim=$4
if [ ! -f "$manifesto" ] || [ -L "$manifesto" ] || [ ! -s "$manifesto" ] ||
  [ "$(wc -c < "$manifesto")" -gt 4096 ]; then
  printf '%s\n' 'Falta o manifesto da geração concluída.' >&2
  exit 3
fi
if [ "$(wc -l < "$manifesto")" -ne 8 ] || ! grep -Fxq 'formato=2' "$manifesto" ||
  ! grep -Eq '^geracao=[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' "$manifesto" ||
  ! grep -Eq '^data=[0-9]{4}-[0-9]{2}-[0-9]{2}$' "$manifesto" ||
  ! grep -Eq '^origem=https://[A-Za-z0-9.-]+(/[A-Za-z0-9._/%-]*)?$' "$manifesto" ||
  ! grep -Eq '^sha256=[a-f0-9]{64}$' "$manifesto" || ! grep -Fxq 'perfil=osrm-car-mld' "$manifesto" ||
  [ -z "$osrm" ] || [ -z "$nominatim" ] ||
  ! grep -Fxq "osrm=$osrm" "$manifesto" || ! grep -Fxq "nominatim=$nominatim" "$manifesto"; then
  printf '%s\n' 'Manifesto de geração incompatível.' >&2
  exit 4
fi
if [ ! -f "$marcador" ] || [ -L "$marcador" ] || [ "$(wc -c < "$marcador")" -ne 37 ] ||
  [ "geracao=$(cat -- "$marcador")" != "$(grep '^geracao=' "$manifesto")" ]; then
  printf '%s\n' 'Índice de outra geração ou sem marcador.' >&2
  exit 5
fi
