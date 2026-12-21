#!/usr/bin/env bash
# Instala o cron do caminho simples ou das entradas estáveis do controlador.
set -Eeuo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
perfil="${SERVIDOR_CONTROLADOR_PERFIL:-/opt/frequenciapp-controlador/perfil.json}"
controlador=false
controlador_args=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --controlador)
      controlador=true
      shift
      ;;
    --perfil)
      [ "$#" -ge 2 ] || {
        printf 'ERRO: --perfil exige um caminho.\n' >&2
        exit 78
      }
      perfil="$2"
      controlador=true
      shift 2
      ;;
    *)
      controlador_args+=("$1")
      shift
      ;;
  esac
done

[ "$(id -u)" -eq 0 ] || {
  printf 'ERRO: Execute este instalador como root.\n' >&2
  exit 78
}

if [ "$controlador" = true ]; then
  if [ ! -e "$perfil" ] || [ -L "$perfil" ]; then
    printf 'ERRO: Perfil do controlador não existe em %s.\n' "$perfil" >&2
    exit 78
  fi
  exec node "$DIR/controlador/cli.mjs" executar "$perfil" instalar-rotinas "${controlador_args[@]}"
fi

if [ -e "$perfil" ] || [ -L "$perfil" ]; then
  printf 'ERRO: Perfil do controlador existe em %s; use --controlador para instalar as rotinas estáveis.\n' "$perfil" >&2
  exit 78
fi

if [ "${#controlador_args[@]}" -gt 0 ]; then
  printf 'ERRO: O caminho simples não aceita opções; use --controlador para o perfil adotado.\n' >&2
  exit 78
fi

# shellcheck source=comum.sh
. "$DIR/comum.sh"

carregar_ambiente
SERVIDOR_USUARIO="${SERVIDOR_USUARIO:-frequenciapp}"
verificar_instalacao
travar instalar-rotinas 0

# A entrada direta não é a volta do instalador: só detém a trava legada.
cron_destino="${CRON_DESTINO:-/etc/cron.d/frequenciapp}"
logrotate_destino="${LOGROTATE_DESTINO:-/etc/logrotate.d/frequenciapp}"
codigo_cron=0
env -u NODE_OPTIONS -u NODE_PATH node --input-type=module - \
  "$DIR/../instalador/passos/agendador.mjs" "$COMPOSE_PROJECT_NAME" "$OPS_ENV_FILE" \
  "$ESTADO_DIR" "$cron_destino" "$logrotate_destino" <<'NODE' || codigo_cron=$?
import { pathToFileURL } from "node:url";
const [modulo, ...alvo] = process.argv.slice(2);
const { cronProtegidoParaBash } = await import(pathToFileURL(modulo));
if (cronProtegidoParaBash(...alvo)) process.exitCode = 4;
NODE
case "$codigo_cron" in
  0) ;;
  4) erro "Instalação com cron final protegido; use aplicar --estagio-cron transicao na volta. A agenda foi preservada." ;;
  *) erro "A situação do cron é inconclusiva; a agenda foi preservada." ;;
esac

AGENDA_HABILITADA="${AGENDA_HABILITADA:-true}"
BACKUP_HABILITADO="${BACKUP_HABILITADO:-true}"
BACKUP_PLANILHAS_HABILITADO="${BACKUP_PLANILHAS_HABILITADO:-true}"
ATUALIZAR_HABILITADO="${ATUALIZAR_HABILITADO:-false}"
TZ_APP="${TZ_APP:-America/Fortaleza}"
CRON_TZ="${CRON_TZ:-}"
MAILTO="${MAILTO:-}"
BACKUP_HORARIO="${BACKUP_HORARIO:-30 2 * * *}"
BACKUP_PLANILHAS_HORARIO="${BACKUP_PLANILHAS_HORARIO:-0 3 * * *}"
AGENDA_HORARIO="${AGENDA_HORARIO:-*/5 * * * *}"
ATUALIZAR_HORARIO="${ATUALIZAR_HORARIO:-30 4 * * *}"
CERTBOT_RENOVAR_HORARIO="${CERTBOT_RENOVAR_HORARIO:-15 2 * * *}"

