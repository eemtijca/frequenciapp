#!/usr/bin/env bash
# Expõe consultas Compose no caminho simples e no proxy do sistema.
set -Eeuo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# shellcheck source=comum.sh
. "$DIR/comum.sh"

carregar_ambiente
comando="${1:-}"
if [ "${PROXY_MODO:-container}" = "sistema" ]; then
  # Opções globais não podem trocar os env-files ou camadas já conferidos.
  espera_perfil=false
  for arg in "$@"; do
    if [ "$espera_perfil" = true ]; then
      espera_perfil=false
      continue
    fi
    case "$arg" in
      --profile) espera_perfil=true ;;
      --profile=*) ;;
      -*) erro "No modo sistema, informe as camadas e arquivos de ambiente no ops.env, sem opções globais extras." ;;
      *) comando="$arg"; break ;;
    esac
  done
fi
if [ "${PROXY_MODO:-container}" = sistema ]; then
  case "$comando" in
    config | version) ;;
    *)
      proxy_compose conferir-selecao-docker || exit 1
      export DOCKER_HOST=unix:///var/run/docker.sock DOCKER_CONTEXT=default
      case "$comando" in
        up | create | start | restart | run | scale | watch)
          versao=$(docker info --format '{{.ServerVersion}}') ||
            erro "Não foi possível confirmar a versão do Docker Engine local."
          proxy_compose conferir-versao-engine "$versao" || exit 1
          ;;
      esac
      ;;
  esac
fi
montar_compose
case "$comando" in
  config | ps | images | version | logs) ;;
  *)
    conferir_identidade auto
    travar compose 0
    ;;
esac
exec "${COMPOSE[@]}" "$@"
