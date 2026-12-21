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

backup_remoto_confirmado() {
  local arquivo="$1"
  [ -f "$arquivo" ] || return 1
  command -v jq >/dev/null || erro "Instale jq para verificar a confirmação remota."
  jq -e 'type == "object" and (.verificadoRemoto | type == "boolean") and .verificadoRemoto == true' \
    "$arquivo" >/dev/null 2>&1
}

sincronizar_caminho() {
  local caminho="$1"
  if ! node --input-type=module - "$caminho" <<'NODE'
import fs from "node:fs";
const fd = fs.openSync(process.argv[2], fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
try {
  fs.fsyncSync(fd);
} finally {
  fs.closeSync(fd);
}
NODE
  then
    erro "Não foi possível persistir $caminho antes de prosseguir."
  fi
}

# O formato é inicializado apenas quando o arquivo não existe. Um marcador
# inválido é erro, nunca ausência silenciosa. Bytes, posse e entrada do
# diretório são persistidos antes de qualquer retorno de sucesso.
exigir_ou_inicializar_formato_legado() {
  local arquivo="${ESTADO_DIR:-}/formato-backup.json" temporario existia_dir=1
  [ -n "${ESTADO_DIR:-}" ] || erro "ESTADO_DIR não definido."
  if [ ! -e "$arquivo" ] && [ ! -L "$arquivo" ]; then
    [ -d "$ESTADO_DIR" ] || existia_dir=0
    mkdir -p "$ESTADO_DIR"
    chmod 700 "$ESTADO_DIR" 2>/dev/null || true
    if [ "$existia_dir" -eq 0 ]; then
      sincronizar_caminho "$(dirname -- "$ESTADO_DIR")"
    fi
    temporario="$arquivo.tmp.$$"
    rm -f -- "$temporario"
    if ! (set -C; printf '{"versao":1,"formato":"legado"}\n' >"$temporario") 2>/dev/null; then
      rm -f -- "$temporario"
      erro "Não foi possível inicializar o formato de backup."
    fi
    chmod 600 "$temporario"
    if [ "$(id -u)" -eq 0 ]; then
      if ! chown "$(stat -c '%u:%g' "$ESTADO_DIR")" "$temporario"; then
        rm -f -- "$temporario"
        erro "Não foi possível entregar o formato de backup à conta do estado."
      fi
    fi
    sincronizar_caminho "$temporario"
    if ! ln -- "$temporario" "$arquivo" 2>/dev/null; then
      rm -f -- "$temporario"
      if [ -e "$arquivo" ] || [ -L "$arquivo" ]; then
        exigir_formato_legado
        sincronizar_caminho "$arquivo"
        sincronizar_caminho "$ESTADO_DIR"
        return 0
      fi
      erro "Não foi possível inicializar o formato de backup."
    fi
    sincronizar_caminho "$ESTADO_DIR"
    rm -f -- "$temporario"
    [ -f "$arquivo" ] && [ ! -L "$arquivo" ] ||
      erro "Não foi possível inicializar o formato de backup."
    exigir_formato_legado
    return 0
  fi
  exigir_formato_legado
  chmod 700 "$ESTADO_DIR" 2>/dev/null || true
  sincronizar_caminho "$arquivo"
  sincronizar_caminho "$ESTADO_DIR"
}

ler_formato_backup() {
  local arquivo="$1"
  node --input-type=module - "$arquivo" <<'NODE'
import fs from "node:fs";
try {
  const d = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  process.stdout.write(
    d?.versao === 1 && typeof d.formato === "string" && ["legado", "go"].includes(d.formato)
      ? d.formato
      : "desconhecido",
  );
} catch {
  process.stdout.write("desconhecido");
}
NODE
}

formatoConfigurado() {
  local arquivo="${1:-$ESTADO_DIR}/formato-backup.json"
  { [ ! -e "$arquivo" ] && [ ! -L "$arquivo" ]; } || { ler_formato_backup "$arquivo"; return; }
  printf ''
}

# Os comandos legados recusam o formato Go, sem mudar o marcador. A ausência
# dele preserva o caminho legado de instalações anteriores.
exigir_formato_legado() {
  local arquivo="${ESTADO_DIR:-}/formato-backup.json" formato
  [ -n "${ESTADO_DIR:-}" ] || erro "ESTADO_DIR não definido."
  { [ ! -e "$arquivo" ] && [ ! -L "$arquivo" ]; } && return 0
  [ -f "$arquivo" ] && [ ! -L "$arquivo" ] ||
    erro "O formato de backup precisa ser arquivo regular."
  formato=$(ler_formato_backup "$arquivo")
  case "$formato" in
    legado) ;;
    go)
      erro "Os comandos legados não aceitam conjuntos Go. Use o executor Go configurado, sem alterar o marcador de formato."
      ;;
    *) erro "Formato de backup desconhecido; preserve o estado e revise o arquivo." ;;
  esac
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
  # Os caminhos da troca de canal não podem divergir depois de carregar os arquivos.
  local -r caminhos_fixados="${INSTALADOR_CANAL_CAMINHOS_FIXADOS:-false}"
  local -r estado_canal="${ESTADO_DIR:-}" backup_canal="${BACKUP_DIR:-}"
  local -r banco_canal="${BACKUP_BANCO_DIR:-}"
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
  unset INSTALADOR_CANAL_CAMINHOS_FIXADOS INSTALADOR_DOCKER_LOCAL
  if [ "$docker_local" = true ]; then
    [ "${DOCKER_HOST:-}" = "$host_docker" ] && [ "${DOCKER_CONTEXT:-}" = "$contexto_docker" ] &&
      [ -z "${DOCKER_CONFIG:-}" ] && [ "${PATH:-}" = "$caminho_docker" ] &&
      [ "${HOME:-}" = "$home_docker" ] || erro "Os arquivos de ambiente não podem mudar a seleção do Docker local."
    export INSTALADOR_DOCKER_LOCAL=true
  fi
  if [ "$caminhos_fixados" = true ]; then
    [ -n "$estado_canal" ] && [ -n "$backup_canal" ] && [ -n "$banco_canal" ] &&
      [ "${ESTADO_DIR:-$estado_canal}" = "$estado_canal" ] &&
      [ "${BACKUP_DIR:-$backup_canal}" = "$backup_canal" ] &&
      [ "${BACKUP_BANCO_DIR:-$banco_canal}" = "$banco_canal" ] ||
      erro "Os caminhos operacionais não conferem com os da troca de canal."
    export INSTALADOR_CANAL_CAMINHOS_FIXADOS=true
    export ESTADO_DIR="$estado_canal" BACKUP_DIR="$backup_canal" BACKUP_BANCO_DIR="$banco_canal"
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
  local transicao="${1:-}"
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
    conferir_identidade_sem_arquivos auto "$transicao"
  else
    conferir_identidade auto "$transicao"
  fi
  log "Instalação Compose conferida: projeto $COMPOSE_PROJECT_NAME, app $SERVIDOR_SERVICO_APP, banco $SERVIDOR_SERVICO_DB."
}