id -u "$SERVIDOR_USUARIO" >/dev/null 2>&1 ||
  erro "O usuário $SERVIDOR_USUARIO não existe."

fuso_do_sistema() {
  if [ -n "${CRON_FUSO_SISTEMA:-}" ]; then
    printf '%s' "$CRON_FUSO_SISTEMA"
    return 0
  fi
  if command -v timedatectl >/dev/null 2>&1; then
    local fuso
    fuso=$(timedatectl show --property=Timezone --value 2>/dev/null || true)
    if [ -n "$fuso" ]; then
      printf '%s' "$fuso"
      return 0
    fi
  fi
  if [ -r /etc/timezone ]; then
    head -n 1 /etc/timezone
    return 0
  fi
  date +%Z
}

cron_suporta_tz() {
  if command -v rpm >/dev/null 2>&1 && rpm -q cronie >/dev/null 2>&1; then
    return 0
  fi
  local binario
  binario=$(command -v cron || command -v crond || true)
  [ -n "$binario" ] || return 1
  command -v strings >/dev/null 2>&1 || return 1
  strings "$binario" 2>/dev/null | grep -q 'CRON_TZ'
}

validar_agendador() {
  command -v cron >/dev/null 2>&1 || command -v crond >/dev/null 2>&1 ||
    erro "Instale o cron antes de instalar as rotinas."
  local fuso_sistema
  fuso_sistema=$(fuso_do_sistema)
  [ -n "$fuso_sistema" ] ||
    erro "Não foi possível identificar o fuso do daemon do cron. Defina CRON_FUSO_SISTEMA."

  if [ -n "$CRON_TZ" ]; then
    cron_suporta_tz ||
      erro "O cron instalado não suporta CRON_TZ. Use o fuso do daemon ou um cron compatível."
    CRON_TZ_LINHA="CRON_TZ=$CRON_TZ"
    log "O cron usará CRON_TZ=$CRON_TZ; confirme o suporte na implementação instalada."
    return 0
  fi

  if [ "$fuso_sistema" != "$TZ_APP" ]; then
    erro "O fuso do daemon do cron ($fuso_sistema) difere de TZ_APP ($TZ_APP). Ajuste o fuso do sistema ou defina CRON_TZ em um cron compatível."
  fi
  CRON_TZ_LINHA=""
  log "O cron usará o fuso do daemon: $fuso_sistema."
}

systemctl_go() {
  /usr/bin/env -i LC_ALL=C /usr/bin/systemctl "$@"
}

