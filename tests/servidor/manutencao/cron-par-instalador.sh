#!/usr/bin/env bash
# Ensina o instalador, a agenda par-ativo e o cron real com backup e recuperação remota no mesmo candidato.
set -Eeuo pipefail
umask 077
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin${PATH:+:$PATH}"

falhar() {
  printf 'FALHA: %s\n' "$1" >&2
  exit 1
}

RAIZ_REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
RAIZ_REPO=$(realpath -e "$RAIZ_REPO")
for ferramenta in docker git jq node age age-keygen rclone bwrap tar sha256sum flock realpath od cut awk; do
  command -v "$ferramenta" >/dev/null 2>&1 || falhar "ferramenta ausente: $ferramenta"
done
CC_BIN=$(command -v cc || command -v gcc || true)
[ -n "$CC_BIN" ] || falhar 'compilador C ausente para o ensaio do cron (cc/gcc).'
docker compose version >/dev/null 2>&1 || falhar 'Docker Compose não está disponível.'

BASE=$(mktemp -d /var/tmp/frequenciapp-cron-par.XXXXXXXX)
BASE=$(realpath -e "$BASE")
SUF=$(printf '%s' "$BASE" | sha256sum | cut -c1-12)
NAME="cron-par-$SUF"
PROJ="frequenciapp-cron-par-$SUF"
PGNAME="frequenciapp-cron-par-pg-$SUF"
LAB="$BASE/lab"
RAIZ_HOST="$LAB/$NAME"
RAIZ_NS="/lab/$NAME"
PGSOCK="$RAIZ_HOST/pgsock"
PGROOT="$LAB/pgroot"
BIN_LOCAL="$BASE/bin-local"
ETC_LAB="$BASE/etc-lab"
BUILD_TMP="$BASE/build-tmp"
NODE_REAL=$(realpath "$(command -v node)")
NODE_NAME=$(basename "$NODE_REAL")
AGE_REAL=$(realpath "$(command -v age)")
AGE_KEYGEN_REAL=$(realpath "$(command -v age-keygen)")
RCLONE_REAL=$(realpath "$(command -v rclone)")
JQ_REAL=$(realpath "$(command -v jq)")
AWK_REAL=$(realpath "$(command -v awk)")
case "$AWK_REAL" in
  /usr/*) ;;
  *) falhar "awk fora de /usr: $AWK_REAL" ;;
esac
FAKE_HASH=$(printf '%s' "$PROJ" | sha256sum | cut -d' ' -f1)
FAKE_CID=$(printf '%s' "container-$PROJ" | sha256sum | cut -d' ' -f1)
HOST_UID=$(id -u)
HOST_GID=$(id -g)
CID_TEMP=""

limpar() {
  local status=$?
  trap - EXIT INT TERM
  if [ -n "${CID_TEMP:-}" ]; then
    docker rm -v "$CID_TEMP" >/dev/null 2>&1 || true
  fi
  if docker inspect "$PGNAME" >/dev/null 2>&1; then
    docker exec "$PGNAME" rm -f /var/run/postgresql/.s.PGSQL.5432 \
      /var/run/postgresql/.s.PGSQL.5432.lock >/dev/null 2>&1 || true
  fi
  docker rm -fv "$PGNAME" >/dev/null 2>&1 || true
  rm -rf -- "$BASE" 2>/dev/null || true
  exit "$status"
}
trap limpar EXIT INT TERM

mkdir -p "$RAIZ_HOST"/{etc/frequenciapp,etc/cron.d,etc/logrotate.d,opt/frequenciapp/manutencao,opt/frequenciapp/scripts/servidor,remoto/banco,var/backups/frequenciapp/banco,var/backups/frequenciapp/planilhas,var/lib/frequenciapp,var/lib/frequenciapp-manutencao,var/log/frequenciapp,var/lock/frequenciapp} \
  "$PGSOCK" "$PGROOT" "$BIN_LOCAL" "$ETC_LAB" "$BUILD_TMP"
chmod 777 "$PGSOCK"

image=$(docker image inspect postgres:17-alpine --format '{{.Id}}' 2>/dev/null || true)
if [ -z "$image" ]; then
  docker pull postgres:17-alpine >/dev/null
fi
CID_TEMP=$(docker create postgres:17-alpine)
docker export "$CID_TEMP" | tar -x -C "$PGROOT"
docker rm -v "$CID_TEMP" >/dev/null
CID_TEMP=""

for binario in "$PGROOT"/usr/local/bin/*; do
  [[ -f $binario && ! -L $binario ]] || continue
  [[ $(head -c 4 -- "$binario" | od -An -tx1 | tr -d ' \n') == 7f454c46 ]] || continue
  nome=${binario##*/}
  mv "$binario" "$binario.real"
  cat >"$binario" <<EOF
