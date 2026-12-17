#!/usr/bin/env bash
# Ensina a geração de config, o build pinado e a publicação atômica do executor pelo instalador.
set -Eeuo pipefail

RAIZ=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
for ferramenta in docker git jq node age age-keygen rclone sha256sum flock; do
  command -v "$ferramenta" >/dev/null 2>&1 || {
    printf 'ERRO: ferramenta ausente: %s\n' "$ferramenta" >&2
    exit 2
  }
done
docker compose version >/dev/null 2>&1 || {
  printf 'ERRO: Docker Compose não está disponível.\n' >&2
  exit 2
}

TMP=$(mktemp -d "${TMPDIR:-${RUNNER_TEMP:-/tmp}}/frequenciapp-instalador-par.XXXXXXXX")
PROJ="frequenciapp-instalador-par-$(date -u +%H%M%S)-$$"
APP="$TMP/opt/frequenciapp"
CONFIG="$TMP/etc/frequenciapp"
ESTADO="$TMP/var/lib/frequenciapp"
BACKUP="$TMP/var/backups/frequenciapp/banco"
LOCK="$TMP/var/lock/frequenciapp"
CRON="$TMP/etc/cron.d/frequenciapp"
export INSTALADOR_RAIZ="$TMP"
export INSTALADOR_LOCK_DIR="$TMP/run/instalador"
INSTALADOR_NODE=$(command -v node)
export INSTALADOR_NODE
COMPOSE=(docker compose --project-name "$PROJ" --project-directory "$APP"
  --env-file "$CONFIG/app.env" --env-file "$CONFIG/ops.env"
  -f "$APP/compose.yml" -f "$APP/compose.servidor.yml" -f "$APP/compose.servidor-caddy.yml")
limpar() {
  status=$?
  set +e
  "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1
  rm -rf "$TMP"
  exit "$status"
}
trap limpar EXIT INT TERM

falhar() {
  printf 'FALHA: %s\n' "$1" >&2
  exit 1
}

mkdir -p "$APP/manutencao" "$CONFIG" "$ESTADO" "$BACKUP" "$LOCK" \
  "$TMP/var/log/frequenciapp" "$TMP/etc/cron.d" "$TMP/etc/logrotate.d" "$TMP/remoto/banco"
chmod 700 "$CONFIG" "$ESTADO" "$BACKUP" "$LOCK" "$TMP/remoto/banco"
cp -a "$RAIZ/manutencao/." "$APP/manutencao/"
cat >"$APP/compose.yml" <<'YAML'
services:
  db:
    image: postgres:17-alpine
    network_mode: none
    volumes:
      - pgdata:/var/lib/postgresql/data
    environment:
      POSTGRES_DB: frequencia
      POSTGRES_USER: frequencia
      POSTGRES_PASSWORD: frequencia
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U frequencia -d frequencia"]
      interval: 1s
      timeout: 3s
      retries: 30
volumes:
  pgdata:
YAML
printf 'services: {}\n' >"$APP/compose.servidor.yml"
printf 'services: {}\n' >"$APP/compose.servidor-caddy.yml"
cat >"$CONFIG/app.env" <<'ENV'
POSTGRES_DB=frequencia
POSTGRES_USER=frequencia
POSTGRES_PASSWORD=frequencia
ENV
chmod 600 "$CONFIG/app.env"
age-keygen -o "$CONFIG/age.txt" >/dev/null 2>&1
chmod 600 "$CONFIG/age.txt"
age-keygen -y "$CONFIG/age.txt" >"$CONFIG/age-destinatarios.txt"
chmod 600 "$CONFIG/age-destinatarios.txt"
printf '[destino]\ntype = local\n' >"$CONFIG/rclone.conf"
chmod 600 "$CONFIG/rclone.conf"
cat >"$CONFIG/ops.env" <<ENV
PROXY_TIPO=caddy
COMPOSE_PROJECT_NAME=$PROJ
BACKUP_BANCO_DIR=$BACKUP
SERVIDOR_LOCK_DIR=$LOCK
BACKUP_CRIPTOGRAFIA=age
BACKUP_AGE_DESTINATARIOS=$CONFIG/age-destinatarios.txt
BACKUP_AGE_DESTINATARIOS_SHA256=$(sha256sum "$CONFIG/age-destinatarios.txt" | cut -d' ' -f1)
BACKUP_REMOTO=destino:$TMP/remoto/banco
BACKUP_RCLONE_CONFIG=$CONFIG/rclone.conf
BACKUP_EXIGIR_REMOTO=true
MANUTENCAO_USUARIO_RESTAURACAO=qa_restaurador
ATUALIZAR_HABILITADO=false
ATUALIZAR_MODO=main
ATUALIZAR_REF=origin/main
ATUALIZAR_PERMITIR_MIGRACOES=false
ATUALIZAR_APROVAR_MIGRACOES_AUTOMATICAMENTE=false
APP_IMAGEM_REPOSITORIO=ghcr.io/escola/frequenciapp
ENV
chmod 600 "$CONFIG/ops.env"
printf '# cron sintetico preservado\n' >"$CRON"
chmod 644 "$CRON"
printf '{}\n' >"$TMP/instalador.json"
chmod 600 "$TMP/instalador.json"
git -C "$APP" init -q
git -C "$APP" add manutencao
git -C "$APP" -c user.name=Ensaio -c user.email=ensaio@example.invalid \
  -c commit.gpgsign=false commit -qm 'test: fonte sintetica do executor'
COMMIT=$(git -C "$APP" rev-parse HEAD)

printf '%s\n' '== Subindo PostgreSQL 17 e preparando o banco =='
"${COMPOSE[@]}" up -d --wait
"${COMPOSE[@]}" exec -T db psql -U frequencia -d frequencia -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
CREATE ROLE qa_restaurador LOGIN CREATEDB;
REVOKE CONNECT ON DATABASE frequencia FROM PUBLIC;
CREATE TABLE qa_alunos (id integer PRIMARY KEY, nome text NOT NULL);
INSERT INTO qa_alunos VALUES (1, 'QA Ana'), (2, 'QA Bruno');
SQL

printf '%s\n' '== Compilando e publicando o par pelo instalador =='
bash "$RAIZ/instalar.sh" executor \
  --config "$TMP/instalador.json" --modo-teste --sim --json --ref "$COMMIT" \
  --habilitar-atualizacoes --canal-atualizacao main --permitir-instavel \
  --ref-atualizacao origin/main >"$TMP/executor.json"
jq -e --arg commit "$COMMIT" '
  .ok == true and .etapas[0].detalhes.revisao == $commit and
  .etapas[0].detalhes.cronIntacto == true and .etapas[0].detalhes.simulado == false
' "$TMP/executor.json" >/dev/null || falhar 'executor não publicou o par com revisão e cron intactos'
[ "$(cat "$CRON")" = '# cron sintetico preservado' ] || falhar 'executor alterou o cron'
ATUAL=$(readlink -f "$TMP/opt/frequenciapp-executor/atual")
[ -x "$ATUAL/frequenciapp-manutencao" ] || falhar 'binário ativo não é executável'
[ "$(stat -c %a "$ATUAL/manutencao.json")" = 600 ] || falhar 'configuração do par não tem modo 600'
[ "$(sha256sum "$ATUAL/frequenciapp-manutencao" | cut -d' ' -f1)" = "$(jq -r .binario.sha256 "$ATUAL/manifesto.json")" ] ||
  falhar 'hash do binário diverge do manifesto'
[ "$(sha256sum "$ATUAL/manutencao.json" | cut -d' ' -f1)" = "$(jq -r .config.sha256 "$ATUAL/manifesto.json")" ] ||
  falhar 'hash da configuração diverge do manifesto'
jq -e '.esquema == 1 and .atualizacao.habilitada == true and .atualizacao.canal == "main" and .cifra.tipo == "age"' \
  "$ATUAL/manutencao.json" >/dev/null || falhar 'configuração gerada divergente'