validar_agendador
formato_backup_atual="$(formatoConfigurado "$ESTADO_DIR")"
if [ "$formato_backup_atual" = "go" ]; then
  # A custódia segue o formato, não a flag de emissão: em Go, nenhum caminho
  # deste script altera dono ou modo das áreas protegidas, esteja o backup
  # habilitado ou não. As guardas de publicação valem só com a linha ligada.
  if [ "$BACKUP_HABILITADO" = "true" ]; then
    # A linha candidata chama o cliente efetivo /usr/bin/systemctl: é ele
    # que precisa existir, responder e ter as unidades carregadas. Arquivo
    # em disco sem recarga não prova unidade carregada.
    if [ ! -x /usr/bin/systemctl ]; then
      erro "O cliente efetivo /usr/bin/systemctl não está disponível; o cron vigente foi preservado."
    fi
    if ! systemctl_go show-environment >/dev/null 2>&1; then
      erro "O systemd efetivo não está acessível para a entrada do backup Go; o cron vigente foi preservado."
    fi
    unidades_go_dir="${UNIDADES_SISTEMA_DIR:-/etc/systemd/system}"
    for unidade_go in \
      "$unidades_go_dir/frequenciapp-manutencao-backup-entrada.service" \
      "$unidades_go_dir/frequenciapp-manutencao-backup.service" \
      "$unidades_go_dir/frequenciapp-falha@.service"; do
      [ -f "$unidade_go" ] && [ ! -L "$unidade_go" ] ||
        erro "A unidade $unidade_go não está provisionada; o cron vigente foi preservado."
    done
    if [ ! -x /usr/local/libexec/frequenciapp/notificar-falha ] ||
      [ -L /usr/local/libexec/frequenciapp/notificar-falha ]; then
      erro "O executável do notificador não está provisionado; o cron vigente foi preservado."
    fi
    for unidade_go in \
      frequenciapp-manutencao-backup-entrada.service \
      frequenciapp-manutencao-backup.service; do
      carga_go=$(systemctl_go show "$unidade_go" --property=LoadState --value 2>/dev/null) ||
        erro "Não foi possível comprovar a unidade $unidade_go carregada; o cron vigente foi preservado."
      [ "$carga_go" = "loaded" ] ||
        erro "A unidade $unidade_go não está carregada no systemd efetivo; o cron vigente foi preservado."
    done
    linhas_go=$(systemctl_go show frequenciapp-falha@frequenciapp-manutencao-backup.service \
      --property=LoadState,FragmentPath --value 2>/dev/null) ||
      erro "Não foi possível comprovar a instância do notificador carregada; o cron vigente foi preservado."
    carga_go=$(printf '%s\n' "$linhas_go" | sed -n '1p')
    fragmento_go=$(printf '%s\n' "$linhas_go" | sed -n '2p')
    if [ "$carga_go" != "loaded" ] ||
      [ "$fragmento_go" != "$unidades_go_dir/frequenciapp-falha@.service" ]; then
      erro "A instância do notificador não está carregada do fragmento gerenciado; o cron vigente foi preservado."
    fi
    for timer_go in frequenciapp-backup-banco.timer frequenciapp-manutencao-backup.timer; do
      linhas_go=$(systemctl_go show "$timer_go" --property=LoadState,ActiveState --value 2>/dev/null) ||
        erro "Não foi possível comprovar o estado do timer $timer_go; o cron vigente foi preservado."
      carga_go=$(printf '%s\n' "$linhas_go" | sed -n '1p')
      estado_go=$(printf '%s\n' "$linhas_go" | sed -n '2p')
      case "$estado_go" in
        active | activating | deactivating)
          erro "O timer $timer_go continua ativo; o cron candidato não foi publicado."
          ;;
        inactive | failed)
          if [ "$carga_go" != "loaded" ] && [ "$carga_go" != "not-found" ]; then
            erro "Não foi possível comprovar o estado do timer $timer_go; o cron vigente foi preservado."
          fi
          ;;
        *)
          erro "Não foi possível comprovar o estado do timer $timer_go; o cron vigente foi preservado."
          ;;
      esac
      if [ "$carga_go" = "loaded" ]; then
        habilitado_go=$(systemctl_go is-enabled "$timer_go" 2>/dev/null || true)
        case "$habilitado_go" in
          enabled | enabled-runtime | linked | linked-runtime)
            erro "O timer $timer_go continua habilitado; o cron candidato não foi publicado."
            ;;
          disabled | static | masked) ;;
          *)
            erro "Não foi possível comprovar a habilitação do timer $timer_go; o cron vigente foi preservado."
            ;;
        esac
      fi
    done
  fi
  mkdir -p "$ESTADO_DIR" "$LOG_DIR" "$BACKUP_DIR"
else
  criar_diretorios
  chown -R "$SERVIDOR_USUARIO:$SERVIDOR_USUARIO" "$ESTADO_DIR" "$BACKUP_DIR" "$LOG_DIR"
  chmod +x "$DIR/agenda.sh" "$DIR/backup-banco.sh" "$DIR/backup-planilhas.sh" \
    "$DIR/../../backup-planilhas/interno.sh" "$DIR/atualizar.sh" "$DIR/restaurar.sh" \
    "$DIR/renovar-certificado.sh" "$DIR/compose.sh" 2>/dev/null || true
fi

linha_agenda=""
linha_backup=""
linha_backup_planilhas=""
linha_atualizar=""
linha_certbot=""