#!/bin/sh
exec /lab/pgroot/lib/ld-musl-x86_64.so.1 --library-path /lab/pgroot/lib:/lab/pgroot/usr/lib:/lab/pgroot/usr/local/lib /lab/pgroot/usr/local/bin/$nome.real "\$@"
EOF
  chmod 0755 "$binario"
done

cp -a "$RAIZ_REPO/manutencao/." "$RAIZ_HOST/opt/frequenciapp/manutencao/"
cat >"$RAIZ_HOST/opt/frequenciapp/compose.yml" <<'YAML'
services:
  app:
    image: exemplo/frequenciapp:local
    environment:
      MIGRAR_NA_PARTIDA: "false"
  db:
    image: postgres:17-alpine
    network_mode: none
    environment:
      POSTGRES_DB: frequencia
      POSTGRES_USER: frequencia
    volumes:
      - dados:/var/lib/postgresql/data
volumes:
  dados:
YAML
printf 'services: {}\n' >"$RAIZ_HOST/opt/frequenciapp/compose.servidor.yml"
printf 'services: {}\n' >"$RAIZ_HOST/opt/frequenciapp/compose.servidor-nginx.yml"
chmod 644 "$RAIZ_HOST/opt/frequenciapp/compose.yml" \
  "$RAIZ_HOST/opt/frequenciapp/compose.servidor.yml" \
  "$RAIZ_HOST/opt/frequenciapp/compose.servidor-nginx.yml"

cat >"$RAIZ_HOST/etc/frequenciapp/app.env" <<'ENV'
POSTGRES_DB=frequencia
POSTGRES_USER=frequencia
POSTGRES_PASSWORD=sintetica
MIGRAR_NA_PARTIDA=false
ENV
age-keygen -o "$RAIZ_HOST/etc/frequenciapp/age.txt" >/dev/null 2>&1
age-keygen -y "$RAIZ_HOST/etc/frequenciapp/age.txt" >"$RAIZ_HOST/etc/frequenciapp/age-destinatarios.txt"
printf '[destino]\ntype = local\n' >"$RAIZ_HOST/etc/frequenciapp/rclone.conf"
chmod 600 "$RAIZ_HOST/etc/frequenciapp/app.env" \
  "$RAIZ_HOST/etc/frequenciapp/age.txt" \
  "$RAIZ_HOST/etc/frequenciapp/age-destinatarios.txt" \
  "$RAIZ_HOST/etc/frequenciapp/rclone.conf"
destinatarios_sha=$(sha256sum "$RAIZ_HOST/etc/frequenciapp/age-destinatarios.txt" | cut -d' ' -f1)
cat >"$RAIZ_HOST/etc/frequenciapp/ops.env" <<ENV
PROXY_TIPO=nginx
COMPOSE_PROJECT_NAME=$PROJ
COMPOSE_ARQUIVOS=compose.yml:compose.servidor.yml:compose.servidor-nginx.yml
SERVIDOR_USUARIO=root
BACKUP_BANCO_DIR=$RAIZ_NS/var/backups/frequenciapp/banco
SERVIDOR_LOCK_DIR=$RAIZ_NS/var/lock/frequenciapp
ESTADO_DIR=$RAIZ_NS/var/lib/frequenciapp
BACKUP_CRIPTOGRAFIA=age
BACKUP_AGE_DESTINATARIOS=$RAIZ_NS/etc/frequenciapp/age-destinatarios.txt
BACKUP_AGE_DESTINATARIOS_SHA256=$destinatarios_sha
BACKUP_REMOTO=destino:$RAIZ_NS/remoto/banco
BACKUP_RCLONE_CONFIG=$RAIZ_NS/etc/frequenciapp/rclone.conf
BACKUP_EXIGIR_REMOTO=true
BACKUP_HABILITADO=true
BACKUP_PLANILHAS_HABILITADO=true
AGENDA_HABILITADA=true
AGENDA_HORARIO='* * * * *'
BACKUP_HORARIO='* * * * *'
BACKUP_PLANILHAS_HORARIO='* * * * *'
ATUALIZAR_HORARIO='* * * * *'
CERTBOT_RENOVAR_HORARIO='* * * * *'
MANUTENCAO_USUARIO_RESTAURACAO=qa_restaurador
ATUALIZAR_HABILITADO=false
ATUALIZAR_MODO=main
ATUALIZAR_REF=origin/main
ATUALIZAR_PERMITIR_MIGRACOES=false
ATUALIZAR_APROVAR_MIGRACOES_AUTOMATICAMENTE=false
APP_IMAGEM_REPOSITORIO=ghcr.io/escola/frequenciapp
TZ_APP=UTC
ENV
chmod 600 "$RAIZ_HOST/etc/frequenciapp/ops.env"

