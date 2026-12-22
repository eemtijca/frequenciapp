#!/usr/bin/env bash
# Funções comuns das rotinas de servidor auto-hospedado.
set -Eeuo pipefail

APP_DIR="${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
SERVIDOR_SCRIPTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export SERVIDOR_SCRIPTS_DIR
APP_ENV_FILE="${APP_ENV_FILE:-/etc/frequenciapp/app.env}"
OPS_ENV_FILE="${OPS_ENV_FILE:-/etc/frequenciapp/ops.env}"
ESTADO_DIR="${ESTADO_DIR:-/var/lib/frequenciapp}"
LOG_DIR="${LOG_DIR:-/var/log/frequenciapp}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/frequenciapp}"
SERVIDOR_CONFIG_DIR="${SERVIDOR_CONFIG_DIR:-/etc/frequenciapp}"
SERVIDOR_LOCK_DIR="${SERVIDOR_LOCK_DIR:-/var/lock/frequenciapp}"

# Nomes dos serviços usados pelas rotinas. Instalações que usam outro nome de
# serviço no Compose podem sobrescrever sem alterar os scripts.
SERVIDOR_SERVICO_APP="${SERVIDOR_SERVICO_APP:-app}"
SERVIDOR_SERVICO_DB="${SERVIDOR_SERVICO_DB:-db}"
SERVIDOR_SERVICO_BACKUP_PLANILHAS="${SERVIDOR_SERVICO_BACKUP_PLANILHAS:-backup-planilhas}"

COMPOSE=()

log() {
  printf '%s [%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${0##*/}" "$*"
}

erro() {
  log "ERRO: $*" >&2
  exit 1
}

mascarar_url() {
  printf '%s' "$1" | sed -E 's#(://[^:]+:)[^@]+@#\1***@#'
}

ler_campo_json() {
  local arquivo="$1"
  local campo="$2"
  [ -f "$arquivo" ] || erro "Estado JSON não encontrado."
  command -v jq >/dev/null || erro "Instale jq para ler o estado operacional."
  jq -er --arg campo "$campo" '
    if type != "object" then error("objeto obrigatório")
    elif has($campo) | not then ""
    elif .[$campo] | type == "string" then .[$campo]
    else error("string obrigatória") end' "$arquivo" || erro "Estado JSON inválido ou campo de tipo incorreto."
}

