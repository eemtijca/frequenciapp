#!/usr/bin/env bash
# Confere o conteúdo e a ordem das rotinas da agenda sintética do laboratório de cron.
set -Eeuo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

falhar() { printf 'FALHA: %s\n' "$1" >&2; exit 1; }

[[ $# == 2 && ( $2 == marcador || $2 == postgres || $2 == final ) ]] ||
  falhar 'Uso: cron-par-validar.sh /lab/<fixture> marcador|postgres|final.'
RAIZ=$1
MODO=$2
CRON="$RAIZ/etc/cron.d/frequenciapp"
BASE_EXECUTOR="$RAIZ/opt/frequenciapp-executor"
project_expected=$(awk -F= '$1 == "COMPOSE_PROJECT_NAME" { print $2; exit }' \
  "$RAIZ/etc/frequenciapp/ops.env" 2>/dev/null || true)
BIN="$BASE_EXECUTOR/atual/frequenciapp-manutencao"
LOG="$RAIZ/var/log/frequenciapp-backup.log"
LOG_ATUALIZAR="$RAIZ/var/log/frequenciapp-atualizar.log"
LOG_SERVICO="$RAIZ/var/log/frequenciapp"
[[ -f $CRON ]] || falhar 'Agenda gerada ausente na agenda de laboratório.'

# Confira os comandos literalmente antes de o daemon interpretá-los.
esperados=(
  "umask 077 && \"$BIN\" backup >>\"$LOG\" 2>&1"
  "\"$RAIZ/opt/frequenciapp/scripts/servidor/agenda.sh\" >>\"$LOG_SERVICO/agenda.log\" 2>&1"
  "\"$RAIZ/opt/frequenciapp/scripts/servidor/backup-planilhas.sh\" >>\"$LOG_SERVICO/backup-planilhas.log\" 2>&1"
  "\"$RAIZ/opt/frequenciapp/scripts/servidor/renovar-certificado.sh\" >>\"$LOG_SERVICO/certificado.log\" 2>&1"
)
if [[ $MODO == final ]]; then
  esperados+=("umask 077 && \"$BIN\" atualizar automatico >>\"$LOG_ATUALIZAR\" 2>&1")
fi
vistos=()
for _ in "${esperados[@]}"; do vistos+=(0); done
regra='^([0-9]{1,2}|[*]) ([0-9]{1,2}|[*]) [*] [*] [*] root (.+)$'
horario=''
projeto=''
primeira_rotina=0
while IFS= read -r linha || [[ -n $linha ]]; do
  case "$linha" in
    ''|'#'*|'SHELL=/bin/bash'|"PATH=$PATH"|'MAILTO=""') continue ;;
    COMPOSE_PROJECT_NAME=*)
      [[ $MODO == final && $primeira_rotina == 0 &&
        $linha =~ ^COMPOSE_PROJECT_NAME=[a-z0-9][a-z0-9_-]*$ && -z $projeto ]] ||
        falhar 'Cabeçalho COMPOSE_PROJECT_NAME inesperado ou depois da primeira rotina na agenda de laboratório.'
      projeto=${linha#COMPOSE_PROJECT_NAME=}
      continue
      ;;
  esac
  [[ $linha =~ $regra ]] || falhar 'Linha inesperada na agenda de laboratório.'
  primeira_rotina=1
  momento="${BASH_REMATCH[1]} ${BASH_REMATCH[2]}"
  comando=${BASH_REMATCH[3]}
  [[ $momento == "${horario:-$momento}" ]] || falhar 'Horários distintos na agenda.'
  horario=$momento
  encontrado=0
  for indice in "${!esperados[@]}"; do
    [[ $comando == "${esperados[indice]}" ]] || continue
    [[ ${vistos[indice]} == 0 ]] || falhar 'Rotina duplicada na agenda.'
    vistos[indice]=1
    encontrado=1
    break
  done
  [[ $encontrado == 1 ]] || falhar 'Comando não autorizado na agenda.'
done <"$CRON"
if [[ $MODO == final ]]; then
  [[ -n $projeto && -n $project_expected && $projeto == "$project_expected" ]] ||
    falhar 'A agenda final precisa declarar o projeto Compose da instalação.'
fi
for visto in "${vistos[@]}"; do
  [[ $visto == 1 ]] || falhar 'Uma rotina esperada não foi agendada.'
done