for par in "agenda.sh:agenda" "backup-planilhas.sh:planilhas" "renovar-certificado.sh:certificado"; do
  arquivo=${par%%:*}
  marca=${par##*:}
  cat >"$RAIZ_HOST/opt/frequenciapp/scripts/servidor/$arquivo" <<EOF
#!/bin/sh
printf 'cron-par:$marca:0\\n'
EOF
  chmod 755 "$RAIZ_HOST/opt/frequenciapp/scripts/servidor/$arquivo"
done
cp "$RAIZ_REPO/scripts/servidor/ambiente-seguro.mjs" \
  "$RAIZ_HOST/opt/frequenciapp/scripts/servidor/ambiente-seguro.mjs"
chmod 644 "$RAIZ_HOST/opt/frequenciapp/scripts/servidor/ambiente-seguro.mjs"
install -m 755 "$RAIZ_REPO/scripts/servidor/backup-banco.sh" \
  "$RAIZ_HOST/opt/frequenciapp/scripts/servidor/backup-banco.sh"

docker compose --project-name "$PROJ" --project-directory "$RAIZ_HOST/opt/frequenciapp" \
  --env-file "$RAIZ_HOST/etc/frequenciapp/app.env" \
  --env-file "$RAIZ_HOST/etc/frequenciapp/ops.env" \
  -f "$RAIZ_HOST/opt/frequenciapp/compose.yml" \
  -f "$RAIZ_HOST/opt/frequenciapp/compose.servidor.yml" \
  -f "$RAIZ_HOST/opt/frequenciapp/compose.servidor-nginx.yml" \
  config --format json >"$RAIZ_HOST/compose-renderizado.json"
chmod 644 "$RAIZ_HOST/compose-renderizado.json"
jq -e --arg proj "$PROJ" '
  .name == $proj and
  .services.app.environment.MIGRAR_NA_PARTIDA == "false" and
  ([.services[] | (.ports // [])[]] | length) == 0 and
  .services.db.environment.POSTGRES_DB == "frequencia" and
  .services.db.environment.POSTGRES_USER == "frequencia"
' "$RAIZ_HOST/compose-renderizado.json" >/dev/null ||
  falhar 'Compose renderizado divergente.'

git -C "$RAIZ_HOST/opt/frequenciapp" init -q
git -C "$RAIZ_HOST/opt/frequenciapp" add manutencao
git -C "$RAIZ_HOST/opt/frequenciapp" -c user.name=Ensaio \
  -c user.email=ensaio@example.invalid -c commit.gpgsign=false \
  commit -qm 'test: fonte sintetica do executor'
COMMIT=$(git -C "$RAIZ_HOST/opt/frequenciapp" rev-parse HEAD)
printf '{}\n' >"$RAIZ_HOST/instalador.json"
chmod 600 "$RAIZ_HOST/instalador.json"

cat >"$ETC_LAB/passwd" <<EOF
root:x:0:0:root:$RAIZ_NS:/bin/bash
EOF
cat >"$ETC_LAB/group" <<'EOF'
root:x:0:
crontab:x:0:
EOF
cat >"$ETC_LAB/nsswitch.conf" <<'EOF'
passwd: files
group: files
shadow: files
EOF
cat >"$ETC_LAB/pam-cron" <<'EOF'
auth optional pam_permit.so
account optional pam_permit.so
password optional pam_permit.so
session optional pam_permit.so
EOF
chmod 644 "$ETC_LAB/passwd" "$ETC_LAB/group" \
  "$ETC_LAB/nsswitch.conf" "$ETC_LAB/pam-cron"

"$CC_BIN" -shared -fPIC -O2 -Wall -Wextra -Werror \
  -o "$BASE/libsetgroups.so" \
  "$RAIZ_REPO/tests/servidor/manutencao/cron-grupo-unico.c"
printf '/opt/tools/libsetgroups.so\n' >"$BASE/ld-so.preload"
chmod 644 "$BASE/libsetgroups.so" "$BASE/ld-so.preload"

cat >"$BIN_LOCAL/node" <<EOF
#!/bin/sh
exec /opt/tools/$NODE_NAME "\$@"
EOF
for ferramenta in age age-keygen rclone jq; do
  cat >"$BIN_LOCAL/$ferramenta" <<EOF
#!/bin/sh
exec /opt/tools/$ferramenta "\$@"
EOF
done
cat >"$BIN_LOCAL/awk" <<EOF
#!/bin/sh
exec "$AWK_REAL" "\$@"
EOF
cat >"$BIN_LOCAL/docker" <<'DOCKER'
#!/bin/bash
set -Eeuo pipefail
# shellcheck source=/dev/null
. /opt/tools/fake-docker.env

executar_no_container() {
  local envs=() item
  while (( $# > 0 )); do
    case "$1" in
      -i | --interactive | -T | --no-TTY)
        shift
        ;;
      --env | -e)
        [ $# -ge 2 ] || exit 1
        envs+=("$2")
        shift 2
        ;;
      --env=*)
        envs+=("${1#--env=}")
        shift
        ;;
      -*)
        shift
        ;;
      *)
        shift
        break
        ;;
    esac
  done
  for item in "${envs[@]}"; do
    export "$item"
  done
  if [[ "${1:-}" == env ]]; then
    shift
    while (( $# > 0 )); do
      case "$1" in
        -u)
          [ $# -ge 2 ] || exit 1
          unset "$2" || true
          shift 2
          ;;
        --unset=*)
          unset "${1#--unset=}"
          shift
          ;;
        *)
          break
          ;;
      esac
    done
  fi
  [ $# -gt 0 ] || exit 1
  export PATH="$PGROOT/usr/local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
  export PGHOST="${PGHOST:-/var/run/postgresql}"
  export PGPORT="${PGPORT:-5432}"
  exec "$@"
}

case "${1:-}" in
  compose)
    shift
    while (( $# > 0 )); do
      case "$1" in
        --project-name | --project-directory | --env-file | --profile | -f)
          shift 2
          ;;
        -*)
          shift
          ;;
        *)
          break
          ;;
      esac
    done
    sub="${1:-}"
    [ $# -eq 0 ] || shift
    case "$sub" in
      config)
        if [[ " $* " == *" --hash "* ]]; then
          printf '%s\n' "$FAKE_HASH"
        else
          cat "$RAIZ/compose-renderizado.json"
        fi
        ;;
      ps)
        printf '%s\n' "$FAKE_CID"
        ;;
      exec)
        executar_no_container "$@"
        ;;
      *)
        exit 1
        ;;
    esac
    ;;
  exec)
    shift
    executar_no_container "$@"
    ;;
  inspect)
    printf '%s|%s|%s|%s|true\n' "$FAKE_HASH" "$PROJ" "db" "$FAKE_CID"
    ;;
  run)
    shift
    args=()
    while (( $# > 0 )); do
      if [[ $1 == "--user" && ${2:-} == "0:0" ]]; then
        args+=("--user" "$HOST_UID:$HOST_GID")
        shift 2
      else
        args+=("$1")
        shift
      fi
    done
    exec /usr/bin/docker run "${args[@]}"
    ;;
  *)
    exec /usr/bin/docker "$@"
    ;;
esac
DOCKER
chmod 755 "$BIN_LOCAL/node" "$BIN_LOCAL/age" "$BIN_LOCAL/age-keygen" \
  "$BIN_LOCAL/rclone" "$BIN_LOCAL/jq" "$BIN_LOCAL/awk" "$BIN_LOCAL/docker"
cat >"$RAIZ_HOST/docker-fake.env" <<EOF
PGROOT=/lab/pgroot
RAIZ=$RAIZ_NS
PROJ=$PROJ
FAKE_HASH=$FAKE_HASH
FAKE_CID=$FAKE_CID
HOST_UID=$HOST_UID
HOST_GID=$HOST_GID
EOF
chmod 644 "$RAIZ_HOST/docker-fake.env"

docker run -d --name "$PGNAME" --network none -v "$PGSOCK:/var/run/postgresql" \
  -e POSTGRES_DB=frequencia -e POSTGRES_USER=frequencia -e POSTGRES_PASSWORD=sintetica \
  postgres:17-alpine >/dev/null
for _ in $(seq 1 60); do
  if docker logs "$PGNAME" 2>&1 |
    grep -F 'PostgreSQL init process complete; ready for start up.' >/dev/null; then
    break
  fi
  sleep 1
done
docker logs "$PGNAME" 2>&1 |
  grep -F 'PostgreSQL init process complete; ready for start up.' >/dev/null ||
  falhar 'A inicialização do PostgreSQL 17 não terminou.'
for _ in $(seq 1 30); do
  if docker exec "$PGNAME" pg_isready -U frequencia -d frequencia >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker exec "$PGNAME" pg_isready -U frequencia -d frequencia >/dev/null 2>&1 ||
  falhar 'PostgreSQL 17 não ficou pronto.'
docker exec "$PGNAME" chmod 0777 /var/run/postgresql/.s.PGSQL.5432
docker exec -i "$PGNAME" psql -U frequencia -d frequencia -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
CREATE ROLE qa_restaurador LOGIN CREATEDB;
REVOKE CONNECT ON DATABASE frequencia FROM PUBLIC;
CREATE TABLE qa_alunos (id integer PRIMARY KEY, nome text NOT NULL);
INSERT INTO qa_alunos VALUES (1, 'QA Ana'), (2, 'QA Bruno');
CREATE TABLE qa_historico (id integer PRIMARY KEY, evento text NOT NULL);
INSERT INTO qa_historico VALUES (1, 'origem');
SQL

snapshot_origem() {
  docker exec "$PGNAME" psql -U frequencia -d frequencia -v ON_ERROR_STOP=1 -Atc \
    "SELECT jsonb_build_object(
      'dados', (SELECT jsonb_agg(jsonb_build_array(id, nome) ORDER BY id) FROM qa_alunos),
      'historico', (SELECT jsonb_agg(jsonb_build_array(id, evento) ORDER BY id) FROM qa_historico),
      'tabelas', (SELECT jsonb_agg(tablename ORDER BY tablename) FROM pg_tables WHERE schemaname = 'public'),
      'banco', (SELECT jsonb_build_object('oid', oid::text, 'dono', datdba::text, 'encoding', pg_encoding_to_char(encoding), 'colacao', datcollate, 'ctypes', datctype) FROM pg_database WHERE datname = 'frequencia'),
      'sistema', (SELECT system_identifier::text FROM pg_control_system()),
      'pgdata', current_setting('data_directory')
    )::text"
}
pgdata_meta() {
  docker exec "$PGNAME" sh -c \
    'printf "%s|%s\n" "$PGDATA" "$(stat -c "%d:%i:%u:%g:%a" "$PGDATA")"'
}
origem_antes=$(snapshot_origem)
pgdata_antes=$(pgdata_meta)