descritor_trava_confere() {
  local arquivo="$1"
  [ "${SERVIDOR_LOCK_HERDADO:-}" = "$arquivo" ] && [ -f "$arquivo" ] && [ ! -L "$arquivo" ] &&
    [ "$(stat -Lc '%d:%i' /proc/self/fd/9 2>/dev/null)" = "$(stat -c '%d:%i' "$arquivo")" ]
}

exigir_trava_transicao() {
  local registro="$1" chave
  chave=$(ler_campo_json "$registro" trava)
  if [[ ! "$chave" =~ ^[0-9a-f]{64}$ ]] ||
    ! descritor_trava_confere "$SERVIDOR_LOCK_DIR/operacoes-$chave.lock" || ! flock -n 9; then
    erro "A conferência durante a troca exige a trava operacional."
  fi
}

conferir_identidade_sem_arquivos() {
  local acao="${1:-auto}"
  local transicao="${2:-}"
  local registro="${SERVIDOR_IDENTIDADE_ARQUIVO:-$SERVIDOR_CONFIG_DIR/identidade.json}"
  local config daemon containers ids_texto captura
  local -a ids
  if [ -n "$transicao" ]; then exigir_trava_transicao "$registro"; fi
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
    node "$SERVIDOR_SCRIPTS_DIR/identidade.mjs" "$acao" "$registro" "$ESTADO_DIR" "$transicao") ||
    erro "Identidade não conferida; use a adoção explícita após revisar os recursos."
  export SERVIDOR_ALVO_CHAVE
}