"$ATUAL/frequenciapp-manutencao" versao --json |
  jq -e --arg commit "$COMMIT" '.ok == true and .dados.revisao == $commit and (.dados.comandos | index("backup")) != null' >/dev/null ||
  falhar 'revisão ou comandos do binário ativo divergentes'
"$ATUAL/frequenciapp-manutencao" validar-config --config "$ATUAL/manutencao.json" --json |
  jq -e '.ok == true' >/dev/null || falhar 'validar-config falhou no par instalado'

printf '%s\n' '== Backup local e remoto e restauração da cópia remota =='
"$ATUAL/frequenciapp-manutencao" backup --config "$ATUAL/manutencao.json" --json >"$TMP/backup.json"
jq -e '.ok == true and .dados.remotoConfirmado == true' "$TMP/backup.json" >/dev/null ||
  falhar 'backup do par instalado não confirmou a cópia remota'
CONJUNTO=$(jq -er '.dados.conjunto' "$TMP/backup.json")
"$ATUAL/frequenciapp-manutencao" verificar --conjunto "$CONJUNTO" --remoto \
  --config "$ATUAL/manutencao.json" --json | jq -e '.ok == true' >/dev/null ||
  falhar 'verificação remota falhou'
"$ATUAL/frequenciapp-manutencao" restaurar --conjunto "$CONJUNTO" --origem remoto \
  --identidade "$CONFIG/age.txt" --confirmar --config "$ATUAL/manutencao.json" --json \
  >"$TMP/restore.json"
jq -e '.ok == true and .dados.usuarioRestauracao == "qa_restaurador"' "$TMP/restore.json" >/dev/null ||
  falhar 'restauração remota falhou'
SCRATCH=$(jq -er '.dados.scratch' "$TMP/restore.json")
[ "$("${COMPOSE[@]}" exec -T db psql -U qa_restaurador -d "$SCRATCH" -Atc 'SELECT count(*) FROM qa_alunos')" = 2 ] ||
  falhar 'contagem restaurada diverge'

printf '%s\n' '== Somente configuração preserva versão anterior e é idempotente =='
ANTES=$(readlink -f "$TMP/opt/frequenciapp-executor/atual")
bash "$RAIZ/instalar.sh" executor \
  --config "$TMP/instalador.json" --modo-teste --sim --somente-config --json --ref "$COMMIT" \
  --ref-atualizacao origin/develop >"$TMP/config-only.json"
jq -e '.ok == true and .etapas[0].detalhes.somenteConfig == true' "$TMP/config-only.json" >/dev/null ||
  falhar 'somente configuração falhou'
DEPOIS=$(readlink -f "$TMP/opt/frequenciapp-executor/atual")
[ "$DEPOIS" != "$ANTES" ] || falhar 'somente configuração não publicou nova versão'
[ -d "$ANTES" ] || falhar 'versão anterior foi removida'
jq -e '.atualizacao.referenciaMain == "origin/develop" and .atualizacao.habilitada == true' \
  "$DEPOIS/manutencao.json" >/dev/null || falhar 'referência da configuração não foi atualizada'
[ "$(cat "$CRON")" = '# cron sintetico preservado' ] || falhar 'somente configuração alterou o cron'
bash "$RAIZ/instalar.sh" manutencao \
  --config "$TMP/instalador.json" --modo-teste --sim --somente-config --json --ref "$COMMIT" \
  --ref-atualizacao origin/develop >"$TMP/idempotente.json"
jq -e '.ok == true and .etapas[0].detalhes.semMudancas == true' "$TMP/idempotente.json" >/dev/null ||
  falhar 'repetição de somente configuração não foi idempotente'
[ "$(readlink -f "$TMP/opt/frequenciapp-executor/atual")" = "$DEPOIS" ] ||
  falhar 'repetição trocou a referência ativa'
[ "$(find "$TMP/opt/frequenciapp-executor/versoes" -mindepth 1 -maxdepth 1 -type d | wc -l)" = 2 ] ||
  falhar 'quantidade de versões publicadas diverge'

printf '%s\n' 'Ensaio do instalador do executor concluído.'
