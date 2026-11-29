#!/bin/bash
# Inicializa o índice numa base própria e serve a API com uma conta de leitura.
set -Eeuo pipefail
umask 022

pg=/usr/lib/postgresql/16/bin
dados=/var/lib/postgresql/16/main
export PGHOST=/run/postgresql PGPORT=5432

como() {
  local usuario=$1
  shift
  setpriv --reuid "$usuario" --regid "$(id -g "$usuario")" --clear-groups -- "$@"
}

api_pid=
encerrar() {
  if [[ -n $api_pid ]]; then
    kill -TERM "$api_pid" 2>/dev/null || true
    wait "$api_pid" 2>/dev/null || true
  fi
  if como postgres "$pg/pg_ctl" -D "$dados" status >/dev/null 2>&1; then
    como postgres "$pg/pg_ctl" -D "$dados" -m fast -w -t 30 stop >/dev/null
  fi
}

postgres() {
  install -d -m 0755 -o postgres -g postgres "$PGHOST"
  como postgres "$pg/pg_ctl" -D "$dados" -w -t 30 \
    -o "-c listen_addresses='' -c unix_socket_directories=$PGHOST -c shared_buffers=64MB -c maintenance_work_mem=64MB -c log_min_error_statement=panic -c log_statement=none" \
    start >/dev/null
}

export NOMINATIM_DATABASE_DSN='pgsql:dbname=nominatim'
export NOMINATIM_DATABASE_WEBUSER=www-data NOMINATIM_IMPORT_STYLE=full NOMINATIM_TOKENIZER=icu
cd /tmp

case ${1:-} in
  importar)
    [[ ${GEO_GERACAO:-} =~ ^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$ ]]
    shopt -s nullglob dotglob
    arquivos=("$dados"/*)
    ((${#arquivos[@]} == 0)) || { printf '%s\n' 'O diretório do índice não está vazio.' >&2; exit 1; }
    [[ -s /entrada/mapa.osm.pbf ]]
    chown postgres:postgres "$dados"
    chmod 0700 "$dados"
    trabalho=$(mktemp -d /tmp/nominatim.XXXXXXXX)
    chown postgres:postgres "$trabalho"
    cd "$trabalho"
    como postgres "$pg/initdb" -D "$dados" --auth-local=peer --auth-host=reject --locale=C.UTF-8
    trap encerrar EXIT
    trap 'exit 143' TERM INT
    postgres
    como postgres "$pg/createuser" --no-superuser --no-createdb --no-createrole www-data
    como postgres nominatim import --offline --osm-file /entrada/mapa.osm.pbf --threads 2
    como postgres nominatim index --threads 2
    como postgres nominatim admin --check-database
    como postgres "$pg/pg_ctl" -D "$dados" -m fast -w -t 30 stop >/dev/null
    printf '%s\n' 'nominatim-5.3.3-pg16' > "$dados/geografia-pronta"
    printf '%s\n' "$GEO_GERACAO" | como postgres tee "$dados/geografia-geracao" >/dev/null
    ;;
  servir)
    sh /receita/conferir-manifesto.sh /geracao/manifesto.txt "$dados/geografia-geracao" "$GEO_IMAGEM_OSRM" "$GEO_IMAGEM_NOMINATIM"
    [[ -f "$dados/geografia-pronta" && $(<"$dados/geografia-pronta") == nominatim-5.3.3-pg16 ]]
    export NOMINATIM_QUERY_TIMEOUT=4 NOMINATIM_REQUEST_TIMEOUT=5
    trap encerrar EXIT
    trap 'exit 143' TERM INT
    postgres
    como www-data gunicorn --bind :8080 --workers 2 --timeout 7 \
      --worker-tmp-dir /tmp --error-logfile /dev/null \
      --worker-class uvicorn.workers.UvicornWorker nominatim_api.server.falcon.server:run_wsgi &
    api_pid=$!
    wait "$api_pid"
    ;;
  *) printf '%s\n' 'Modo esperado: importar ou servir.' >&2; exit 2 ;;
esac