conferir_identidade() {
  local acao="${1:-auto}"
  local transicao="${2:-}"
  local registro="${SERVIDOR_IDENTIDADE_ARQUIVO:-$SERVIDOR_CONFIG_DIR/identidade.json}"
  local captura
  if [ -n "$transicao" ]; then exigir_trava_transicao "$registro"; fi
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
      node "$SERVIDOR_SCRIPTS_DIR/identidade.mjs" "$acao" "$registro" "$ESTADO_DIR" "$transicao" >"$captura/chave" || exit 1
    cat "$captura/chave"
  ) >"$captura.chave"; then
    rm -rf "$captura" "$captura.chave"
    erro "Identidade não conferida; use a adoção explícita após revisar os recursos."
  fi
  SERVIDOR_ALVO_CHAVE=$(cat "$captura.chave")
  rm -rf "$captura" "$captura.chave"
  export SERVIDOR_ALVO_CHAVE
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
  if [ -e "$ESTADO_DIR/atualizacao-manual-pendente.json" ] ||
    [ -L "$ESTADO_DIR/atualizacao-manual-pendente.json" ]; then
    erro "Atualização manual pendente ou incerta; mutações bloqueadas até revisão da recuperação."
  fi
  local perfil_controlador="${SERVIDOR_CONTROLADOR_PERFIL:-/opt/frequenciapp-controlador/perfil.json}"
  local controlador_ativo=false
  if [ -e "$perfil_controlador" ] || [ -L "$perfil_controlador" ] ||
    [ -n "${SERVIDOR_CONTROLADOR_PERFIL:-}${SERVIDOR_CONTROLADOR_OPERACAO:-}${SERVIDOR_CONTROLADOR_PREPARACAO:-}${SERVIDOR_CONTROLADOR_LEITURA:-}" ]; then
    controlador_ativo=true
  fi
  if [ "$controlador_ativo" = true ]; then
    if [ -e "$perfil_controlador" ] || [ -L "$perfil_controlador" ]; then
      node "$SERVIDOR_SCRIPTS_DIR/controlador/contrato.mjs" autorizar "$perfil_controlador" "$nome" ||
        erro "Controlador não autorizou a mutação deste alvo."
    else
      erro "Perfil do controlador não existe; nenhum fallback é permitido."
    fi
    # O marcador pertence ao controlador e só bloqueia quando o perfil está ativo.
    if [ -e "$ESTADO_DIR/atualizacao-em-andamento.json" ] ||
      [ -L "$ESTADO_DIR/atualizacao-em-andamento.json" ]; then
      erro "Atualização anterior em andamento ou incerta; mutações bloqueadas."
    fi
  fi
}

conferir_banco_compose() {
  local banco="${POSTGRES_DB:-frequencia}" observado
  observado=$(compose exec -T "$SERVIDOR_SERVICO_DB" psql -X \
    -U "${POSTGRES_USER:-frequencia}" -d "$banco" -v ON_ERROR_STOP=1 -tAc 'SELECT current_database();') ||
    erro "Não foi possível comprovar o banco selecionado."
  [ "$observado" = "$banco" ] || erro "Banco efetivo diverge do banco solicitado."
  export BACKUP_BANCO_VERIFICADO="$observado"
}

