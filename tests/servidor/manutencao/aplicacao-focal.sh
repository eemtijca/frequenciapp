#!/usr/bin/env bash
# Ensina aplicação, rollback, interrupção do executor e recriação sem SQL em laboratório real.
set -Eeuo pipefail
umask 077

falhar() {
  printf 'FALHA: %s\n' "$1" >&2
  exit 1
}

RAIZ_REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
RAIZ_REPO=$(realpath -e "$RAIZ_REPO")
for ferramenta in docker git jq age age-keygen sha256sum realpath stat awk; do
  command -v "$ferramenta" >/dev/null 2>&1 || falhar "ferramenta ausente: $ferramenta"
done
docker compose version >/dev/null 2>&1 || falhar 'Docker Compose não está disponível.'
REAL_DOCKER=$(realpath "$(command -v docker)")

BASE_DIR=$(mktemp -d /var/tmp/frequenciapp-aplicacao-focal.XXXXXXXX)
BASE_DIR=$(realpath -e "$BASE_DIR")
SUF=$(printf '%s' "$BASE_DIR" | sha256sum | cut -c1-12)
REPO="$BASE_DIR/repo"
REMOTO_GIT="$BASE_DIR/remoto.git"
APP_CONTEXT="$BASE_DIR/app-context"
BIN="$BASE_DIR/frequenciapp-manutencao"
IDENTIDADE="$BASE_DIR/age.txt"
PROJETOS=()

limpar() {
  local status=$?
  trap - EXIT INT TERM
  for projeto in "${PROJETOS[@]}"; do
    if [ -f "$BASE_DIR/$projeto/repo/app.env" ]; then
      docker compose --project-name "$projeto-$SUF" \
        --project-directory "$REPO" \
        --env-file "$BASE_DIR/$projeto/repo/app.env" \
        --env-file "$BASE_DIR/$projeto/repo/ops.env" \
        -f "$REPO/compose.yml" down -v --remove-orphans >/dev/null 2>&1 || true
    fi
  done
  for projeto in "${PROJETOS[@]}"; do
    local estado="$BASE_DIR/$projeto/estado"
    for arquivo in "$estado/transacao-atualizacao.json" "$estado/estado-atualizacao.json"; do
      if [ -f "$arquivo" ]; then
        local tarefa
        tarefa=$(jq -r '.migracaoTarefa // empty' "$arquivo" 2>/dev/null || true)
        if [ -n "$tarefa" ]; then
          docker rm -f "$tarefa" >/dev/null 2>&1 || true
        fi
      fi
    done
  done
  rm -rf "$BASE_DIR" 2>/dev/null || true
  exit "$status"
}
trap limpar EXIT INT TERM

construir_binario() {
  local base=$1
  if command -v go >/dev/null 2>&1; then
    (
      cd "$RAIZ_REPO/manutencao"
      CGO_ENABLED=0 GOENV=off GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off GOWORK=off \
        go build -trimpath -buildvcs=false \
        -ldflags "-X main.revisao=$base" -o "$BIN" ./cmd/frequenciapp-manutencao
    )
    return
  fi
  docker run --rm -v "$RAIZ_REPO":/src:ro -v "$BASE_DIR":/out \
    -w /src/manutencao -e HOME=/tmp -e CGO_ENABLED=0 -e GOENV=off \
    -e GOTOOLCHAIN=local -e GOPROXY=off -e GOSUMDB=off -e GOWORK=off \
    golang:1.27.5-bookworm go build -trimpath -buildvcs=false \
    -ldflags "-X main.revisao=$base" -o /out/frequenciapp-manutencao ./cmd/frequenciapp-manutencao
}

chmod 700 "$BASE_DIR"
mkdir -m 700 "$APP_CONTEXT" "$REPO" "$REMOTO_GIT"
age-keygen -o "$IDENTIDADE" >/dev/null 2>&1
chmod 600 "$IDENTIDADE"
AGE_DESTINATARIO=$(age-keygen -y "$IDENTIDADE")

cat >"$REPO/compose.yml" <<'YAML'
services:
  db:
    image: postgres:17-alpine
    environment:
      POSTGRES_DB: frequencia
      POSTGRES_USER: frequencia
      POSTGRES_PASSWORD: senha
    networks:
      - interna
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U frequencia -d frequencia"]
      interval: 1s
      timeout: 3s
      retries: 30
  app:
    image: ${APP_IMAGEM:-exemplo/frequenciapp:local}
    environment:
      DATABASE_URL: postgresql://frequencia:senha@db:5432/frequencia?schema=public
      DIRECT_URL: postgresql://frequencia:senha@db:5432/frequencia?schema=public
      COMMIT_SHA: ${COMMIT_SHA:-}
      MIGRAR_NA_PARTIDA: ${MIGRAR_NA_PARTIDA:-false}
      MIGRADOR_ATRASO: ${MIGRADOR_ATRASO:-0}
      AUTH_SECRET: segredo-sintetico-focal
    depends_on:
      db:
        condition: service_healthy
    networks:
      - interna
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/api/saude').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 1s
      timeout: 3s
      retries: 30
  worker:
    image: ${APP_IMAGEM:-exemplo/frequenciapp:local}
    command: ["node", "/app/worker.mjs"]
    environment:
      DATABASE_URL: postgresql://frequencia:senha@db:5432/frequencia?schema=public
      DIRECT_URL: postgresql://frequencia:senha@db:5432/frequencia?schema=public
      COMMIT_SHA: ${COMMIT_SHA:-}
      MIGRAR_NA_PARTIDA: ${MIGRAR_NA_PARTIDA:-false}
      MIGRADOR_ATRASO: ${MIGRADOR_ATRASO:-0}
      AUTH_SECRET: segredo-sintetico-focal
    depends_on:
      db:
        condition: service_healthy
    networks:
      - interna
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3001/saude').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 1s
      timeout: 3s
      retries: 30
  backup-planilhas:
    image: ${APP_IMAGEM_BACKUP:-exemplo/frequenciapp-backup:local}
    profiles: ["backup"]
    depends_on:
      app:
        condition: service_healthy
    networks:
      - interna
networks:
  interna:
    internal: true
YAML

cat >"$APP_CONTEXT/app.mjs" <<'JS'
import http from "node:http";
const commit = process.env.COMMIT_SHA ?? "";
http
  .createServer((req, res) => {
    if (req.url === "/api/saude") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, commit }));
      return;
    }
    res.writeHead(404);
    res.end();
  })
  .listen(3000, "0.0.0.0");
JS