BWRAP_COMUM=(
  --unshare-user --uid 0 --gid 0
  --unshare-pid --unshare-net --unshare-uts --unshare-ipc
  --clearenv
  --tmpfs /
  --ro-bind /usr /usr
  --symlink usr/bin /bin
  --symlink usr/sbin /sbin
  --symlink usr/lib /lib
  --symlink usr/lib64 /lib64
  --proc /proc --dev /dev
  --dir /dev/shm --tmpfs /dev/shm
  --dir /src --ro-bind "$RAIZ_REPO" /src
  --dir /opt --dir /opt/tools
  --ro-bind "$NODE_REAL" "/opt/tools/$NODE_NAME"
  --ro-bind "$AGE_REAL" /opt/tools/age
  --ro-bind "$AGE_KEYGEN_REAL" /opt/tools/age-keygen
  --ro-bind "$RCLONE_REAL" /opt/tools/rclone
  --ro-bind "$JQ_REAL" /opt/tools/jq
  --ro-bind "$RAIZ_HOST/docker-fake.env" /opt/tools/fake-docker.env
  --ro-bind "$BIN_LOCAL" /usr/local/bin
  --dir /lab
  --bind "$LAB" /lab
  --setenv PATH /usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
  --setenv LC_ALL C
  --setenv TZ UTC
)

