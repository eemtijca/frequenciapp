#!/bin/bash
# Exercita a troca de pilha por uma aplicação real e um banco exclusivos do job.
ensaiar_app() (
  set -Eeuo pipefail
  local repo_qa=$1 projeto_app=$2 fixture_qa=$3 receita_qa=$4
  local db_id='' app_id='' prova historico revisao modo
  local -a base=(docker compose --env-file /dev/null --project-directory "$repo_qa" -p "$projeto_app" \
    -f "$repo_qa/compose.yml" -f "$fixture_qa/compose.qa.yml")
  local -a ativa=()
  export APP_IMAGEM=frequenciapp:geo-qa POSTGRES_DB=frequencia POSTGRES_USER=frequencia
  export POSTGRES_PASSWORD=geografia-banco-sintetico ADMIN_EMAIL=geografia@escola.exemplo ADMIN_NOME='QA Geografia'
  export AGENDA_NOTIFICACOES=false AGENDA_PLANILHAS=false AGENDA_INDICADORES=false
  export OSRM_URL='' NOMINATIM_URL='' MIGRAR_NA_PARTIDA=true MIGRACAO_AUTOMATICA=false
  AUTH_SECRET=$(openssl rand -hex 32)
  GEO_QA_SENHA="Geografia1!$(openssl rand -hex 18)"
  ADMIN_SENHA=$GEO_QA_SENHA
  COMMIT_SHA=$(git -C "$repo_qa" rev-parse HEAD)
  export AUTH_SECRET GEO_QA_SENHA ADMIN_SENHA COMMIT_SHA

  inventario_app() {
    local inventario id servico identidade
    inventario=$(docker ps -aq --no-trunc --filter "label=com.docker.compose.project=$projeto_app") || return 1
    [[ -n $inventario ]] || return 0
    while IFS= read -r id; do
      [[ $id =~ ^[a-f0-9]{64}$ ]] || return 1
      servico=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$id") || return 1
      [[ $servico == app || $servico == db ]] || return 1
      identidade=$(docker inspect --format '{{.Name}} {{index .Config.Labels "com.docker.compose.project.working_dir"}} {{index .Config.Labels "com.docker.compose.oneoff"}}' "$id") || return 1
      [[ $identidade == "/$projeto_app-$servico-1 $repo_qa False" ]] || return 1
      printf '%s\n' "$id"
    done <<< "$inventario"
  }
  local inicio
  inicio=$(inventario_app)
  [[ -z $inicio ]]

  limpar_app() {
    local rc=$1 sobras redes volumes
    trap - EXIT
    if ! inventario_app >/dev/null || ! "${base[@]}" down --volumes ||
      ! sobras=$(inventario_app) || ! redes=$(docker network ls --filter "label=com.docker.compose.project=$projeto_app" --format '{{.ID}}') ||
      ! volumes=$(docker volume ls --filter "label=com.docker.compose.project=$projeto_app" --format '{{.Name}}') ||
      [[ -n $sobras || -n $redes || -n $volumes ]]; then
      printf '%s\n' 'Não foi possível confirmar a limpeza da aplicação sintética.' >&2
      if ((rc == 0)); then rc=1; fi
    fi
    exit "$rc"
  }
  trap 'limpar_app "$?"' EXIT

  id_servico() {
    docker ps -aq --no-trunc --filter "label=com.docker.compose.project=$projeto_app" \
      --filter "label=com.docker.compose.service=$1" --filter label=com.docker.compose.oneoff=False
  }
  conferir_app() {
    local fase=$1 geo='' interna="$projeto_app"_interna volume="$projeto_app"_pgdata
    if [[ $modo != desligada ]]; then geo=$GEO_REDE; fi
    [[ $(docker network inspect --format '{{.Internal}} {{index .Options "com.docker.network.bridge.gateway_mode_ipv4"}}' "$interna") == 'true isolated' ]]
    [[ $(docker volume inspect --format '{{.Name}} {{index .Labels "com.docker.compose.project"}} {{index .Labels "com.docker.compose.volume"}}' "$volume") == "$volume $projeto_app pgdata" ]]
    docker inspect "$db_id" "$app_id" | node --input-type=module -e '
      import { readFileSync } from "node:fs";
      import assert from "node:assert/strict";
      const [interna, geo, volume, migrar, fase] = process.argv.slice(1);
      const [db, app] = JSON.parse(readFileSync(0, "utf8"));
      const env = (c, k) => c.Config.Env.find(x => x.startsWith(k + "="))?.slice(k.length + 1);
      const redes = (c) => Object.keys(c.NetworkSettings.Networks).sort();
      for (const c of [db, app]) {
        assert.ok(!Object.keys(c.HostConfig.PortBindings ?? {}).length, "Porta publicada no ensaio.");
        assert.ok(!c.HostConfig.Privileged, "Serviço privilegiado no ensaio.");
      }
      assert.ok(db.HostConfig.NetworkMode === interna);
      assert.ok([interna, geo].filter(Boolean).includes(app.HostConfig.NetworkMode));
      assert.ok(db.Mounts.some(m => m.Type === "volume" && m.Name === volume && m.Destination === "/var/lib/postgresql/data"));
      assert.ok(env(db, "POSTGRES_DB") === "frequencia" && env(db, "POSTGRES_USER") === "frequencia");
      assert.ok(env(app, "MIGRAR_NA_PARTIDA") === migrar);
      for (const k of ["DATABASE_URL", "DIRECT_URL"]) {
        const u = URL.parse(env(app, k));
        assert.ok(u?.protocol === "postgresql:" && u.host === "db:5432" && u.pathname === "/frequencia" && u.username === "frequencia" && u.password === env(db, "POSTGRES_PASSWORD"));
      }
      if (fase === "antes") assert.ok(app.State.Status === "created");
      else {
        assert.deepEqual(redes(db), [interna]);
        assert.deepEqual(redes(app), [interna, geo].filter(Boolean).sort());
      }
    ' "$interna" "$geo" "$volume" "$MIGRAR_NA_PARTIDA" "$fase"
  }
  subir_app() {
    local atual inventario
    local -a alvos=()
    modo=$1
    ativa=("${base[@]}")
    if [[ $modo != desligada ]]; then
      selecionar "$modo"
      export GEO_CA="$GEO_CERTIFICADO"
      verificar
      ativa+=(-f "$receita_qa/compose.app.yml")
    fi
    if [[ -z $db_id ]]; then
      "${ativa[@]}" create --pull never --no-build
      db_id=$(id_servico db)
    else
      inventario=$(inventario_app)
      [[ $(id_servico app) == "$app_id" && $inventario == *"$app_id"* ]]
      docker stop "$app_id" >/dev/null
      docker rm "$app_id" >/dev/null
      "${ativa[@]}" create --pull never --no-build --no-recreate app
      alvos=(app)
    fi
    atual=$(id_servico db)
    app_id=$(id_servico app)
    [[ $db_id =~ ^[a-f0-9]{64}$ && $atual == "$db_id" && $app_id =~ ^[a-f0-9]{64}$ ]]
    inventario=$(inventario_app)
    [[ $inventario == *"$app_id"* && $inventario == *"$db_id"* ]]
    conferir_app antes
    "${ativa[@]}" start --wait --wait-timeout 180 "${alvos[@]}"
    conferir_app depois
    if [[ $MIGRAR_NA_PARTIDA == false ]]; then
      docker logs "$app_id" 2>&1 | awk '
        /\[entrada\] Migrações delegadas ao ambiente\./ {pulou=1}
        /\[entrada\] Aguardando o banco/ {tentou=1}
        END {exit !(pulou && !tentou)}'
    fi
    docker exec "$app_id" node -e '
      fetch("http://127.0.0.1:3000/api/saude", { signal: AbortSignal.timeout(4000) })
        .then(async r => { if (!r.ok || (await r.json()).commit !== process.env.COMMIT_SHA) process.exitCode = 1; })
        .catch(() => { process.exitCode = 1; });'
  }
  consultar_app() {
    "${ativa[@]}" exec -T -e GEO_QA_SENHA app node --input-type=module - "$@" < "$fixture_qa/consultar-app.mjs"
  }
  motores() {
    docker compose --env-file /dev/null -p "$GEO_REDE" -f "$receita_qa/compose.yml" "$@"
  }
  historico_do_banco() {
    docker exec "$db_id" psql -X -v ON_ERROR_STOP=1 -qAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
      -c "select system_identifier from pg_control_system(); select id || ':' || checksum from _prisma_migrations order by id;"
  }

  revisao=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$APP_IMAGEM")
  [[ $revisao == "$COMMIT_SHA" ]]
  local db_imagem
  db_imagem=$("${base[@]}" config --images db)
  [[ $db_imagem =~ @sha256:[a-f0-9]{64}$ ]]
  timeout 180s docker pull "$db_imagem"
  subir_app a
  historico=$(historico_do_banco)
  [[ $historico == *$'\n'*:* ]]
  prova=$(consultar_app preparar - 'Biblioteca Arquipelago Sintetico' ruas)
  [[ $prova =~ ^[a-f0-9-]{36}$ ]]
  # Cada fase autentica de novo e verifica que o outro motor continua atendendo.
  motores stop osrm
  consultar_app conferir "$prova" 'Biblioteca Arquipelago Sintetico' reta
  motores start osrm
  conferir 'Biblioteca Arquipelago Sintetico'
  motores stop nominatim
  consultar_app conferir "$prova" indisponivel ruas
  motores start nominatim
  conferir 'Biblioteca Arquipelago Sintetico'

  export MIGRAR_NA_PARTIDA=false ADMIN_EMAIL='' ADMIN_SENHA='' ADMIN_NOME=''
  subir_app b
  consultar_app conferir "$prova" 'Biblioteca Horizonte Sintetico' ruas
  subir_app a
  consultar_app conferir "$prova" 'Biblioteca Arquipelago Sintetico' ruas
  subir_app desligada
  consultar_app conferir "$prova" desativada reta
  [[ $(historico_do_banco) == "$historico" ]]
  printf '%s\n' 'API autenticada, falhas independentes, troca, retorno e desativação conferidos com o mesmo banco.'
  limpar_app 0
)