cat >"$APP_CONTEXT/worker.mjs" <<'JS'
import http from "node:http";
http
  .createServer((req, res) => {
    if (req.url === "/saude") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  })
  .listen(3001, "0.0.0.0");
JS

cat >"$APP_CONTEXT/migrar.mjs" <<'JS'
import { execFileSync } from "node:child_process";

const atraso = Number(process.env.MIGRADOR_ATRASO ?? "0");
if (Number.isFinite(atraso) && atraso > 0) {
  await new Promise((resolve) => setTimeout(resolve, atraso * 1000));
}
const bruto = process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? "";
if (!bruto) {
  console.error("DIRECT_URL ausente");
  process.exit(1);
}
const url = new URL(bruto);
url.searchParams.delete("schema");
const nome = process.env.MIGRACAO_NOME ?? "";
const sha = process.env.MIGRACAO_SHA ?? "";
if (!nome || !/^[0-9a-f]{64}$/.test(sha)) {
  console.error("migração sintética sem identidade");
  process.exit(1);
}
execFileSync(
  "psql",
  [
    url.toString(),
    "-X",
    "-w",
    "-qAt",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `CREATE TABLE IF NOT EXISTS public._prisma_migrations (
      migration_name text PRIMARY KEY,
      checksum text NOT NULL,
      finished_at timestamptz,
      rolled_back_at timestamptz
    );
    CREATE TABLE IF NOT EXISTS public.qa_migrador_execucoes (
      id serial PRIMARY KEY,
      nome text NOT NULL
    );`,
  ],
  { stdio: "inherit" },
);
const existente = execFileSync(
  "psql",
  [
    url.toString(),
    "-X",
    "-w",
    "-qAt",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `SELECT 1 FROM public._prisma_migrations WHERE migration_name = '${nome}';`,
  ],
  { encoding: "utf8" },
).trim();
if (existente === "1") {
  console.log("Banco já está na última revisão.");
  process.exit(0);
}
const sql = `INSERT INTO public.qa_migrador_execucoes (nome) VALUES ('${nome}');
INSERT INTO public._prisma_migrations (migration_name, checksum, finished_at, rolled_back_at)
VALUES ('${nome}', '${sha}', now(), NULL);`;
execFileSync(
  "psql",
  [url.toString(), "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1", "-c", sql],
  { stdio: "inherit" },
);
JS

chmod 644 "$APP_CONTEXT/app.mjs" "$APP_CONTEXT/worker.mjs" "$APP_CONTEXT/migrar.mjs"
cat >"$APP_CONTEXT/Dockerfile" <<'DOCKER'
FROM node:22-alpine
RUN apk add --no-cache postgresql-client
ARG REVISAO
ARG MIGRACAO_NOME
ARG MIGRACAO_SHA
LABEL org.opencontainers.image.revision=$REVISAO
ENV MIGRACAO_NOME=$MIGRACAO_NOME
ENV MIGRACAO_SHA=$MIGRACAO_SHA
COPY app.mjs /app/app.mjs
COPY worker.mjs /app/worker.mjs
COPY migrar.mjs /app/docker/app/migrar.mjs
WORKDIR /app
CMD ["node", "/app/app.mjs"]
DOCKER

# Repositório Git sintético com a base e duas candidatas.
git -C "$REPO" init -q -b main
git -C "$REPO" config user.email "qa@escola.exemplo"
git -C "$REPO" config user.name "QA"
mkdir -p "$REPO/prisma/migrations/20261216000000_base"
printf 'SELECT 1;\n' >"$REPO/prisma/migrations/20261216000000_base/migration.sql"
printf 'base\n' >"$REPO/app.txt"
git -C "$REPO" add .
git -C "$REPO" commit -qm 'base focal'
BASE=$(git -C "$REPO" rev-parse HEAD)
BASE_SHA=$(sha256sum "$REPO/prisma/migrations/20261216000000_base/migration.sql" | cut -d' ' -f1)
git init --bare -q "$REMOTO_GIT"
git -C "$REMOTO_GIT" symbolic-ref HEAD refs/heads/main
git -C "$REPO" remote add origin "$REMOTO_GIT"
git -C "$REPO" push -q origin main

git -C "$REPO" checkout -qb com-migracao "$BASE"
mkdir -p "$REPO/prisma/migrations/20261217000000_focal"
printf 'SELECT 2;\n' >"$REPO/prisma/migrations/20261217000000_focal/migration.sql"
printf 'candidata com migracao\n' >"$REPO/app.txt"
git -C "$REPO" add .
git -C "$REPO" commit -qm 'candidata focal com migracao'
CAND_MIG=$(git -C "$REPO" rev-parse HEAD)
MIG_SHA=$(sha256sum "$REPO/prisma/migrations/20261217000000_focal/migration.sql" | cut -d' ' -f1)
git -C "$REPO" push -q origin com-migracao:main

git -C "$REPO" checkout -qb sem-migracao "$BASE"
printf 'candidata sem migracao\n' >"$REPO/app.txt"
git -C "$REPO" add .
git -C "$REPO" commit -qm 'candidata focal sem migracao'
CAND_SEM=$(git -C "$REPO" rev-parse HEAD)
git -C "$REPO" push -q origin sem-migracao:sem-migracao
git -C "$REPO" checkout -q com-migracao

construir_binario "$BASE"

# Imagens falsas com a mesma marca de revisão usada pelo executor real.
docker build -q \
  --build-arg "REVISAO=$BASE" \
  --build-arg "MIGRACAO_NOME=20261216000000_base" \
  --build-arg "MIGRACAO_SHA=$BASE_SHA" \
  -t exemplo/frequenciapp:local -t exemplo/frequenciapp-backup:local \
  "$APP_CONTEXT" >/dev/null
docker build -q \
  --build-arg "REVISAO=$CAND_MIG" \
  --build-arg "MIGRACAO_NOME=20261217000000_focal" \
  --build-arg "MIGRACAO_SHA=$MIG_SHA" \
  -t "exemplo/frequenciapp:main-${CAND_MIG:0:12}" \
  "$APP_CONTEXT" >/dev/null
docker tag "exemplo/frequenciapp:main-${CAND_MIG:0:12}" \
  "exemplo/frequenciapp-backup:main-${CAND_MIG:0:12}"
docker build -q \
  --build-arg "REVISAO=$CAND_SEM" \
  --build-arg "MIGRACAO_NOME=20261217000000_focal" \
  --build-arg "MIGRACAO_SHA=$MIG_SHA" \
  -t "exemplo/frequenciapp:main-${CAND_SEM:0:12}" \
  "$APP_CONTEXT" >/dev/null
docker tag "exemplo/frequenciapp:main-${CAND_SEM:0:12}" \
  "exemplo/frequenciapp-backup:main-${CAND_SEM:0:12}"