BWRAP_BUILD=(
  "${BWRAP_COMUM[@]}"
  --ro-bind /etc /etc
  --dir /var
  --dir /var/tmp
  --bind /var/tmp /var/tmp
  --tmpfs /tmp
  --dir /var/run
  --dir /var/run/postgresql
  --bind "$(readlink -f /var/run/docker.sock)" /var/run/docker.sock
  --bind "$PGSOCK" /var/run/postgresql
  --setenv HOME "$BUILD_TMP"
  --setenv TMPDIR "$BUILD_TMP"
  --setenv INSTALADOR_RAIZ "$RAIZ_NS"
  --setenv INSTALADOR_NODE /usr/local/bin/node
  --setenv COMPOSE_PROJECT_NAME "$PROJ"
)

if ! bwrap "${BWRAP_BUILD[@]}" /bin/bash /src/instalar.sh executor \
  --config "$RAIZ_NS/instalador.json" --modo-teste --sim --json --ref "$COMMIT" \
  >"$BASE/executor.json"; then
  cat "$BASE/executor.json" >&2 || true
  falhar 'O instalador não publicou o par no laboratório.'
fi
if ! jq -e --arg commit "$COMMIT" '
  .ok == true and .etapas[0].detalhes.revisao == $commit and
  .etapas[0].detalhes.cronIntacto == true and .etapas[0].detalhes.simulado == false