if [ "$AGENDA_HABILITADA" = "true" ]; then
  linha_agenda="$AGENDA_HORARIO $SERVIDOR_USUARIO \"$APP_DIR/scripts/servidor/agenda.sh\" >>\"$LOG_DIR/agenda.log\" 2>&1"
fi
if [ "$BACKUP_HABILITADO" = "true" ]; then
  case "$formato_backup_atual" in
    legado|"")
      linha_backup="$BACKUP_HORARIO $SERVIDOR_USUARIO \"$APP_DIR/scripts/servidor/backup-banco.sh\" >>\"$LOG_DIR/backup.log\" 2>&1"
      ;;
    go)
      linha_backup="$BACKUP_HORARIO root /usr/bin/systemctl start --wait frequenciapp-manutencao-backup-entrada.service >>\"$LOG_DIR/backup.log\" 2>&1"
      ;;
    *)
      # Marcador inválido: nenhum produtor é agendado.
      ;;
  esac
fi
if [ "$BACKUP_PLANILHAS_HABILITADO" = "true" ]; then
  linha_backup_planilhas="$BACKUP_PLANILHAS_HORARIO $SERVIDOR_USUARIO \"$APP_DIR/scripts/servidor/backup-planilhas.sh\" >>\"$LOG_DIR/backup-planilhas.log\" 2>&1"
fi
if [ "$ATUALIZAR_HABILITADO" = "true" ]; then
  linha_atualizar="$ATUALIZAR_HORARIO $SERVIDOR_USUARIO \"$APP_DIR/scripts/servidor/atualizar.sh\" --agendado >>\"$LOG_DIR/atualizacao.log\" 2>&1"
fi
if [ "${PROXY_MODO:-container}" = "container" ] && [ "${PROXY_TIPO:-caddy}" = "nginx" ] && [ "${TLS_MODO:-acme}" = "acme" ]; then
  linha_certbot="$CERTBOT_RENOVAR_HORARIO $SERVIDOR_USUARIO \"$APP_DIR/scripts/servidor/renovar-certificado.sh\" >>\"$LOG_DIR/certificado.log\" 2>&1"
fi

escapar_sed() {
  printf '%s' "$1" | sed 's/[&|]/\\&/g'
}

modelo="$APP_DIR/infra/servidor/cron/servidor.template"
[ -f "$modelo" ] || erro "Modelo de cron não encontrado: $modelo"

cron_tmp=$(mktemp)
sed \
  -e "s|@MAILTO@|$(escapar_sed "$MAILTO")|g" \
  -e "s|@CRON_TZ_LINHA@|$(escapar_sed "$CRON_TZ_LINHA")|g" \
  -e "s|@LINHA_AGENDA@|$(escapar_sed "$linha_agenda")|g" \
  -e "s|@LINHA_BACKUP@|$(escapar_sed "$linha_backup")|g" \
  -e "s|@LINHA_BACKUP_PLANILHAS@|$(escapar_sed "$linha_backup_planilhas")|g" \
  -e "s|@LINHA_ATUALIZAR@|$(escapar_sed "$linha_atualizar")|g" \
  -e "s|@LINHA_CERTBOT@|$(escapar_sed "$linha_certbot")|g" \
  "$modelo" | grep -v '^$' >"$cron_tmp"

install -m 644 -o root -g root "$cron_tmp" "$cron_destino"
rm -f "$cron_tmp"

cat >"$logrotate_destino" <<EOF
$LOG_DIR/*.log {
    weekly
    rotate 12
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
}
EOF
chmod 644 "$logrotate_destino"

if [ "$formato_backup_atual" = "go" ]; then
  if [ -x /usr/bin/systemctl ]; then
    systemctl_go reload cron 2>/dev/null || systemctl_go reload crond 2>/dev/null || true
  fi
elif command -v systemctl >/dev/null 2>&1; then
  systemctl reload cron 2>/dev/null || systemctl reload crond 2>/dev/null || true
fi

log "Cron instalado em /etc/cron.d/frequenciapp."
log "Logrotate instalado em ${LOGROTATE_DESTINO:-/etc/logrotate.d/frequenciapp}."