APP_ID_MIG=$(docker image inspect --format '{{.Id}}' "exemplo/frequenciapp:main-${CAND_MIG:0:12}")
APP_ID_SEM=$(docker image inspect --format '{{.Id}}' "exemplo/frequenciapp:main-${CAND_SEM:0:12}")

ledger_fingerprint() {
  printf '[{"nome":"20261216000000_base","checksum":"%s","concluida":true}]' "$BASE_SHA" | sha256sum | cut -d' ' -f1
}
LEDGER_FP=$(ledger_fingerprint)

preparar_projeto() {
  local nome=$1 revisao=$2 imagem=$3 imagem_id=$4 referencia_main=$5 com_migracao=$6 atraso=$7 modo_hook=$8
  local projeto="$nome"
  PROJETOS+=("$projeto")
  local dir="$BASE_DIR/$projeto"
  mkdir -m 700 "$dir" "$dir/repo" "$dir/backup" "$dir/lock" "$dir/estado"
  mkdir -m 700 "$dir/estado/qualificacoes" "$dir/hook" "$dir/bin" 2>/dev/null || true
  local env_app="$dir/repo/app.env"
  local env_ops="$dir/repo/ops.env"
  cat >"$env_app" <<ENV
POSTGRES_USER=frequencia
POSTGRES_PASSWORD=senha
POSTGRES_DB=frequencia
MIGRAR_NA_PARTIDA=false
COMMIT_SHA=$BASE
ENV
  cat >"$env_ops" <<ENV
APP_IMAGEM=exemplo/frequenciapp:local
APP_IMAGEM_BACKUP=exemplo/frequenciapp-backup:local
MIGRADOR_ATRASO=$atraso
ENV
  chmod 600 "$env_app" "$env_ops"
  local projeto_compose="$projeto-$SUF"
  jq -n \
    --arg dir "$REPO" \
    --arg env_app "$env_app" \
    --arg env_ops "$env_ops" \
    --arg projeto "$projeto_compose" \
    --arg backup "$dir/backup" \
    --arg estado "$dir/estado" \
    --arg trava "$dir/lock/manutencao.lock" \
    --arg destinatario "$AGE_DESTINATARIO" \
    --arg refmain "$referencia_main" '
    {
      esquema: 1,
      diretorioCompose: $dir,
      arquivosCompose: ["compose.yml"],
      arquivoEnvCompose: $env_app,
      arquivoEnvOperacao: $env_ops,
      projeto: $projeto,
      servicoBanco: "db",
      nomeBanco: "frequencia",
      usuarioBanco: "frequencia",
      usuarioRestauracao: "",
      diretorioBackup: $backup,
      diretorioEstado: $estado,
      remoto: "",
      arquivoRclone: "",
      caminhoTrava: $trava,
      cifra: { tipo: "age", destinatario: $destinatario },
      atualizacao: {
        habilitada: true,
        canal: "main",
        release: "ultima",
        referenciaMain: $refmain,
        permitirMigracoes: true,
        imagem: "exemplo/frequenciapp"
      }
    }' >"$dir/manutencao.json"
  chmod 600 "$dir/manutencao.json"
  jq -n \
    --arg revisao "$revisao" \
    --arg referencia "$referencia_main" \
    --arg imagem_app "$imagem" \
    --arg imagem_id "$imagem_id" \
    --arg backup_tag "exemplo/frequenciapp-backup:main-${revisao:0:12}" \
    --arg agora "$(date -u +%FT%TZ)" '
    {
      esquema: 1,
      canal: "main",
      referencia: $referencia,
      revisao: $revisao,
      imagem: { referencia: $imagem_app, origemImagem: "local", identidade: $imagem_id, revisao: $revisao },
      imagemBackup: { referencia: $backup_tag, origemImagem: "local", identidade: $imagem_id, revisao: $revisao },
      preparadoEm: $agora
    }' >"$dir/estado/atualizacao-preparado.json"
  chmod 600 "$dir/estado/atualizacao-preparado.json"
  if [ "$com_migracao" = true ]; then
    local saneada=${imagem_id//:/-}
    jq -n \
      --arg base "$BASE" \
      --arg cand "$revisao" \
      --arg id "$imagem_id" \
      --arg mig "$MIG_SHA" \
      --arg fp "$LEDGER_FP" \
      --arg agora "$(date -u +%FT%TZ)" '
      {
        esquema: 1,
        estado: "aprovada",
        revisaoInstalada: $base,
        revisaoCandidata: $cand,
        origemImagem: "local",
        identidadeCandidata: $id,
        migracoes: [{ nome: "20261217000000_focal", sha256: $mig }],
        ledgerFingerprint: $fp,
        hashLog: ("0" * 64),
        executor: "ensaio focal",
        criadoEm: $agora
      }' >"$dir/estado/qualificacoes/${BASE}-${saneada}.json"
    chmod 600 "$dir/estado/qualificacoes/${BASE}-${saneada}.json"
  fi
  local imagem_cand="$imagem"
  cat >"$dir/bin/docker.modelo" <<'WRAPPER'
#!/usr/bin/env bash
set -Eeuo pipefail
real="@REAL_DOCKER@"
hook="@HOOK@"
imagem_cand="@IMAGEM_CAND@"
modo="@MODO@"
if [[ "${1:-}" == create ]] && [[ "$modo" == falhar_create_candidato || "$modo" == reuso_rollback ]]; then
  for arg in "$@"; do
    if [[ "$arg" == frequenciapp-migrador-* ]]; then exit 1; fi
  done
fi
if [[ "${1:-}" == compose ]]; then
  args=("$@")
  eh_up=0
  servico=""
  for ((i=1; i<${#args[@]}; i++)); do
    if [[ "${args[i]}" == up ]]; then eh_up=1; fi
  done
  if (( eh_up )); then servico="${args[${#args[@]}-1]}"; fi
  if (( eh_up )) && [[ "$modo" == reuso_rollback && "$servico" == worker && "${APP_IMAGEM:-}" == "exemplo/frequenciapp:local" ]]; then
    status=0
    "$real" "$@" || status=$?
    printf '%s\n' "$$" >"$hook/pid"
    printf '%s\n' "$PPID" >"$hook/pid_pai"
    : >"$hook/pronto"
    i=0
    while [ ! -f "$hook/liberar" ] && [ "$i" -lt 300 ]; do
      sleep 0.2
      i=$((i+1))
    done
    exit "$status"
  fi
  if (( eh_up )) && [[ "$modo" != nenhum && "${APP_IMAGEM:-}" == "$imagem_cand" ]]; then
    if [[ "$modo" == falhar_up && ( "$servico" == app || "$servico" == worker ) ]]; then
      exit 1
    fi
    if [[ "$modo" == depois_migracao && "$servico" == app ]]; then
      printf '%s\n' "$$" >"$hook/pid"
      : >"$hook/pronto"
      sleep 60
      exit 0
    fi
    if [[ "$modo" == depois_up && "$servico" == worker ]]; then
      "$real" "$@"
      status=$?
      printf '%s\n' "$$" >"$hook/pid"
      : >"$hook/pronto"
      sleep 60
      exit "$status"
    fi
  fi
fi
exec "$real" "$@"
WRAPPER
  sed -e "s|@REAL_DOCKER@|$REAL_DOCKER|g" \
    -e "s|@HOOK@|$dir/hook|g" \
    -e "s|@IMAGEM_CAND@|$imagem_cand|g" \
    -e "s|@MODO@|$modo_hook|g" \
    "$dir/bin/docker.modelo" >"$dir/bin/docker"
  rm -f "$dir/bin/docker.modelo"
  chmod 700 "$dir/bin/docker"
  # Sobe a instalação inicial com a imagem anterior.
  docker compose --project-name "$projeto_compose" --project-directory "$REPO" \
    --env-file "$env_app" --env-file "$env_ops" -f "$REPO/compose.yml" \
    up -d --wait >/dev/null
  docker compose --project-name "$projeto_compose" --project-directory "$REPO" \
    --env-file "$env_app" --env-file "$env_ops" -f "$REPO/compose.yml" \
    exec -T db psql -U frequencia -d frequencia -v ON_ERROR_STOP=1 >/dev/null <<SQL
CREATE TABLE public._prisma_migrations (
  migration_name text PRIMARY KEY,
  checksum text NOT NULL,
  finished_at timestamptz,
  rolled_back_at timestamptz
);
CREATE TABLE public.qa_migrador_execucoes (
  id serial PRIMARY KEY,
  nome text NOT NULL
);
INSERT INTO public._prisma_migrations (migration_name, checksum, finished_at, rolled_back_at)
VALUES ('20261216000000_base', '$BASE_SHA', now(), NULL);
SQL
  PROJETO_ATUAL=$projeto_compose
  DIR_ATUAL=$dir
}

consulta_db() {
  local sql=$1
  docker compose --project-name "$PROJETO_ATUAL" --project-directory "$REPO" \
    --env-file "$DIR_ATUAL/repo/app.env" --env-file "$DIR_ATUAL/repo/ops.env" \
    -f "$REPO/compose.yml" exec -T db psql -U frequencia -d frequencia -Atc "$sql"
}

computar_plano() {
  local saida="$DIR_ATUAL/plano.json"
  PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar plano \
    --config "$DIR_ATUAL/manutencao.json" --json >"$saida"
  jq -e '.ok == true and .dados.atualizacao.planoHash != null' "$saida" >/dev/null ||
    falhar "plano sem hash em $DIR_ATUAL: $(cat "$saida")"
  jq -r '.dados.atualizacao.planoHash' "$saida"
}

aplicar_em_segundo_plano() {
  local plano=$1
  PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar aplicar \
    --config "$DIR_ATUAL/manutencao.json" --plano-hash "$plano" --confirmar \
    --permitir-migracoes --json
}

docker_inspect_servico() {
  local servico=$1 formato=$2
  local id
  id=$(docker compose --project-name "$PROJETO_ATUAL" --project-directory "$REPO" \
    --env-file "$DIR_ATUAL/repo/app.env" --env-file "$DIR_ATUAL/repo/ops.env" \
    -f "$REPO/compose.yml" ps -q "$servico")
  [ -n "$id" ] || falhar "serviço $servico sem contêiner"
  docker inspect --format "$formato" "$id"
}

limpar_projeto() {
  local dir="$DIR_ATUAL"
  for arquivo in "$dir/estado/transacao-atualizacao.json" "$dir/estado/estado-atualizacao.json"; do
    if [ -f "$arquivo" ]; then
      local tarefa
      tarefa=$(jq -r '.migracaoTarefa // empty' "$arquivo" 2>/dev/null || true)
      if [ -n "$tarefa" ]; then docker rm -f "$tarefa" >/dev/null 2>&1 || true; fi
    fi
  done
  docker compose --project-name "$PROJETO_ATUAL" --project-directory "$REPO" \
    --env-file "$dir/repo/app.env" --env-file "$dir/repo/ops.env" \
    -f "$REPO/compose.yml" down -v --remove-orphans >/dev/null 2>&1 || true
}

printf '%s\n' '== Aplicação com migração, worker saudável e recriação sem SQL =='
preparar_projeto aplicacao "$CAND_MIG" "exemplo/frequenciapp:main-${CAND_MIG:0:12}" "$APP_ID_MIG" "origin/main" true 0 nenhum
PLANO=$(computar_plano)
if ! SAIDA=$(aplicar_em_segundo_plano "$PLANO"); then
  tarefa=$(printf '%s' "$SAIDA" | jq -r '.dados.migracaoTarefa // empty' 2>/dev/null || true)
  if [ -n "$tarefa" ]; then docker logs "$tarefa" >&2 || true; fi
  falhar "aplicação focal falhou: $SAIDA"
fi
printf '%s' "$SAIDA" | jq -e '.ok == true and .dados.decisao == "aplicada" and .dados.workerEsperado == true' >/dev/null ||
  falhar "aplicação focal falhou: $SAIDA"
[ "$(consulta_db 'SELECT count(*) FROM qa_migrador_execucoes')" = 1 ] ||
  falhar 'o migrador não executou exatamente uma vez'
[ "$(docker_inspect_servico app '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$CAND_MIG" ] ||
  falhar 'app não ficou na revisão candidata'
[ "$(docker_inspect_servico app '{{.State.Health.Status}}')" = healthy ] ||
  falhar 'app candidato não ficou saudável'
[ "$(docker_inspect_servico worker '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$CAND_MIG" ] ||
  falhar 'worker não ficou na revisão candidata'
[ "$(docker_inspect_servico worker '{{.State.Health.Status}}')" = healthy ] ||
  falhar 'worker candidato não ficou saudável'
grep -q "^APP_IMAGEM=exemplo/frequenciapp:main-${CAND_MIG:0:12}$" "$DIR_ATUAL/repo/ops.env" ||
  falhar 'env-file não persistiu a imagem candidata'
grep -q "^COMMIT_SHA=$CAND_MIG$" "$DIR_ATUAL/repo/app.env" ||
  falhar 'env-file não persistiu COMMIT_SHA'
grep -q '^MIGRAR_NA_PARTIDA=false$' "$DIR_ATUAL/repo/app.env" ||
  falhar 'env-file não preservou MIGRAR_NA_PARTIDA=false'
docker compose --project-name "$PROJETO_ATUAL" --project-directory "$REPO" \
  --env-file "$DIR_ATUAL/repo/app.env" --env-file "$DIR_ATUAL/repo/ops.env" \
  -f "$REPO/compose.yml" config --format json >"$DIR_ATUAL/config-persistido.json"
jq -e --arg img "exemplo/frequenciapp:main-${CAND_MIG:0:12}" --arg commit "$CAND_MIG" '
  .services.app.image == $img and .services.worker.image == $img and
  .services.app.environment.MIGRAR_NA_PARTIDA == "false" and
  .services.app.environment.COMMIT_SHA == $commit
' "$DIR_ATUAL/config-persistido.json" >/dev/null ||
  falhar 'up posterior sem overrides divergiria da candidata'
docker compose --project-name "$PROJETO_ATUAL" --project-directory "$REPO" \
  --env-file "$DIR_ATUAL/repo/app.env" --env-file "$DIR_ATUAL/repo/ops.env" \
  -f "$REPO/compose.yml" up -d --force-recreate --no-deps --wait app >/dev/null
[ "$(consulta_db 'SELECT count(*) FROM qa_migrador_execucoes')" = 1 ] ||
  falhar 'a recriação da aplicação repetiu SQL'
limpar_projeto

printf '%s\n' '== Saída não zero do cliente não autoriza rollback =='
preparar_projeto saida-cliente "$CAND_SEM" "exemplo/frequenciapp:main-${CAND_SEM:0:12}" "$APP_ID_SEM" "origin/sem-migracao" false 0 falhar_up
PLANO=$(computar_plano)
set +e
SAIDA=$(aplicar_em_segundo_plano "$PLANO" 2>"$DIR_ATUAL/aplicar-erro.log")
CODIGO=$?
set -e
[ "$CODIGO" -ne 0 ] || falhar 'falha do cliente deveria bloquear a aplicação'
printf '%s' "$SAIDA" | jq -e '.ok == false and .dados.estadoBloqueado == true and (.dados.rollbackExecutado // false) == false' >/dev/null ||
  falhar "saída do cliente não pode autorizar rollback: $SAIDA $(cat "$DIR_ATUAL/aplicar-erro.log")"
jq -e '.estado == "bloqueada" and .fase == "subida_app_iniciada"' \
  "$DIR_ATUAL/estado/estado-atualizacao.json" >/dev/null ||
  falhar 'a fase em voo não foi preservada no bloqueio'
[ "$(docker_inspect_servico app '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$BASE" ] ||
  falhar 'o app anterior não permaneceu intacto no bloqueio'
[ "$(docker_inspect_servico worker '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$BASE" ] ||
  falhar 'o worker anterior não permaneceu intacto no bloqueio'
[ "$(docker_inspect_servico worker '{{.State.Health.Status}}')" = healthy ] ||
  falhar 'o worker anterior perdeu a saúde no bloqueio'
[ "$(consulta_db 'SELECT count(*) FROM qa_migrador_execucoes')" = 0 ] ||
  falhar 'o bloqueio executou migrador sem migração nova'
limpar_projeto

printf '%s\n' '== Rollback com imagem anterior conferida =='
preparar_projeto rollback "$CAND_MIG" "exemplo/frequenciapp:main-${CAND_MIG:0:12}" "$APP_ID_MIG" "origin/main" true 0 falhar_create_candidato
PLANO=$(computar_plano)
set +e
SAIDA=$(aplicar_em_segundo_plano "$PLANO" 2>"$DIR_ATUAL/aplicar-erro.log")
CODIGO=$?
set -e
[ "$CODIGO" -ne 0 ] || falhar 'rollback deveria recusar a criação do migrador'
printf '%s' "$SAIDA" | jq -e '.ok == false and .dados.rollbackExecutado == true' >/dev/null ||
  falhar "rollback sem desfecho esperado: $SAIDA $(cat "$DIR_ATUAL/aplicar-erro.log")"
jq -e '.estado == "revertida"' "$DIR_ATUAL/estado/estado-atualizacao.json" >/dev/null ||
  falhar 'estado do rollback não foi registrado como revertida'
[ "$(docker_inspect_servico app '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$BASE" ] ||
  falhar 'rollback não restaurou a revisão anterior'
[ "$(docker_inspect_servico worker '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$BASE" ] ||
  falhar 'rollback não restaurou o worker anterior'
[ "$(docker_inspect_servico worker '{{.State.Health.Status}}')" = healthy ] ||
  falhar 'worker anterior não ficou saudável'
grep -q '^APP_IMAGEM=exemplo/frequenciapp:local$' "$DIR_ATUAL/repo/ops.env" ||
  falhar 'rollback não restaurou a referência anterior'
grep -q "^COMMIT_SHA=$BASE$" "$DIR_ATUAL/repo/app.env" ||
  falhar 'rollback não restaurou COMMIT_SHA anterior'
[ ! -e "$DIR_ATUAL/estado/estado.json" ] || falhar 'rollback manteve estado.json criado pela transação'
[ "$(consulta_db 'SELECT count(*) FROM qa_migrador_execucoes')" = 0 ] ||
  falhar 'rollback executou migrador sem migração nova'
[ "$(docker ps -a --format '{{.Names}}' | awk '$1 ~ /^frequenciapp-migrador-/ { n++ } END { print n + 0 }')" = 0 ] ||
  falhar 'o rollback deixou tarefa de migração criada'
limpar_projeto

printf '%s\n' '== Interrupção durante a migração sem repetir o migrador =='
preparar_projeto durante "$CAND_MIG" "exemplo/frequenciapp:main-${CAND_MIG:0:12}" "$APP_ID_MIG" "origin/main" true 4 nenhum
PLANO=$(computar_plano)
PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar aplicar \
  --config "$DIR_ATUAL/manutencao.json" --plano-hash "$PLANO" --confirmar \
  --permitir-migracoes --json >"$DIR_ATUAL/aplicar.json" 2>"$DIR_ATUAL/aplicar.log" &
PID_EXEC=$!
MIGRADOR_OBSERVADO=0
for _ in $(seq 1 600); do
  if docker ps --format '{{.Names}} {{.Status}}' |
    awk '$1 ~ /^frequenciapp-migrador-/ && $2 ~ /^Up/ { achou=1 } END { exit !achou }'; then
    if [ "$(consulta_db 'SELECT count(*) FROM qa_migrador_execucoes')" = 0 ]; then
      MIGRADOR_OBSERVADO=1
      break
    fi
  fi
  sleep 0.2
done
[ "$MIGRADOR_OBSERVADO" = 1 ] || {
  kill -9 "$PID_EXEC" 2>/dev/null || true
  falhar 'não foi observada a migração em andamento antes do SIGKILL'
}
kill -9 "$PID_EXEC" 2>/dev/null || true
wait "$PID_EXEC" 2>/dev/null || true
for _ in $(seq 1 600); do
  [ "$(consulta_db 'SELECT count(*) FROM qa_migrador_execucoes')" = 1 ] && break
  sleep 0.2
done
[ "$(consulta_db 'SELECT count(*) FROM qa_migrador_execucoes')" = 1 ] ||
  falhar 'a tarefa viva não terminou a migração depois do SIGKILL'
SAIDA_AUTO=$(PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar automatico \
  --config "$DIR_ATUAL/manutencao.json" --json)
printf '%s' "$SAIDA_AUTO" | jq -e '.ok == true and .motivo == "estado_incerto"' >/dev/null ||
  falhar "automático não observou o bloqueio: $SAIDA_AUTO"
set +e
PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar conciliar \
  --config "$DIR_ATUAL/manutencao.json" --confirmar --json >"$DIR_ATUAL/conciliar.json"
CODIGO=$?
set -e
[ "$CODIGO" -eq 4 ] || falhar "conciliação após interrupção deveria recusar: $CODIGO"
[ "$(consulta_db 'SELECT count(*) FROM qa_migrador_execucoes')" = 1 ] ||
  falhar 'a conciliação repetiu o migrador'
[ "$(docker ps -a --format '{{.Names}}' | awk '$1 ~ /^frequenciapp-migrador-/ { n++ } END { print n + 0 }')" = 1 ] ||
  falhar 'foi criada uma segunda tarefa de migração'
limpar_projeto

printf '%s\n' '== Interrupção após a migração antes do up =='
preparar_projeto apos-migracao "$CAND_MIG" "exemplo/frequenciapp:main-${CAND_MIG:0:12}" "$APP_ID_MIG" "origin/main" true 0 depois_migracao
PLANO=$(computar_plano)
PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar aplicar \
  --config "$DIR_ATUAL/manutencao.json" --plano-hash "$PLANO" --confirmar \
  --permitir-migracoes --json >"$DIR_ATUAL/aplicar.json" 2>"$DIR_ATUAL/aplicar.log" &
PID_EXEC=$!
for _ in $(seq 1 600); do
  [ -f "$DIR_ATUAL/hook/pronto" ] && break
  sleep 0.2
done
[ -f "$DIR_ATUAL/hook/pronto" ] || {
  kill -9 "$PID_EXEC" 2>/dev/null || true
  falhar 'a pausa depois da migração não foi observada'
}
kill -9 "$PID_EXEC" 2>/dev/null || true
if [ -f "$DIR_ATUAL/hook/pid" ]; then kill -9 "$(cat "$DIR_ATUAL/hook/pid")" 2>/dev/null || true; fi
wait "$PID_EXEC" 2>/dev/null || true
[ "$(consulta_db 'SELECT count(*) FROM qa_migrador_execucoes')" = 1 ] ||
  falhar 'a interrupção após a migração perdeu a única execução'
SAIDA_AUTO=$(PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar automatico \
  --config "$DIR_ATUAL/manutencao.json" --json)
printf '%s' "$SAIDA_AUTO" | jq -e '.ok == true and .motivo == "estado_incerto"' >/dev/null ||
  falhar "automático não reteve o bloqueio após a migração: $SAIDA_AUTO"
set +e
PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar conciliar \
  --config "$DIR_ATUAL/manutencao.json" --confirmar --json >"$DIR_ATUAL/conciliar.json"
CODIGO=$?
set -e
[ "$CODIGO" -eq 4 ] || falhar "conciliação após migração sem up deveria recusar: $CODIGO"
[ "$(consulta_db 'SELECT count(*) FROM qa_migrador_execucoes')" = 1 ] ||
  falhar 'a interrupção após a migração repetiu o migrador'
limpar_projeto

printf '%s\n' '== Interrupção após o up permite conciliar aplicada confirmada =='
preparar_projeto apos-up "$CAND_MIG" "exemplo/frequenciapp:main-${CAND_MIG:0:12}" "$APP_ID_MIG" "origin/main" true 0 depois_up
PLANO=$(computar_plano)
PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar aplicar \
  --config "$DIR_ATUAL/manutencao.json" --plano-hash "$PLANO" --confirmar \
  --permitir-migracoes --json >"$DIR_ATUAL/aplicar.json" 2>"$DIR_ATUAL/aplicar.log" &
PID_EXEC=$!
for _ in $(seq 1 600); do
  [ -f "$DIR_ATUAL/hook/pronto" ] && break
  sleep 0.2
done
[ -f "$DIR_ATUAL/hook/pronto" ] || {
  kill -9 "$PID_EXEC" 2>/dev/null || true
  cat "$DIR_ATUAL/aplicar.log" >&2 || true
  cat "$DIR_ATUAL/aplicar.json" >&2 || true
  falhar 'a pausa depois do up não foi observada'
}
kill -9 "$PID_EXEC" 2>/dev/null || true
if [ -f "$DIR_ATUAL/hook/pid" ]; then kill -9 "$(cat "$DIR_ATUAL/hook/pid")" 2>/dev/null || true; fi
wait "$PID_EXEC" 2>/dev/null || true
SAIDA=$(PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar conciliar \
  --config "$DIR_ATUAL/manutencao.json" --confirmar --json)
printf '%s' "$SAIDA" | jq -e '.ok == true and .dados.classificacao == "aplicada_confirmada"' >/dev/null ||
  falhar "conciliação após o up não confirmou a aplicação: $SAIDA"
[ "$(docker_inspect_servico app '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$CAND_MIG" ] ||
  falhar 'app não permaneceu na candidata após a conciliação'
[ "$(docker_inspect_servico worker '{{.State.Health.Status}}')" = healthy ] ||
  falhar 'worker não permaneceu saudável após a conciliação'
[ "$(consulta_db 'SELECT count(*) FROM qa_migrador_execucoes')" = 1 ] ||
  falhar 'a conciliação após o up repetiu o migrador'
limpar_projeto

printf '%s\n' '== Rollback reutilizado interrompido retoma pelo recibo durável =='
preparar_projeto reuso-rollback "$CAND_MIG" "exemplo/frequenciapp:main-${CAND_MIG:0:12}" "$APP_ID_MIG" "origin/main" true 0 reuso_rollback
APP_ID_REUSO=$(docker_inspect_servico app '{{.Id}}')
WORKER_ID_REUSO=$(docker_inspect_servico worker '{{.Id}}')
PLANO=$(computar_plano)
PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar aplicar \
  --config "$DIR_ATUAL/manutencao.json" --plano-hash "$PLANO" --confirmar \
  --permitir-migracoes --json >"$DIR_ATUAL/aplicar.json" 2>"$DIR_ATUAL/aplicar.log" &
PID_EXEC=$!
for _ in $(seq 1 600); do
  [ -f "$DIR_ATUAL/hook/pronto" ] && break
  sleep 0.2
done
[ -f "$DIR_ATUAL/hook/pronto" ] || {
  kill -9 "$PID_EXEC" 2>/dev/null || true
  cat "$DIR_ATUAL/aplicar.log" >&2 || true
  falhar 'a pausa no rollback reutilizado não foi observada'
}
JOURNAL="$DIR_ATUAL/estado/transacao-atualizacao.json"
jq -e '.estado == "em_andamento" and .fase == "rollback_worker_iniciada" and (.subida.tentativa | length) == 32 and .subida.servico == "worker"' \
  "$JOURNAL" >/dev/null ||
  falhar 'o journal não ficou no rollback do worker em voo'
[ "$(docker_inspect_servico app '{{.Id}}')" = "$APP_ID_REUSO" ] ||
  falhar 'o rollback recriou o app em vez de reutilizá-lo'
[ "$(docker_inspect_servico worker '{{.Id}}')" = "$WORKER_ID_REUSO" ] ||
  falhar 'o rollback recriou o worker em vez de reutilizá-lo'
[ "$(docker_inspect_servico worker '{{.State.Health.Status}}')" = healthy ] ||
  falhar 'o worker reutilizado não ficou saudável'
TRANSACAO_REUSO=$(jq -r '.id' "$JOURNAL")
TENTATIVA_REUSO=$(jq -r '.subida.tentativa' "$JOURNAL")
RECIBO_REUSO="$DIR_ATUAL/estado/recibos-subida/$TRANSACAO_REUSO-$TENTATIVA_REUSO.json"
[ ! -e "$RECIBO_REUSO" ] || falhar 'o recibo já existia antes do término do up'
kill -9 "$PID_EXEC" 2>/dev/null || true
wait "$PID_EXEC" 2>/dev/null || true
: >"$DIR_ATUAL/hook/liberar"
for _ in $(seq 1 600); do
  [ -s "$RECIBO_REUSO" ] && break
  sleep 0.1
done
[ -s "$RECIBO_REUSO" ] || falhar 'o recibo não foi gravado pelo comando destacado'
[ "$(stat -c '%a' "$RECIBO_REUSO")" = 600 ] || falhar 'o recibo não é privado'
jq -e --arg transacao "$TRANSACAO_REUSO" --arg tentativa "$TENTATIVA_REUSO" '
  .esquema == 1 and .transacao == $transacao and .fase == "rollback_worker_iniciada" and
  .tentativa == $tentativa and .servico == "worker" and .status == 0
' "$RECIBO_REUSO" >/dev/null || falhar 'o recibo conclusivo não corresponde à tentativa'
SAIDA=$(PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar conciliar \
  --config "$DIR_ATUAL/manutencao.json" --confirmar --json)
printf '%s' "$SAIDA" | jq -e '.ok == true and .dados.classificacao == "abortada_sem_efeito"' >/dev/null ||
  falhar "a conciliação não retomou o rollback reutilizado pelo recibo: $SAIDA"
jq -e '.estado == "conciliada" and .decisao == "abortada_sem_efeito" and .fase == "subida_encerrada"' \
  "$DIR_ATUAL/estado/estado-atualizacao.json" >/dev/null ||
  falhar 'o desfecho conciliado do rollback reutilizado não foi preservado'
[ "$(docker_inspect_servico app '{{.Id}}')" = "$APP_ID_REUSO" ] ||
  falhar 'o app reutilizado mudou durante a retomada'
[ "$(docker_inspect_servico worker '{{.Id}}')" = "$WORKER_ID_REUSO" ] ||
  falhar 'o worker reutilizado mudou durante a retomada'
[ "$(docker_inspect_servico worker '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$BASE" ] ||
  falhar 'o worker reutilizado não permaneceu na revisão anterior'
[ ! -e "$JOURNAL" ] || falhar 'o journal permaneceu depois da retomada'
[ "$(consulta_db 'SELECT count(*) FROM qa_migrador_execucoes')" = 0 ] ||
  falhar 'a retomada do rollback executou migrador sem migração nova'
limpar_projeto

printf '%s\n' '== Rollback reutilizado sem recibo recusa reinício autônomo =='
preparar_projeto reuso-sem-recibo "$CAND_MIG" "exemplo/frequenciapp:main-${CAND_MIG:0:12}" "$APP_ID_MIG" "origin/main" true 0 reuso_rollback
WORKER_ID_SEM_RECIBO=$(docker_inspect_servico worker '{{.Id}}')
PLANO=$(computar_plano)
PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar aplicar \
  --config "$DIR_ATUAL/manutencao.json" --plano-hash "$PLANO" --confirmar \
  --permitir-migracoes --json >"$DIR_ATUAL/aplicar.json" 2>"$DIR_ATUAL/aplicar.log" &
PID_EXEC=$!
for _ in $(seq 1 600); do
  [ -f "$DIR_ATUAL/hook/pronto" ] && break
  sleep 0.2
done
[ -f "$DIR_ATUAL/hook/pronto" ] || {
  kill -9 "$PID_EXEC" 2>/dev/null || true
  cat "$DIR_ATUAL/aplicar.log" >&2 || true
  falhar 'a pausa no rollback sem recibo não foi observada'
}
JOURNAL="$DIR_ATUAL/estado/transacao-atualizacao.json"
jq -e '.estado == "em_andamento" and .fase == "rollback_worker_iniciada"' "$JOURNAL" >/dev/null ||
  falhar 'o journal do rollback sem recibo não ficou em voo'
TRANSACAO_SEM_RECIBO=$(jq -r '.id' "$JOURNAL")
TENTATIVA_SEM_RECIBO=$(jq -r '.subida.tentativa' "$JOURNAL")
RECIBO_SEM_RECIBO="$DIR_ATUAL/estado/recibos-subida/$TRANSACAO_SEM_RECIBO-$TENTATIVA_SEM_RECIBO.json"
HOOK_PID=$(cat "$DIR_ATUAL/hook/pid")
PID_PAI=$(cat "$DIR_ATUAL/hook/pid_pai")
kill -9 -- "-$PID_PAI" 2>/dev/null || true
kill -9 "$HOOK_PID" "$PID_PAI" 2>/dev/null || true
kill -9 "$PID_EXEC" 2>/dev/null || true
wait "$PID_EXEC" 2>/dev/null || true
[ ! -e "$RECIBO_SEM_RECIBO" ] || falhar 'o recibo apareceu apesar da interrupção do comando'
ANTES_JOURNAL=$(sha256sum "$JOURNAL" | cut -d' ' -f1)
set +e
SAIDA_SEM=$(PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar conciliar \
  --config "$DIR_ATUAL/manutencao.json" --confirmar --json 2>"$DIR_ATUAL/conciliar-erro.log")
CODIGO=$?
set -e
[ "$CODIGO" -eq 4 ] || falhar "a conciliação sem recibo deveria recusar: $CODIGO $(cat "$DIR_ATUAL/conciliar-erro.log")"
printf '%s' "$SAIDA_SEM" | jq -e '.ok == false and .motivo == "estado_incerto"' >/dev/null ||
  falhar "a conciliação sem recibo não recusou o reuso: $SAIDA_SEM"
[ "$(sha256sum "$JOURNAL" | cut -d' ' -f1)" = "$ANTES_JOURNAL" ] ||
  falhar 'a recusa sem recibo alterou o journal'
docker restart "$WORKER_ID_SEM_RECIBO" >/dev/null
for _ in $(seq 1 600); do
  [ "$(docker_inspect_servico worker '{{.State.Health.Status}}')" = healthy ] && break
  sleep 0.2
done
[ "$(docker_inspect_servico worker '{{.State.Health.Status}}')" = healthy ] ||
  falhar 'o reinício autônomo do worker não ficou saudável'
[ "$(docker_inspect_servico worker '{{.Id}}')" = "$WORKER_ID_SEM_RECIBO" ] ||
  falhar 'o reinício autônomo trocou o ID do worker'
set +e
SAIDA_REINICIO=$(PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar conciliar \
  --config "$DIR_ATUAL/manutencao.json" --confirmar --json 2>"$DIR_ATUAL/conciliar-erro.log")
CODIGO=$?
set -e
[ "$CODIGO" -eq 4 ] || falhar "a conciliação do reinício autônomo deveria recusar: $CODIGO $(cat "$DIR_ATUAL/conciliar-erro.log")"
printf '%s' "$SAIDA_REINICIO" | jq -e '.ok == false and .motivo == "estado_incerto"' >/dev/null ||
  falhar "o reinício autônomo sem prova liberou a conciliação: $SAIDA_REINICIO"
[ "$(sha256sum "$JOURNAL" | cut -d' ' -f1)" = "$ANTES_JOURNAL" ] ||
  falhar 'a recusa do reinício autônomo alterou o journal'
[ ! -e "$DIR_ATUAL/estado/estado-atualizacao.json" ] ||
  falhar 'o reinício autônomo sem prova gravou um desfecho'
[ "$(consulta_db 'SELECT count(*) FROM qa_migrador_execucoes')" = 0 ] ||
  falhar 'o reinício autônomo executou migrador sem migração nova'
limpar_projeto

printf '%s\n' '== Automático completo qualifica em banco descartável e aplica na invocação seguinte =='
preparar_projeto automatico-completo "$CAND_MIG" "exemplo/frequenciapp:main-${CAND_MIG:0:12}" "$APP_ID_MIG" "origin/main" false 0 nenhum
jq '.atualizacao.automacao = "completa"' "$DIR_ATUAL/manutencao.json" >"$DIR_ATUAL/manutencao.json.tmp"
mv "$DIR_ATUAL/manutencao.json.tmp" "$DIR_ATUAL/manutencao.json"
chmod 600 "$DIR_ATUAL/manutencao.json"
SAIDA=$(PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar automatico \
  --config "$DIR_ATUAL/manutencao.json" --json)
printf '%s' "$SAIDA" | jq -e '.ok == true and .motivo == "aguardando_aplicacao"' >/dev/null ||
  falhar "a primeira invocação completa não aguardou aplicação: $SAIDA"
[ "$(docker_inspect_servico app '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$BASE" ] ||
  falhar 'a qualificação automática aplicou a candidata na mesma invocação'
jq -e '.motivo == "aguardando_aplicacao" and .automacao == "completa" and .planoHash != null and .configuracaoSha256 != null and .evidenciaSha256 != null' \
  "$DIR_ATUAL/estado/atualizacao-retencao.json" >/dev/null ||
  falhar 'a retenção aguardando_aplicacao não registrou os vínculos'
SANEADA=${APP_ID_MIG//:/-}
EVIDENCIA="$DIR_ATUAL/estado/qualificacoes/${BASE}-${SANEADA}.json"
[ -f "$EVIDENCIA" ] || falhar 'a qualificação automática não gravou a evidência'
[ "$(stat -c '%a' "$EVIDENCIA")" = 600 ] || falhar 'a evidência automática não é privada'
jq -e '.estado == "aprovada" and .configuracaoSha256 != null' "$EVIDENCIA" >/dev/null ||
  falhar 'a evidência automática não foi aprovada com vínculo de configuração'
[ ! -e "$DIR_ATUAL/estado/transacao-atualizacao.json" ] ||
  falhar 'a qualificação automática abriu transação de aplicação'
SAIDA=$(PATH="$DIR_ATUAL/bin:$PATH" "$BIN" atualizar automatico \
  --config "$DIR_ATUAL/manutencao.json" --json)
printf '%s' "$SAIDA" | jq -e '.ok == true' >/dev/null ||
  falhar "a segunda invocação completa não aplicou: $SAIDA"
[ "$(docker_inspect_servico app '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$CAND_MIG" ] ||
  falhar 'a segunda invocação não subiu a candidata'
[ "$(consulta_db "SELECT count(*) FROM public._prisma_migrations WHERE migration_name = '20261217000000_focal';")" = 1 ] ||
  falhar 'a migração da candidata não foi aplicada pelo fluxo automático'
[ ! -e "$DIR_ATUAL/estado/atualizacao-retencao.json" ] ||
  falhar 'a retenção não foi limpa após a aplicação automática'
jq -e '.estado == "aplicada"' "$DIR_ATUAL/estado/estado-atualizacao.json" >/dev/null ||
  falhar 'o desfecho automático não foi registrado como aplicado'
limpar_projeto

printf '%s\n' 'Ensaio focal de aplicação, rollback e interrupção concluído.'