' "$BASE/executor.json" >/dev/null; then
  cat "$BASE/executor.json" >&2
  falhar 'O executor não publicou a revisão e o par esperados.'
fi

BWRAP_LAB=(
  "${BWRAP_COMUM[@]}"
  --tmpfs /etc
  --dir /etc/pam.d
  --dir /etc/cron.d
  --ro-bind "$BASE/ld-so.preload" /etc/ld.so.preload
  --ro-bind "$ETC_LAB/passwd" /etc/passwd
  --ro-bind "$ETC_LAB/group" /etc/group
  --ro-bind "$ETC_LAB/nsswitch.conf" /etc/nsswitch.conf
  --ro-bind "$ETC_LAB/pam-cron" /etc/pam.d/cron
  --ro-bind "$BASE/libsetgroups.so" /opt/tools/libsetgroups.so
  --tmpfs /run
  --dir /run/postgresql
  --bind "$PGSOCK" /run/postgresql
  --dir /var
  --dir /var/spool
  --dir /var/spool/cron
  --tmpfs /var/spool/cron
  --symlink /run /var/run
  --tmpfs /tmp
  --setenv HOME "$RAIZ_NS"
  --setenv TMPDIR /tmp
  --setenv CRON_FUSO_SISTEMA UTC
  --setenv COMPOSE_PROJECT_NAME "$PROJ"
)

if ! bwrap "${BWRAP_LAB[@]}" /usr/local/bin/node \
  /src/tests/servidor/manutencao/cron-par-agendar.mjs "$RAIZ_NS" \
  >"$BASE/agenda.json"; then
  cat "$BASE/agenda.json" >&2 || true
  falhar 'O agendador não gerou a agenda par-ativo.'
fi
if ! jq -e '
  .estado == "concluida" and .detalhes.estagio == "par-ativo" and
  .detalhes.backup == "executor" and .detalhes.atualizacoes == false and
  .detalhes.certificado == true
' "$BASE/agenda.json" >/dev/null; then
  cat "$BASE/agenda.json" >&2
  falhar 'A agenda par-ativo divergiu do contrato.'
fi

bwrap "${BWRAP_LAB[@]}" /bin/bash \
  /src/tests/servidor/manutencao/cron-par-laboratorio.sh "$RAIZ_NS" postgres ||
  falhar 'O despacho real do cron ou a recuperação remota falhou.'

backup_dir="$RAIZ_HOST/var/backups/frequenciapp/banco"
log="$RAIZ_HOST/var/log/frequenciapp-backup.log"
sucesso='^Conjunto frequenciapp-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8} criado e cópia remota conferida\.$'
[[ $(grep -Ec -- "$sucesso" "$log") == 1 ]] ||
  falhar 'O cron não produziu um único backup confirmado.'
conjunto=$(awk '/^Conjunto / { print $2 }' "$log")
membro=$(jq -er '.membros[0].nome' "$backup_dir/$conjunto.json") ||
  falhar 'O manifesto local do conjunto não foi encontrado.'
[[ -z $(find "$backup_dir" -maxdepth 1 -name '*.dump.*' -print -quit) ]] ||
  falhar 'O dump local permaneceu depois da recuperação remota.'
[[ -f "$backup_dir/$conjunto.json" ]] ||
  falhar 'O manifesto local de origem foi removido.'
remoto="$RAIZ_HOST/remoto/banco"
[[ -f "$remoto/$conjunto.json" && -f "$remoto/$membro" && -f "$remoto/$membro.sha256" ]] ||
  falhar 'A cópia rclone local está incompleta.'
[[ $(find "$remoto" -maxdepth 1 -type f | wc -l) == 3 ]] ||
  falhar 'A cópia rclone local contém arquivos inesperados.'
confirmacoes="$RAIZ_HOST/var/lib/frequenciapp-manutencao/conjuntos"
[[ -f "$confirmacoes/$conjunto.origem.json" && -f "$confirmacoes/$conjunto.confirmacao.json" ]] ||
  falhar 'O histórico local do conjunto está incompleto.'
[[ $(find "$confirmacoes" -maxdepth 1 -type f | wc -l) == 2 ]] ||
  falhar 'O histórico local registra mais de um conjunto.'