verificar_permissao_arquivo() {
  local arquivo="$1"
  [ -f "$arquivo" ] || erro "Arquivo não encontrado: $arquivo"
  local modo
  modo=$(stat -c '%a' "$arquivo" 2>/dev/null) ||
    erro "Não foi possível conferir as permissões de $arquivo."
  # Aceita 600, 640, 400 e 440. Recusa escrita de grupo e qualquer acesso
  # de outras contas, porque os arquivos contêm segredos ou credenciais.
  if (( (8#$modo & 8#037) != 0 )); then
    erro "Permissão insegura em $arquivo: use 600 ou 640."
  fi
}

validar_ambiente() {
  local validador="$SERVIDOR_SCRIPTS_DIR/ambiente-seguro.mjs"
  [ -f "$validador" ] || erro "Validador de ambiente não encontrado: $validador"
  command -v node >/dev/null || erro "Instale Node.js para validar os arquivos de ambiente."
  node "$validador" "$APP_ENV_FILE" "$OPS_ENV_FILE" ||
    erro "Arquivo de ambiente recusado; corrija as linhas apontadas."
}

carregar_ambiente() {
  if [ "${SERVIDOR_AMBIENTE_INJETADO:-false}" = "true" ]; then
    log "Ambiente injetado pelo processo."
    return 0
  fi
  local -r docker_local="${INSTALADOR_DOCKER_LOCAL:-false}"
  local -r host_docker="${DOCKER_HOST:-}" contexto_docker="${DOCKER_CONTEXT:-}"
  local -r caminho_docker="${PATH:-}" home_docker="${HOME:-}"
  verificar_permissao_arquivo "$APP_ENV_FILE"
  verificar_permissao_arquivo "$OPS_ENV_FILE"
  validar_ambiente
  set -a
  # shellcheck source=/dev/null
  . "$APP_ENV_FILE"
  # shellcheck source=/dev/null
  . "$OPS_ENV_FILE"
  set +a
  # Apenas o chamador pode habilitar o contrato, inclusive para subprocessos.
  unset INSTALADOR_DOCKER_LOCAL
  if [ "$docker_local" = true ]; then
    [ "${DOCKER_HOST:-}" = "$host_docker" ] && [ "${DOCKER_CONTEXT:-}" = "$contexto_docker" ] &&
      [ -z "${DOCKER_CONFIG:-}" ] && [ "${PATH:-}" = "$caminho_docker" ] &&
      [ "${HOME:-}" = "$home_docker" ] || erro "Os arquivos de ambiente não podem mudar a seleção do Docker local."
    export INSTALADOR_DOCKER_LOCAL=true
  fi
}

# Restauração e backup usam a imagem registrada pelo último update, a menos
# que o processo já tenha uma imagem explícita no ambiente.
carregar_imagens_do_estado() {
  local arquivo="$ESTADO_DIR/estado.json"
  [ -f "$arquivo" ] || return 0
  if [ -z "${APP_IMAGEM:-}" ]; then
    APP_IMAGEM=$(ler_campo_json "$arquivo" "imagem")
    export APP_IMAGEM
  fi
  if [ -z "${APP_IMAGEM_BACKUP:-}" ]; then
    APP_IMAGEM_BACKUP=$(ler_campo_json "$arquivo" "imagemBackup")
    export APP_IMAGEM_BACKUP
  fi
}

proxy_compose() {
  PROXY_TIPO="${PROXY_TIPO:-}" PROXY_MODO="${PROXY_MODO:-}" PROXY_HOST_PORTA="${PROXY_HOST_PORTA:-}" \
    COMPOSE_ARQUIVOS="${COMPOSE_ARQUIVOS:-}" node "$SERVIDOR_SCRIPTS_DIR/proxy-compose.mjs" "$@"
}

# Imprime a lista efetiva de arquivos Compose, um caminho absoluto por linha.
# Uma lista explícita em COMPOSE_ARQUIVOS é autoritativa: os overlays só entram
# se estiverem citados. Sem lista explícita, o resolvedor escolhe a base e os
# overlays entram quando a observabilidade ou a fila estão habilitadas.
# Caminhos são resolvidos por readlink -f para impedir duplicata por relativo,
# absoluto ou link.
listar_compose_em() {
  local raiz="${1:-}"
  [ -n "$raiz" ] || erro "Raiz Compose obrigatória."
  raiz=$(cd "$raiz" && pwd -P) || erro "Diretório do projeto Compose inválido: $1"
  local overlay="$raiz/compose.observabilidade.yml"
  local overlay_fila="$raiz/compose.fila.yml"
  local overlay_resolvido
  local overlay_fila_resolvido
  local explicita=false
  local tem_overlay=false
  local tem_overlay_fila=false
  local item
  local resolvido
  local camadas
  local -a lista=()
  local -a itens=()
  local -a unicos=()
  local -A vistos=()

  if command -v readlink >/dev/null; then
    overlay_resolvido=$(readlink -f -- "$overlay" 2>/dev/null || true)
    overlay_fila_resolvido=$(readlink -f -- "$overlay_fila" 2>/dev/null || true)
  fi
  [ -n "${overlay_resolvido:-}" ] || overlay_resolvido="$overlay"
  [ -n "${overlay_fila_resolvido:-}" ] || overlay_fila_resolvido="$overlay_fila"

  if [ -n "${COMPOSE_ARQUIVOS:-}" ]; then
    explicita=true
    IFS=':' read -r -a itens <<<"$COMPOSE_ARQUIVOS"
    for item in "${itens[@]}"; do
      [ -n "$item" ] || erro "COMPOSE_ARQUIVOS contém item vazio."
      case "$item" in
        /*) lista+=("$item") ;;
        *) lista+=("$raiz/$item") ;;
      esac
    done
  else
    camadas=$(proxy_compose camadas) || erro "Seleção de proxy inválida."
    while IFS= read -r item; do lista+=("$raiz/$item"); done <<<"$camadas"
    if [ "${OBSERVABILIDADE_HABILITADA:-false}" = "true" ]; then
      lista+=("$overlay")
    fi
    if [ "${FILA_HABILITADA:-false}" = "true" ]; then
      lista+=("$overlay_fila")
    fi
  fi

  for item in "${lista[@]}"; do
    if command -v readlink >/dev/null; then
      resolvido=$(readlink -f -- "$item" 2>/dev/null || true)
    fi
    [ -n "${resolvido:-}" ] || resolvido="$item"
    if [ -n "${vistos[$resolvido]:-}" ]; then
      continue
    fi
    vistos[$resolvido]=1
    if [ "$resolvido" = "$overlay_resolvido" ]; then
      tem_overlay=true
    elif [ -f "$resolvido" ] && [ -f "$overlay" ] && cmp -s -- "$resolvido" "$overlay"; then
      # O snapshot guarda o overlay como compose/<i>.yml; o conteúdo identifica
      # a mesma sobreposição sem reintroduzir o caminho do checkout mutável.
      tem_overlay=true
    fi
    if [ "$resolvido" = "$overlay_fila_resolvido" ]; then
      tem_overlay_fila=true
    elif [ -f "$resolvido" ] && [ -f "$overlay_fila" ] && cmp -s -- "$resolvido" "$overlay_fila"; then
      tem_overlay_fila=true
    fi
    unicos+=("$resolvido")
    resolvido=""
  done

  if [ "$explicita" = true ] &&
    [ "${OBSERVABILIDADE_HABILITADA:-false}" = "true" ] &&
    [ "$tem_overlay" = false ]; then
    erro "OBSERVABILIDADE_HABILITADA=true exige compose.observabilidade.yml em COMPOSE_ARQUIVOS."
  fi
  if [ "$explicita" = true ] &&
    [ "${FILA_HABILITADA:-false}" = "true" ] &&
    [ "$tem_overlay_fila" = false ]; then
    erro "FILA_HABILITADA=true exige compose.fila.yml em COMPOSE_ARQUIVOS."
  fi
  if [ "$explicita" = true ]; then
    proxy_compose conferir-lista "$raiz" "${unicos[@]}" || erro "Seleção de proxy inválida."
  fi
  printf '%s\n' "${unicos[@]}"
}

montar_compose_em() {
  local raiz="${1:-}"
  [ -n "$raiz" ] || erro "Diretório do projeto Compose obrigatório."
  raiz=$(cd "$raiz" && pwd -P) || erro "Diretório do projeto Compose inválido: $1"
  [[ "${COMPOSE_PROJECT_NAME:-}" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || erro "Defina COMPOSE_PROJECT_NAME explicitamente."
  local lista_texto
  local arquivo
  local arquivos=()
  local -a lista=()

  lista_texto=$(listar_compose_em "$raiz") || erro "Lista Compose efetiva inválida."
  mapfile -t lista <<<"$lista_texto"
  for arquivo in "${lista[@]}"; do
    [ -n "$arquivo" ] || continue
    [ -f "$arquivo" ] || erro "Arquivo Compose não encontrado: $arquivo"
    arquivos+=(-f "$arquivo")
  done
  [ "${#arquivos[@]}" -gt 0 ] || erro "Nenhum arquivo Compose foi resolvido."

  COMPOSE=(docker compose --project-name "$COMPOSE_PROJECT_NAME" --project-directory "$raiz" \
    --env-file "$APP_ENV_FILE" --env-file "$OPS_ENV_FILE" "${arquivos[@]}")
  if [ "${PROXY_MODO:-container}" = "sistema" ]; then
    compose --profile '*' config --format json |
      proxy_compose conferir-modelo "$SERVIDOR_SERVICO_APP" "$SERVIDOR_SERVICO_DB" ||
      erro "A topologia Compose não é válida para o proxy do host."
  fi
}

montar_compose() {
  montar_compose_em "${COMPOSE_DIR:-$APP_DIR}"
}

compose() {
  [ "${#COMPOSE[@]}" -gt 0 ] || erro "Compose não foi montado."
  "${COMPOSE[@]}" "$@"
}

verificar_instalacao() {
  montar_compose
  compose config --quiet || erro "A configuração do Compose não é válida."

  local servicos
  servicos=$(compose --profile backup config --services)
  for servico in "$SERVIDOR_SERVICO_APP" "$SERVIDOR_SERVICO_DB"; do
    printf '%s\n' "$servicos" | grep -qxF "$servico" ||
      erro "O serviço $servico não existe na instalação Compose."
  done

  if [ "${PROXY_MODO:-container}" = "container" ]; then
    local tipo="${PROXY_TIPO:-caddy}"
    local servico_proxy="${SERVIDOR_SERVICO_PROXY:-$tipo}"
    printf '%s\n' "$servicos" | grep -qxF "$servico_proxy" ||
      erro "O serviço de proxy $servico_proxy não existe na instalação Compose."
  fi

  if [ "${BACKUP_PLANILHAS_HABILITADO:-true}" = "true" ]; then
    printf '%s\n' "$servicos" | grep -qxF "$SERVIDOR_SERVICO_BACKUP_PLANILHAS" ||
      erro "O serviço $SERVIDOR_SERVICO_BACKUP_PLANILHAS não existe na instalação Compose."
  fi

  if [ "${SERVIDOR_IDENTIDADE_SEM_ARQUIVOS:-false}" = true ]; then
    conferir_identidade_sem_arquivos auto
  else
    conferir_identidade auto
  fi
  log "Instalação Compose conferida: projeto $COMPOSE_PROJECT_NAME, app $SERVIDOR_SERVICO_APP, banco $SERVIDOR_SERVICO_DB."
}

conferir_identidade_sem_arquivos() {
  local acao="${1:-auto}"
  local registro="${SERVIDOR_IDENTIDADE_ARQUIVO:-$SERVIDOR_CONFIG_DIR/identidade.json}"
  local config daemon containers ids_texto captura
  local -a ids
  command -v node >/dev/null || erro "Instale Node.js para conferir a identidade operacional."
  # A captura usa memória e pipes, sem arquivos temporários na instalação.
  config=$(compose config --format json) || erro "Não foi possível ler a configuração Compose."
  daemon=$(docker info --format '{{json .}}') || erro "Não foi possível ler a identidade do daemon."
  ids_texto=$(compose ps -aq) || erro "Não foi possível listar os containers do projeto."
  if [ -n "$ids_texto" ]; then
    mapfile -t ids <<<"$ids_texto"
    containers=$(docker inspect "${ids[@]}") || erro "Não foi possível inspecionar os containers."
  else
    containers='[]'
  fi
  captura=$(printf '%s\0%s\0%s' "$config" "$daemon" "$containers" |
    node --input-type=module -e '
      import fs from "node:fs";
      const [projeto, app, db] = process.argv.slice(1);
      const [config, daemon, containers] = fs.readFileSync(0, "utf8").split("\0").map(JSON.parse);
      process.stdout.write(JSON.stringify({config,daemon,containers,parametros:{projeto,app,db}}));
    ' "$COMPOSE_PROJECT_NAME" "$SERVIDOR_SERVICO_APP" "$SERVIDOR_SERVICO_DB") ||
    erro "Não foi possível montar a identidade a partir da configuração."
  SERVIDOR_ALVO_CHAVE=$(printf '%s' "$captura" |
    node "$SERVIDOR_SCRIPTS_DIR/identidade.mjs" "$acao" "$registro" "$ESTADO_DIR") ||
    erro "Identidade não conferida; use a adoção explícita após revisar os recursos."
  export SERVIDOR_ALVO_CHAVE
}

conferir_identidade() {
  local acao="${1:-auto}"
  local registro="${SERVIDOR_IDENTIDADE_ARQUIVO:-$SERVIDOR_CONFIG_DIR/identidade.json}"
  local captura
  command -v node >/dev/null || erro "Instale Node.js para conferir a identidade operacional."
  captura=$(mktemp -d "${TMPDIR:-/tmp}/frequenciapp-identidade.XXXXXX") ||
    erro "Não foi possível criar o diretório privado da conferência."
  if ! chmod 700 "$captura"; then
    rmdir -- "$captura" || true
    erro "Não foi possível proteger o diretório da conferência."
  fi
  # A captura privada não deve aparecer em logs: config contém ambiente resolvido.
  if ! (
    set -Eeuo pipefail
    trap 'rm -rf "$captura"' EXIT
    umask 077
    compose config --format json >"$captura/config.json" || exit 1
    docker info --format '{{json .}}' >"$captura/daemon.json" || exit 1
    compose ps -aq >"$captura/ids" || exit 1
    mapfile -t ids <"$captura/ids"
    if [ "${#ids[@]}" -gt 0 ]; then
      docker inspect "${ids[@]}" >"$captura/containers.json" || exit 1
    else
      printf '[]\n' >"$captura/containers.json"
    fi
    node --input-type=module -e '
      import fs from "node:fs";
      const [p, projeto, app, db] = process.argv.slice(1);
      const ler = nome => JSON.parse(fs.readFileSync(p+"/"+nome+".json", "utf8"));
      process.stdout.write(JSON.stringify({config:ler("config"),daemon:ler("daemon"),containers:ler("containers"),parametros:{projeto,app,db}}));
    ' "$captura" "$COMPOSE_PROJECT_NAME" "$SERVIDOR_SERVICO_APP" "$SERVIDOR_SERVICO_DB" |
      node "$SERVIDOR_SCRIPTS_DIR/identidade.mjs" "$acao" "$registro" "$ESTADO_DIR" >"$captura/chave" || exit 1
    cat "$captura/chave"
  ) >"$captura.chave"; then
    rm -rf "$captura" "$captura.chave"
    erro "Identidade não conferida; use a adoção explícita após revisar os recursos."
  fi
  SERVIDOR_ALVO_CHAVE=$(cat "$captura.chave")
  rm -rf "$captura" "$captura.chave"
  export SERVIDOR_ALVO_CHAVE
}

descritor_trava_confere() {
  local arquivo="$1"
  [ "${SERVIDOR_LOCK_HERDADO:-}" = "$arquivo" ] && [ -f "$arquivo" ] && [ ! -L "$arquivo" ] &&
    [ "$(stat -Lc '%d:%i' /proc/self/fd/9 2>/dev/null)" = "$(stat -c '%d:%i' "$arquivo")" ]
}

travar() {
  local nome="$1"
  local espera="${2:-0}"
  local base="$SERVIDOR_LOCK_DIR"
  local chave="${SERVIDOR_ALVO_CHAVE:-}"
  [[ "$chave" =~ ^[a-zA-Z0-9_-]+$ ]] || erro "A identidade do alvo precisa ser validada antes da trava."
  local uid_operador uid_atual
  uid_atual=$(id -u)
  uid_operador="$uid_atual"
  if [ -n "${SERVIDOR_USUARIO:-}" ]; then
    uid_operador=$(id -u "$SERVIDOR_USUARIO") || erro "Operador das rotinas não existe."
    [ "$uid_atual" = 0 ] || [ "$uid_atual" = "$uid_operador" ] || erro "Execute como o operador configurado."
  fi
  umask 077
  if [ "$uid_atual" = 0 ] && [ "$uid_operador" != 0 ]; then
    if [ ! -e "$base" ] && [ ! -L "$base" ]; then
      install -d -m 700 -o "$SERVIDOR_USUARIO" -g "$(id -gn "$SERVIDOR_USUARIO")" "$base"
    fi
  else
    mkdir -p "$base"
  fi
  [ ! -L "$base" ] && [ "$(stat -c %u "$base")" = "$uid_operador" ] &&
    [ "$(stat -c %a "$base")" = 700 ] || erro "Diretório de locks deve pertencer ao operador e ter modo 700."
  # O nome do lock deriva da identidade do projeto, não do tipo de operação.
  local arquivo="$base/operacoes-$chave.lock"
  [ ! -L "$arquivo" ] || erro "Lock não pode ser um link."
  if [ "$uid_atual" = 0 ] && [ "$uid_operador" != 0 ] && [ ! -e "$arquivo" ]; then
    # Somente root reduz a identidade para criar; o cron não recebe privilégios.
    local comando
    printf -v comando 'umask 077; set -o noclobber; : >%q' "$arquivo"
    runuser -u "$SERVIDOR_USUARIO" -- bash -c "$comando" ||
      [ -f "$arquivo" ] || erro "Não foi possível provisionar a trava do operador."
  fi
  if [ -n "${SERVIDOR_LOCK_HERDADO:-}" ]; then
    descritor_trava_confere "$arquivo" ||
      erro "Descritor herdado não corresponde à trava do alvo."
  else
    exec 9>>"$arquivo"
  fi
  [ -f "$arquivo" ] && [ ! -L "$arquivo" ] &&
    [ "$(stat -c %u "$arquivo")" = "$uid_operador" ] &&
    [ "$(stat -c %a "$arquivo")" = 600 ] || erro "Arquivo de lock deve pertencer ao operador e ter modo 600."
  if [ "$espera" -gt 0 ]; then
    flock -w "$espera" 9 || erro "Outra operação incompatível com $nome está em andamento."
  else
    flock -n 9 || erro "Outra operação incompatível com $nome está em andamento."
  fi
  export SERVIDOR_LOCK_HERDADO="$arquivo"
  # A espera pode atravessar uma alteração externa de recursos ou configuração.
  if [ "${#COMPOSE[@]}" -gt 0 ]; then
    conferir_identidade auto
    [ "$SERVIDOR_ALVO_CHAVE" = "$chave" ] || erro "A identidade mudou enquanto a trava era adquirida."
  fi
}
