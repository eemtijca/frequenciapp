#!/usr/bin/env bash
# Expõe consultas Compose no perfil adotado e mantém o caminho simples genérico.
set -Eeuo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
perfil="${SERVIDOR_CONTROLADOR_PERFIL:-/opt/frequenciapp-controlador/perfil.json}"
controlador_ativo=false

exigir_consulta() {
  case "${1:-}" in
    config | ps | images | version | logs) ;;
    *)
      printf 'ERRO: mutação Compose arbitrária não é entrada do operador; usar a entrada estável do controlador.\n' >&2
      exit 78
      ;;
  esac
}

delegar_consulta() {
  exigir_consulta "${1:-}"
  if [ -n "${SERVIDOR_CONTROLADOR_OPERACAO:-}${SERVIDOR_CONTROLADOR_PREPARACAO:-}${SERVIDOR_CONTROLADOR_LEITURA:-}" ]; then
    return 0
  fi
  exec node "$DIR/controlador/cli.mjs" consultar-compose "$perfil" "$@"
}

if [ -e "$perfil" ] || [ -L "$perfil" ] ||
  [ -n "${SERVIDOR_CONTROLADOR_PERFIL:-}${SERVIDOR_CONTROLADOR_OPERACAO:-}${SERVIDOR_CONTROLADOR_PREPARACAO:-}${SERVIDOR_CONTROLADOR_LEITURA:-}" ]; then
  controlador_ativo=true
  delegar_consulta "$@"
fi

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
if [ "$controlador_ativo" = false ]; then
  perfil="${SERVIDOR_CONTROLADOR_PERFIL:-$perfil}"
  if [ -e "$perfil" ] || [ -L "$perfil" ] || [ -n "${SERVIDOR_CONTROLADOR_PERFIL:-}" ]; then
    controlador_ativo=true
    delegar_consulta "$@"
  fi
fi
if [ "$controlador_ativo" = false ] && [ "${PROXY_MODO:-container}" = sistema ]; then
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
if [ "$controlador_ativo" = true ]; then
  conferir_identidade conferir
  travar compose 0
else
  case "$comando" in
    config | ps | images | version | logs) ;;
    *)
      conferir_identidade auto
      travar compose 0
      ;;
  esac
fi
exec "${COMPOSE[@]}" "$@"