iniciar_home_gpg() {
  local base="${GPG_BASE_CURTA:-/tmp}"
  [ -d "$base" ] || erro "GPG_BASE_CURTA precisa ser diretório existente e curto."
  GPG_HOME_ANTERIOR="${GNUPGHOME:-}"
  GPG_HOME_OPERACAO=$(mktemp -d "$base/gpg.XXXXXXXX") || erro "Não foi possível criar home GPG privado."
  chmod 700 "$GPG_HOME_OPERACAO"
  [ "$(stat -c %u "$GPG_HOME_OPERACAO")" = "$(id -u)" ] &&
    [ "$(stat -c %a "$GPG_HOME_OPERACAO")" = 700 ] || erro "Home GPG não é privado."
  GPG_HOME_INODE=$(stat -c '%d:%i' "$GPG_HOME_OPERACAO")
  export GNUPGHOME="$GPG_HOME_OPERACAO"
  local socket
  socket=$(gpgconf --homedir "$GNUPGHOME" --list-dirs agent-socket) || {
    limpar_home_gpg; erro "Não foi possível identificar socket GPG.";
  }
  if [ "$(LC_ALL=C printf '%s' "$socket" | wc -c)" -gt 100 ]; then
    limpar_home_gpg
    erro "Socket GPG excede limite portátil; definir GPG_BASE_CURTA em base privada mais curta."
  fi
}

limpar_home_gpg() {
  [ -n "${GPG_HOME_OPERACAO:-}" ] || return 0
  if [ ! -L "$GPG_HOME_OPERACAO" ] && [ -d "$GPG_HOME_OPERACAO" ] &&
    [ "$(stat -c '%d:%i' "$GPG_HOME_OPERACAO")" = "${GPG_HOME_INODE:-}" ]; then
    gpgconf --homedir "$GPG_HOME_OPERACAO" --kill gpg-agent >/dev/null 2>&1 || true
    rm -rf -- "$GPG_HOME_OPERACAO"
  fi
  GPG_HOME_OPERACAO=""
  if [ -n "${GPG_HOME_ANTERIOR:-}" ]; then export GNUPGHOME="$GPG_HOME_ANTERIOR"; else unset GNUPGHOME; fi
}

validar_destinatario_gpg() {
  [[ "${BACKUP_GPG_DESTINATARIO:-}" =~ ^([A-F0-9]{40}|[A-F0-9]{64})$ ]] || erro "Destinatário GPG exige fingerprint completo."
  local chaves
  chaves=$(gpg --batch --with-colons --with-fingerprint --with-subkey-fingerprint --list-keys "$BACKUP_GPG_DESTINATARIO") ||
    erro "Não foi possível listar o destinatário GPG."
  BACKUP_DESTINATARIO_VERIFICADO=$(printf '%s\n' "$chaves" | node "$SERVIDOR_SCRIPTS_DIR/destinatario.mjs") ||
    erro "Identidade do destinatário GPG não conferida."
  export BACKUP_DESTINATARIO_VERIFICADO
}


espaco_livre_mb() {
  df -Pm "$1" | awk 'NR == 2 { print $4 }'
}

notificar() {
  local status="$1"
  local mensagem="$2"
  [ -n "${NOTIFICAR_URL:-}" ] || return 0
  curl -fsS -m 10 -X POST \
    -H 'Content-Type: application/json' \
    --data "{\"status\":\"$status\",\"mensagem\":\"$mensagem\"}" \
    "$NOTIFICAR_URL" >/dev/null || true
}

criar_diretorios() {
  mkdir -p "$ESTADO_DIR" "$LOG_DIR" "$BACKUP_DIR"
  chmod 700 "$ESTADO_DIR" "$BACKUP_DIR" 2>/dev/null || true
  chmod 750 "$LOG_DIR" 2>/dev/null || true
}
