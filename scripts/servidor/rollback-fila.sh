#!/usr/bin/env bash
# Rollback da fila de processamento: para o worker antes de restaurar o modo direto.
set -Eeuo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=comum.sh
. "$DIR/comum.sh"

modo="${1:-}"
case "$modo" in
  parcial | total) ;;
  *) erro "Uso: rollback-fila.sh parcial|total" ;;
esac

carregar_ambiente
export SERVIDOR_AMBIENTE_INJETADO=true

lista_atual=$(listar_compose_em "${COMPOSE_DIR:-$APP_DIR}" | tr '\n' ':')
[ -n "$lista_atual" ] || erro "Não foi possível resolver a lista Compose."
if ! printf '%s' "$lista_atual" | tr ':' '\n' | grep -q '/compose.fila.yml$'; then
  [ "$modo" = "total" ] || erro "A fila não está ativa na configuração efetiva."
  log "O overlay já está ausente; o worker não faz parte da configuração."
  export FILA_HABILITADA=false
  "$DIR/compose.sh" up -d app
  exit 0
fi
lista_sem_fila=$(printf '%s' "$lista_atual" | tr ':' '\n' | grep -v '/compose.fila.yml$' | paste -sd ':' -)

esperar_worker_parado() {
  for _ in $(seq 1 60); do
    if ! "$DIR/compose.sh" ps --status running --services 2>/dev/null | grep -qxF worker; then
      return 0
    fi
    sleep 1
  done
  erro "O worker não parou no prazo."
}

"$DIR/compose.sh" stop worker
esperar_worker_parado

if [ "$modo" = "parcial" ]; then
  export FILA_PLANILHA_TRANSPORTE=direto
  export FILA_TRABALHOS_HABILITADA=false
  "$DIR/compose.sh" up -d app
  log "Rollback parcial concluído: worker parado e app no caminho direto."
  exit 0
fi

"$DIR/compose.sh" stop redis
if "$DIR/compose.sh" ps --status running --services 2>/dev/null | grep -qxE 'worker|redis'; then
  erro "Worker ou Redis continuam em execução após o rollback total."
fi
export FILA_HABILITADA=false
export COMPOSE_ARQUIVOS="$lista_sem_fila"
"$DIR/compose.sh" up -d app
log "Rollback total concluído: worker e Redis parados, volumes preservados e app no caminho direto."