for par in "agenda.log:cron-par:agenda:0" \
  "backup-planilhas.log:cron-par:planilhas:0" \
  "certificado.log:cron-par:certificado:0"; do
  arquivo=${par%%:*}
  esperado=${par#*:}
  [[ $(grep -Fxc -- "$esperado" "$RAIZ_HOST/var/log/frequenciapp/$arquivo") == 1 ]] ||
    falhar "A sentinela $arquivo não foi despachada exatamente uma vez."
done

origem_depois=$(snapshot_origem)
pgdata_depois=$(pgdata_meta)
[[ $origem_antes == "$origem_depois" ]] ||
  falhar 'O banco de origem ou seu histórico mudou durante o ensaio.'
[[ $pgdata_antes == "$pgdata_depois" ]] ||
  falhar 'O diretório PGDATA da origem mudou durante o ensaio.'
scratch=$(docker exec "$PGNAME" psql -U frequencia -d frequencia -Atc \
  "SELECT datname FROM pg_database WHERE datname LIKE 'frequencia-restore-%' ORDER BY oid DESC LIMIT 1")
[[ $scratch =~ ^frequencia-restore-[0-9a-f]{8}$ ]] ||
  falhar 'O banco scratch da restauração não foi encontrado.'
[[ $(docker exec "$PGNAME" psql -U frequencia -d frequencia -Atc \
  "SELECT count(*) FROM pg_database WHERE datname LIKE 'frequencia-restore-%'") == 1 ]] ||
  falhar 'Há mais de um banco scratch no ensaio.'
recuperado=$(docker exec "$PGNAME" psql -U frequencia -d "$scratch" -Atc \
  "SELECT jsonb_build_object(
    'alunos', (SELECT jsonb_agg(jsonb_build_array(id, nome) ORDER BY id) FROM qa_alunos),
    'historico', (SELECT jsonb_agg(jsonb_build_array(id, evento) ORDER BY id) FROM qa_historico)
  )::text")
esperado='{"alunos": [[1, "QA Ana"], [2, "QA Bruno"]], "historico": [[1, "origem"]]}'
[[ $recuperado == "$esperado" ]] ||
  falhar 'Os dados recuperados do banco scratch divergem da origem.'
jq -e --arg proj "$PROJ" '
  .name == $proj and
  .services.app.environment.MIGRAR_NA_PARTIDA == "false" and
  ([.services[] | (.ports // [])[]] | length) == 0
' "$RAIZ_HOST/compose-renderizado.json" >/dev/null ||
  falhar 'O alvo efetivo do ensaio permite migração ou portas.'

printf '%s\n' '== Agenda final com atualizador desligado e disparo real do cron =='
rm -f -- "$RAIZ_HOST/var/log/frequenciapp-backup.log" \
  "$RAIZ_HOST/var/log/frequenciapp-atualizar.log" \
  "$RAIZ_HOST/var/log/frequenciapp/agenda.log" \
  "$RAIZ_HOST/var/log/frequenciapp/backup-planilhas.log" \
  "$RAIZ_HOST/var/log/frequenciapp/certificado.log" \
  "$RAIZ_HOST/daemon-cron.log"
rm -rf -- "$RAIZ_HOST/var/backups/frequenciapp/banco"/* \
  "$RAIZ_HOST/remoto/banco"/* \
  "$RAIZ_HOST/var/lib/frequenciapp-manutencao/conjuntos"/*
if ! bwrap "${BWRAP_LAB[@]}" /usr/local/bin/node \
  /src/tests/servidor/manutencao/cron-par-agendar.mjs "$RAIZ_NS" final \
  >"$BASE/agenda-final.json"; then
  cat "$BASE/agenda-final.json" >&2 || true
  falhar 'O agendador não gerou a agenda final.'
fi
if ! jq -e '
  .estado == "concluida" and .detalhes.estagio == "final" and
  .detalhes.backup == "executor" and .detalhes.atualizacoes == true
' "$BASE/agenda-final.json" >/dev/null; then
  cat "$BASE/agenda-final.json" >&2
  falhar 'A agenda final divergiu do contrato.'
fi
grep -Eq 'atualizar automatico >>".*/var/log/frequenciapp-atualizar\.log" 2>&1$' \
  "$RAIZ_HOST/etc/cron.d/frequenciapp" ||
  falhar 'A agenda final não contém a linha do atualizador automático.'
bwrap "${BWRAP_LAB[@]}" /bin/bash \
  /src/tests/servidor/manutencao/cron-par-laboratorio.sh "$RAIZ_NS" final ||
  falhar 'O disparo real do cron final falhou.'

printf '%s\n' '== Agenda final com raiz / e custódia da instalação =='
RAIZ_ROOT="$BASE/raiz-root"
mkdir -p "$RAIZ_ROOT"
cp -a "$RAIZ_HOST/etc" "$RAIZ_HOST/opt" "$RAIZ_HOST/var" "$RAIZ_ROOT/"
chmod 755 "$RAIZ_ROOT/etc/cron.d"
chmod 775 "$RAIZ_ROOT/var/log"
for arquivo in "$RAIZ_ROOT/etc/frequenciapp/app.env" \
  "$RAIZ_ROOT/etc/frequenciapp/ops.env" \
  "$RAIZ_ROOT/opt/frequenciapp-executor/atual/manutencao.json"; do
  [[ -f $arquivo ]] || falhar "Arquivo da fixture de raiz ausente: $arquivo"
  sed -i "s|$RAIZ_NS||g" "$arquivo"
done
cfg_real=$(readlink -f "$RAIZ_ROOT/opt/frequenciapp-executor/atual/manutencao.json")
cfg_sha=$(sha256sum "$cfg_real" | cut -d' ' -f1)
manifesto_real=$(dirname "$cfg_real")/manifesto.json
tmp_manifesto=$(mktemp "$BASE/manifesto.XXXXXXXX")
jq --arg sha "$cfg_sha" '.config.sha256 = $sha' "$manifesto_real" >"$tmp_manifesto"
chmod 600 "$tmp_manifesto"
mv "$tmp_manifesto" "$manifesto_real"

BWRAP_RAIZ=(
  "${BWRAP_COMUM[@]}"
  --dir /etc
  --dir /etc/cron.d
  --dir /etc/logrotate.d
  --dir /etc/frequenciapp
  --bind "$RAIZ_ROOT/etc/frequenciapp" /etc/frequenciapp
  --bind "$RAIZ_ROOT/etc/cron.d" /etc/cron.d
  --bind "$RAIZ_ROOT/etc/logrotate.d" /etc/logrotate.d
  --dir /var
  --dir /var/log
  --dir /var/lib
  --dir /var/backups
  --dir /var/lock
  --bind "$RAIZ_ROOT/var/log" /var/log
  --bind "$RAIZ_ROOT/var/lib/frequenciapp" /var/lib/frequenciapp
  --bind "$RAIZ_ROOT/var/lib/frequenciapp-manutencao" /var/lib/frequenciapp-manutencao
  --bind "$RAIZ_ROOT/var/backups/frequenciapp" /var/backups/frequenciapp
  --bind "$RAIZ_ROOT/var/lock/frequenciapp" /var/lock/frequenciapp
  --dir /opt/frequenciapp
  --dir /opt/frequenciapp-executor
  --bind "$RAIZ_ROOT/opt/frequenciapp" /opt/frequenciapp
  --bind "$RAIZ_ROOT/opt/frequenciapp-executor" /opt/frequenciapp-executor
  --tmpfs /tmp
  --setenv HOME /tmp
  --setenv TMPDIR /tmp
  --setenv FREQUENCIAPP_ENSAIO_RAIZ 1
  --setenv COMPOSE_PROJECT_NAME "$PROJ"
)
if ! bwrap "${BWRAP_RAIZ[@]}" /usr/local/bin/node \
  /src/tests/servidor/manutencao/cron-raiz.mjs >"$BASE/agenda-raiz.json"; then
  cat "$BASE/agenda-raiz.json" >&2 || true
  falhar 'O agendador não publicou a agenda final na raiz /.'
fi
if ! jq -e '
  .preflight == "ok" and .resultado.estado == "concluida" and
  .resultado.detalhes.estagio == "final" and .resultado.detalhes.backup == "executor" and
  .resultado.detalhes.atualizacoes == true
' "$BASE/agenda-raiz.json" >/dev/null; then
  cat "$BASE/agenda-raiz.json" >&2
  falhar 'A agenda final na raiz / divergiu do contrato.'
fi
grep -Eq 'atualizar automatico >>".*/var/log/frequenciapp-atualizar\.log" 2>&1$' \
  "$RAIZ_ROOT/etc/cron.d/frequenciapp" ||
  falhar 'A agenda final na raiz / não contém a linha do atualizador automático.'
chmod 777 "$RAIZ_ROOT/var/log"
if bwrap "${BWRAP_RAIZ[@]}" /usr/local/bin/node \
  /src/tests/servidor/manutencao/cron-raiz.mjs >"$BASE/agenda-raiz-recusa.txt" 2>&1; then
  falhar 'A raiz / aceitou diretório de log com escrita coletiva.'
fi
grep -Eq 'diretório do agendador não pertence à autoridade' "$BASE/agenda-raiz-recusa.txt" ||
  falhar 'A recusa da raiz / não apontou a custódia do diretório de log.'

printf '%s\n' 'Ensaio do cron par-ativo e final com instalador, backup único e recuperação remota concluído.'
