#!/usr/bin/env bash
# Ensina backup, verificação, restauração remota, falha de publicação e SIGKILL em Compose descartável.
set -Eeuo pipefail

BINARIO="${MANUTENCAO_BIN:-}"
[ -n "$BINARIO" ] && [ -x "$BINARIO" ] || {
  printf 'ERRO: defina MANUTENCAO_BIN com o binário compilado.\n' >&2
  exit 2
}
for ferramenta in docker rclone jq flock; do
  command -v "$ferramenta" >/dev/null 2>&1 || {
    printf 'ERRO: ferramenta ausente: %s\n' "$ferramenta" >&2
    exit 2
  }
done
docker compose version >/dev/null 2>&1 || {
  printf 'ERRO: Docker Compose não está disponível.\n' >&2
  exit 2
}

TMP=$(mktemp -d "${TMPDIR:-/tmp}/frequenciapp-manutencao.XXXXXXXX")
PROJETO="frequenciapp-manutencao-qa-$(date -u +%H%M%S)-$$"
COMPOSE=()
REAL_RCLONE=$(command -v rclone)
GNUPGHOME_ENSAIO=""
GNUPGHOME_RECUPERACAO=""
limpar() {
  status=$?
  set +e
  if [ "${#COMPOSE[@]}" -gt 0 ]; then
    "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1
  fi
  for keyring in "$GNUPGHOME_ENSAIO" "$GNUPGHOME_RECUPERACAO"; do
    if [ -n "$keyring" ] && [ -d "$keyring" ]; then
      gpgconf --homedir "$keyring" --kill all >/dev/null 2>&1
    fi
  done
  rm -rf "$TMP"
  exit "$status"
}
trap limpar EXIT INT TERM

printf '%s\n' '== Preparando Compose de ensaio =='
mkdir -m 700 "$TMP/backup" "$TMP/lock" "$TMP/bin"
cat >"$TMP/compose.yml" <<'YAML'
services:
  db:
    image: postgres:17-alpine
    network_mode: none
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
      - dados:/var/lib/postgresql/data
volumes:
  dados:
YAML
: >"$TMP/app.env"
: >"$TMP/ops.env"
chmod 600 "$TMP/app.env" "$TMP/ops.env"
COMPOSE=(docker compose --project-name "$PROJETO" --project-directory "$TMP" \
  --env-file "$TMP/app.env" --env-file "$TMP/ops.env" -f "$TMP/compose.yml")
printf '[destino]\ntype = local\n' >"$TMP/rclone.conf"
chmod 600 "$TMP/rclone.conf"

TIPO=""
DESTINATARIO=""
CHAVE_PUBLICA=""
IDENTIDADE=""
if command -v age >/dev/null 2>&1 && command -v age-keygen >/dev/null 2>&1; then
  TIPO=age
  age-keygen -o "$TMP/age.txt" >/dev/null 2>&1
  chmod 600 "$TMP/age.txt"
  DESTINATARIO=$(age-keygen -y "$TMP/age.txt")
  IDENTIDADE="$TMP/age.txt"
elif command -v gpg >/dev/null 2>&1 && command -v gpgconf >/dev/null 2>&1; then
  TIPO=gpg
  GNUPGHOME_ENSAIO="$TMP/gnupg"
  mkdir -m 700 "$GNUPGHOME_ENSAIO"
  export GNUPGHOME="$GNUPGHOME_ENSAIO"
  gpg --batch --pinentry-mode loopback --passphrase '' --quick-generate-key \
    'QA Manutencao <qa@escola.exemplo>' rsa2048 encr 0 >/dev/null 2>&1
  gpg --armor --export 'qa@escola.exemplo' >"$TMP/publica.asc"
  chmod 644 "$TMP/publica.asc"
  DESTINATARIO='qa@escola.exemplo'
  CHAVE_PUBLICA="$TMP/publica.asc"
else
  printf 'ERRO: instale age ou gpg para o ensaio.\n' >&2
  exit 2
fi
if [ "$TIPO" = age ]; then
  ID_ARGS=(--identidade "$IDENTIDADE")
  age-keygen -o "$TMP/age-errada.txt" >/dev/null 2>&1
  chmod 600 "$TMP/age-errada.txt"
  ID_ERRADA_ARGS=(--identidade "$TMP/age-errada.txt")
  ENV_ERRADA=()
else
  ID_ARGS=()
  mkdir -m 700 "$TMP/gnupg-vazio"
  ID_ERRADA_ARGS=()
  ENV_ERRADA=(env "GNUPGHOME=$TMP/gnupg-vazio")
fi
EXT="$TIPO"
printf 'Cifra do ensaio: %s\n' "$TIPO"

jq -n \
  --arg dir "$TMP" \
  --arg projeto "$PROJETO" \
  --arg tipo "$TIPO" \
  --arg destinatario "$DESTINATARIO" \
  --arg chave "$CHAVE_PUBLICA" '
  {
    esquema: 1,
    diretorioCompose: $dir,
    arquivosCompose: ["compose.yml"],
    arquivoEnvCompose: ($dir + "/app.env"),
    arquivoEnvOperacao: ($dir + "/ops.env"),
    projeto: $projeto,
    servicoBanco: "db",
    nomeBanco: "frequencia",
    usuarioBanco: "frequencia",
    usuarioRestauracao: "qa_restaurador",
    diretorioBackup: ($dir + "/backup"),
    diretorioEstado: ($dir + "/estado"),
    remoto: ("destino:" + $dir + "/remoto/banco"),
    arquivoRclone: ($dir + "/rclone.conf"),
    caminhoTrava: ($dir + "/lock/manutencao.lock"),
    cifra: ({tipo: $tipo, destinatario: $destinatario} + (if $chave == "" then {} else {arquivoChavePublica: $chave} end)),
    atualizacao: {
      habilitada: false,
      canal: "release",
      release: "ultima",
      referenciaMain: "origin/main",
      permitirMigracoes: false,
      imagem: "exemplo/frequenciapp"
    }
  }' >"$TMP/manutencao.json"
chmod 600 "$TMP/manutencao.json"

ln -s "$REAL_RCLONE" "$TMP/bin/rclone-real"
cat >"$TMP/bin/rclone" <<'BASH'
#!/usr/bin/env bash
set -Eeuo pipefail
base=$(cd "$(dirname "$0")/.." && pwd)
modo=$(cat "$base/rclone-modo" 2>/dev/null || true)
argumentos=" $* "
if [ "$modo" = copia ] && [[ "$argumentos" == *" copy "* && "$argumentos" == *".json"* ]]; then
  rm -f "$base/rclone-modo"
  : >"$base/falha-copia-manifesto"
  exit 1
fi
if [ "$modo" = leitura ] && [[ "$argumentos" == *" cat "* && "$argumentos" == *".json"* ]]; then
  rm -f "$base/rclone-modo"
  : >"$base/falha-manifesto"
  exit 1
fi
exec "$(dirname "$0")/rclone-real" "$@"
BASH
chmod 700 "$TMP/bin/rclone"

manutencao() {
  "$BINARIO" "$@" --config "$TMP/manutencao.json"
}
falhar() {
  printf 'FALHA: %s\n' "$1" >&2
  exit 1
}
exigir_ok() {
  printf '%s' "$1" | jq -e '.ok == true' >/dev/null || falhar "$2"
}
esperar_processo() {
  pid="$1"
  limite="$2"
  i=0
  while kill -0 "$pid" 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -lt "$limite" ] || {
      kill -9 "$pid" 2>/dev/null || true
      falhar "processo $pid não encerrou no prazo"
    }
    sleep 0.1
  done
  wait "$pid"
}

printf '%s\n' '== Subindo PostgreSQL 17 =='
"${COMPOSE[@]}" up -d --wait
"${COMPOSE[@]}" exec -T db psql -U frequencia -d frequencia -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
CREATE ROLE qa_restaurador LOGIN CREATEDB;
CREATE TABLE qa_alunos (
  id integer PRIMARY KEY,
  nome text NOT NULL,
  criado_em timestamptz NOT NULL
);
INSERT INTO qa_alunos VALUES
  (1, 'QA Ana', '2026-12-01T10:00:00Z'),
  (2, 'QA Bruno', '2026-12-01T11:00:00Z'),
  (3, 'QA Carla', '2026-12-01T12:00:00Z');
CREATE TABLE qa_frequencias (
  id integer PRIMARY KEY,
  aluno_id integer NOT NULL REFERENCES qa_alunos(id),
  dia date NOT NULL,
  falta boolean NOT NULL
);
INSERT INTO qa_frequencias VALUES
  (1, 1, '2026-12-01', false),
  (2, 2, '2026-12-01', true),
  (3, 3, '2026-12-02', false);
SQL

printf '%s\n' '== validar-config e primeiro backup =='
exigir_ok "$(manutencao validar-config --json)" 'validar-config falhou'
if ! SAIDA=$(manutencao backup --json); then
  printf '%s\n' "$SAIDA" >&2
  falhar 'backup inicial não concluiu'
fi
exigir_ok "$SAIDA" 'backup inicial falhou'
CONJUNTO=$(printf '%s' "$SAIDA" | jq -er '.dados.conjunto')
[ "$(printf '%s' "$SAIDA" | jq -r '.dados.remotoConfirmado')" = true ] || falhar 'cópia remota inicial não confirmada'
[ "$(printf '%s' "$SAIDA" | jq -r '.dados.tabelaTestemunha.nome')" = qa_alunos ] || falhar 'testemunha inicial inesperada'
MD5_1=$(printf '%s' "$SAIDA" | jq -r '.dados.tabelaTestemunha.md5')
find "$TMP/backup" -maxdepth 1 -type f -exec sh -c 'head -c 5 "$1" 2>/dev/null | grep -q PGDMP' _ {} \; -print | grep -q . && falhar 'há dump claro no backup'
[ -f "$TMP/estado/conjuntos/$CONJUNTO.confirmacao.json" ] || falhar 'confirmação inicial ausente'

printf '%s\n' '== verificação e corrupção remota =='
exigir_ok "$(manutencao verificar --conjunto "$CONJUNTO" --json)" 'verificação local falhou'
exigir_ok "$(manutencao verificar --conjunto "$CONJUNTO" --remoto --json)" 'verificação remota falhou'
DUMP_REMOTO="$TMP/remoto/banco/$CONJUNTO.dump.$EXT"
cp "$DUMP_REMOTO" "$TMP/dump-bom"
printf 'x' | dd of="$DUMP_REMOTO" bs=1 seek=10 conv=notrunc status=none
set +e
SAIDA=$(manutencao verificar --conjunto "$CONJUNTO" --remoto --json 2>/dev/null)
CODIGO=$?
set -e
[ "$CODIGO" -eq 4 ] || falhar "corrupção remota retornou código $CODIGO"
printf '%s' "$SAIDA" | jq -e '.motivo == "divergencia_hash"' >/dev/null || falhar 'corrupção sem divergência'
cp "$TMP/dump-bom" "$DUMP_REMOTO"
exigir_ok "$(manutencao verificar --conjunto "$CONJUNTO" --remoto --json)" 'verificação remota não recuperou'

printf '%s\n' '== testemunha determinística e mudança real de dado =='
"${COMPOSE[@]}" exec -T db psql -U frequencia -d postgres -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
ALTER ROLE frequencia SET DateStyle = 'SQL, DMY';
ALTER ROLE frequencia SET TimeZone = 'America/Sao_Paulo';
ALTER ROLE frequencia SET IntervalStyle = 'sql_standard';
ALTER ROLE frequencia SET extra_float_digits = 0;
SQL
sleep 1
SAIDA=$(manutencao backup --json)
exigir_ok "$SAIDA" 'backup com sessão SQL/DMY falhou'
MD5_SESSAO=$(printf '%s' "$SAIDA" | jq -r '.dados.tabelaTestemunha.md5')
[ "$MD5_1" = "$MD5_SESSAO" ] || falhar 'a testemunha do binário depende dos padrões da sessão'
"${COMPOSE[@]}" exec -T db psql -U frequencia -d postgres -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
ALTER ROLE frequencia SET DateStyle = 'ISO, YMD';
ALTER ROLE frequencia SET TimeZone = 'UTC';
ALTER ROLE frequencia SET IntervalStyle = 'postgres';
ALTER ROLE frequencia SET extra_float_digits = 3;
SQL
sleep 1
SAIDA=$(manutencao backup --json)
exigir_ok "$SAIDA" 'backup com sessão ISO/UTC falhou'
MD5_ISO=$(printf '%s' "$SAIDA" | jq -r '.dados.tabelaTestemunha.md5')
[ "$MD5_1" = "$MD5_ISO" ] || falhar 'a testemunha mudou sem mudar o dado'
"${COMPOSE[@]}" exec -T db psql -U frequencia -d frequencia -v ON_ERROR_STOP=1 -c "UPDATE qa_alunos SET criado_em = '2026-12-02T10:00:00Z' WHERE id = 1;" >/dev/null
sleep 1
SAIDA=$(manutencao backup --json)
exigir_ok "$SAIDA" 'segundo backup falhou'
CONJUNTO2=$(printf '%s' "$SAIDA" | jq -er '.dados.conjunto')
MD5_2=$(printf '%s' "$SAIDA" | jq -r '.dados.tabelaTestemunha.md5')
[ "$MD5_1" != "$MD5_2" ] || falhar 'a testemunha não mudou com o dado'

printf '%s\n' '== falha ao publicar o manifesto preserva o conjunto local =='
sleep 1
MARCADOR_COPIA="$TMP/falha-copia-manifesto"
printf 'copia\n' >"$TMP/rclone-modo"
set +e
PATH="$TMP/bin:$PATH" manutencao backup --json >"$TMP/falha-copia.json" 2>"$TMP/falha-copia.log"
CODIGO=$?
set -e
[ ! -e "$TMP/rclone-modo" ] || falhar 'o modo do dublê rclone não foi consumido'
[ -f "$MARCADOR_COPIA" ] || falhar 'o dublê rclone não registrou a falha de publicação'
[ "$CODIGO" -eq 1 ] || falhar "falha de publicação do manifesto retornou código $CODIGO"
CONJUNTO_PUBLICACAO=$(jq -er '.dados.conjunto' "$TMP/falha-copia.json")
jq -e '.dados.copiaLocal == true and .dados.etapaRemota == "falhou" and .dados.faseRemota == "publicacao_incerta"' "$TMP/falha-copia.json" >/dev/null ||
  falhar 'falha de publicação não preservou o conjunto local'
[ -f "$TMP/backup/$CONJUNTO_PUBLICACAO.json" ] || falhar 'manifesto local ausente após falha de publicação'
[ ! -f "$TMP/estado/conjuntos/$CONJUNTO_PUBLICACAO.confirmacao.json" ] || falhar 'confirmação gravada apesar da falha de publicação'
[ ! -f "$TMP/remoto/banco/$CONJUNTO_PUBLICACAO.json" ] || falhar 'manifesto remoto publicado apesar da falha'
exigir_ok "$(manutencao verificar --conjunto "$CONJUNTO_PUBLICACAO" --json)" 'verificação local do conjunto sem publicação falhou'
set +e
SAIDA=$(manutencao verificar --conjunto "$CONJUNTO_PUBLICACAO" --remoto --json 2>/dev/null)
CODIGO=$?
set -e
[ "$CODIGO" -ne 0 ] || falhar 'verificação remota aceitou conjunto sem manifesto'
set +e
SAIDA=$(manutencao confirmar-remoto --conjunto "$CONJUNTO_PUBLICACAO" --confirmar --json 2>/dev/null)
CODIGO=$?
set -e
[ "$CODIGO" -ne 0 ] || falhar 'confirmar-remoto aceitou conjunto sem manifesto remoto'
[ ! -f "$TMP/estado/conjuntos/$CONJUNTO_PUBLICACAO.confirmacao.json" ] || falhar 'confirmar-remoto gravou confirmação sem manifesto remoto'
SAIDA=$(manutencao situacao --json)
[ "$(printf '%s' "$SAIDA" | jq -r '.dados.ultimo.nome')" = "$CONJUNTO_PUBLICACAO" ] || falhar 'situação não mostra o conjunto sem publicação'
[ "$(printf '%s' "$SAIDA" | jq -r '.dados.ultimo.confirmado')" = false ] || falhar 'conjunto sem publicação apareceu confirmado'
[ "$(printf '%s' "$SAIDA" | jq -r '.dados.ultimoConfirmado.nome')" = "$CONJUNTO2" ] || falhar 'situação omitiu a última confirmação histórica'

printf '%s\n' '== falha na releitura e recuperação pelo mesmo ID =='
sleep 1
MARCADOR="$TMP/falha-manifesto"
printf 'leitura\n' >"$TMP/rclone-modo"
set +e
PATH="$TMP/bin:$PATH" manutencao backup --json >"$TMP/falha-publicacao.json" 2>"$TMP/falha-publicacao.log"
CODIGO=$?
set -e
[ ! -e "$TMP/rclone-modo" ] || falhar 'o modo do dublê rclone não foi consumido'
[ -f "$MARCADOR" ] || falhar 'o dublê rclone não registrou a falha de leitura'
[ "$CODIGO" -eq 1 ] || falhar "falha de releitura retornou código $CODIGO"
CONJUNTO_FALHA=$(jq -er '.dados.conjunto' "$TMP/falha-publicacao.json")
jq -e '.dados.copiaLocal == true and .dados.etapaRemota == "falhou" and .dados.faseRemota == "publicacao_incerta"' "$TMP/falha-publicacao.json" >/dev/null ||
  falhar 'falha de releitura não preservou o conjunto local'
[ -f "$TMP/backup/$CONJUNTO_FALHA.json" ] || falhar 'manifesto do conjunto local ausente'
[ ! -f "$TMP/estado/conjuntos/$CONJUNTO_FALHA.confirmacao.json" ] || falhar 'confirmação gravada apesar da falha'
SAIDA=$(manutencao situacao --json)
[ "$(printf '%s' "$SAIDA" | jq -r '.dados.ultimo.nome')" = "$CONJUNTO_FALHA" ] || falhar 'situação não mostra o conjunto pendente'
[ "$(printf '%s' "$SAIDA" | jq -r '.dados.ultimo.confirmado')" = false ] || falhar 'conjunto pendente apareceu confirmado'
[ "$(printf '%s' "$SAIDA" | jq -r '.dados.ultimoConfirmado.nome')" = "$CONJUNTO2" ] || falhar 'situação omitiu a última confirmação histórica'
exigir_ok "$(manutencao confirmar-remoto --conjunto "$CONJUNTO_FALHA" --confirmar --json)" 'confirmar-remoto não recuperou a publicação'
SAIDA=$(manutencao situacao --json)
[ "$(printf '%s' "$SAIDA" | jq -r '.dados.ultimoConfirmado.nome')" = "$CONJUNTO_FALHA" ] || falhar 'situação não aponta a confirmação recuperada'

printf '%s\n' '== verificação não grava confirmação =='
rm -f "$TMP/estado/conjuntos/$CONJUNTO_FALHA.confirmacao.json"
exigir_ok "$(manutencao verificar --conjunto "$CONJUNTO_FALHA" --remoto --json)" 'verificação remota após falha falhou'
[ ! -f "$TMP/estado/conjuntos/$CONJUNTO_FALHA.confirmacao.json" ] || falhar 'verificar gravou confirmação'
exigir_ok "$(manutencao confirmar-remoto --conjunto "$CONJUNTO_FALHA" --confirmar --json)" 'confirmação explícita final falhou'

printf '%s\n' '== restauração recusa conexão ao banco vivo mesmo sem ACL de tabela =='
if SAIDA=$(manutencao restaurar --conjunto "$CONJUNTO_FALHA" --origem remoto "${ID_ARGS[@]}" --confirmar --json); then
  falhar 'papel com CONNECT herdado de PUBLIC não foi recusado'
else
  [ "$?" -eq 4 ] || falhar "recusa de CONNECT retornou resultado inesperado: $SAIDA"
fi
jq -e '.motivo == "privilegio_excessivo"' <<<"$SAIDA" >/dev/null || falhar 'recusa de CONNECT sem motivo esperado'
"${COMPOSE[@]}" exec -T db psql -U frequencia -d postgres -v ON_ERROR_STOP=1 \
  -c 'REVOKE CONNECT ON DATABASE frequencia FROM PUBLIC;' >/dev/null
if "${COMPOSE[@]}" exec -T db psql -w -U qa_restaurador -d frequencia -tAc 'SELECT 1;' >/dev/null 2>"$TMP/sem-connect.log"; then
  falhar 'o papel de restauração ainda conecta ao banco vivo'
fi
grep -F 'User does not have CONNECT privilege.' "$TMP/sem-connect.log" >/dev/null ||
  falhar 'conexão recusada por motivo diferente de CONNECT'

printf '%s\n' '== restauração local, remota e usuário limitado =='
for origem in local remoto; do
  if ! SAIDA=$(manutencao restaurar --conjunto "$CONJUNTO_FALHA" --origem "$origem" "${ID_ARGS[@]}" --confirmar --json 2>"$TMP/restauracao-$origem.log"); then
    cat "$TMP/restauracao-$origem.log" >&2
    printf '%s\n' "$SAIDA" >&2
    falhar "restauração $origem falhou"
  fi
  exigir_ok "$SAIDA" "restauração $origem falhou"
  SCRATCH=$(printf '%s' "$SAIDA" | jq -er '.dados.scratch')
  [ "$(printf '%s' "$SAIDA" | jq -r '.dados.usuarioRestauracao')" = qa_restaurador ] || falhar "usuário de restauração divergente em $origem"
  [ "$(printf '%s' "$SAIDA" | jq -r '.dados.tabelas.qa_alunos')" -ge 3 ] || falhar "contagem de qa_alunos em $origem"
  [ "$("${COMPOSE[@]}" exec -T db psql -U qa_restaurador -d "$SCRATCH" -tAc 'SELECT count(*) FROM qa_alunos')" -ge 3 ] ||
    falhar "scratch $origem sem os alunos"
done

printf '%s\n' '== restauração sem cópia local do dump, mas com espelho =='
rm -f "$TMP/backup/$CONJUNTO_FALHA.dump.$EXT" "$TMP/backup/$CONJUNTO_FALHA.dump.$EXT.sha256"
SAIDA=$(manutencao restaurar --conjunto "$CONJUNTO_FALHA" --origem remoto "${ID_ARGS[@]}" --confirmar --json)
exigir_ok "$SAIDA" 'restauração remota sem cópia local do dump falhou'
[ "$(printf '%s' "$SAIDA" | jq -r '.dados.origem')" = remoto ] || falhar 'origem remota não usada'

printf '%s\n' '== restauração remota exige espelho local =='
mv "$TMP/backup/$CONJUNTO_FALHA.json" "$TMP/espelho-reserva.json"
set +e
SAIDA=$(manutencao restaurar --conjunto "$CONJUNTO_FALHA" --origem remoto "${ID_ARGS[@]}" --confirmar --json 2>/dev/null)
CODIGO=$?
set -e
mv "$TMP/espelho-reserva.json" "$TMP/backup/$CONJUNTO_FALHA.json"
[ "$CODIGO" -eq 4 ] || falhar "restauração sem espelho retornou $CODIGO"
printf '%s' "$SAIDA" | jq -e '.motivo == "origem_nao_comprovada"' >/dev/null || falhar 'restauração sem espelho sem motivo esperado'

printf '%s\n' '== restauração remota exige evidência de origem do backup =='
mv "$TMP/estado/conjuntos/$CONJUNTO_FALHA.origem.json" "$TMP/origem-reserva.json"
set +e
SAIDA=$(manutencao restaurar --conjunto "$CONJUNTO_FALHA" --origem remoto "${ID_ARGS[@]}" --confirmar --json 2>/dev/null)
CODIGO=$?
set -e
mv "$TMP/origem-reserva.json" "$TMP/estado/conjuntos/$CONJUNTO_FALHA.origem.json"
[ "$CODIGO" -eq 4 ] || falhar "restauração sem evidência de origem retornou $CODIGO"
printf '%s' "$SAIDA" | jq -e '.motivo == "origem_nao_comprovada"' >/dev/null || falhar 'restauração sem evidência de origem sem motivo esperado'

printf '%s\n' '== restauração recusa papel com escrita por coluna no banco vivo =='
"${COMPOSE[@]}" exec -T db psql -U frequencia -d frequencia -v ON_ERROR_STOP=1 \
  -c 'GRANT UPDATE (nome) ON public.qa_alunos TO qa_restaurador; GRANT CONNECT ON DATABASE frequencia TO qa_restaurador;' >/dev/null
set +e
SAIDA=$(manutencao restaurar --conjunto "$CONJUNTO_FALHA" --origem remoto "${ID_ARGS[@]}" --confirmar --json 2>/dev/null)
CODIGO=$?
set -e
"${COMPOSE[@]}" exec -T db psql -U frequencia -d frequencia -v ON_ERROR_STOP=1 \
  -c 'REVOKE UPDATE (nome) ON public.qa_alunos FROM qa_restaurador; REVOKE CONNECT ON DATABASE frequencia FROM qa_restaurador;' >/dev/null
[ "$CODIGO" -eq 4 ] || falhar "restauração com papel de escrita retornou $CODIGO"
printf '%s' "$SAIDA" | jq -e '.motivo == "privilegio_excessivo"' >/dev/null || falhar 'papel com escrita não recusado'

printf '%s\n' '== restauração recusa papel assumível sem herança =='
"${COMPOSE[@]}" exec -T db psql -U frequencia -d frequencia -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
CREATE ROLE qa_grupo NOLOGIN;
GRANT CONNECT ON DATABASE frequencia TO qa_grupo;
GRANT UPDATE (nome) ON public.qa_alunos TO qa_grupo;
GRANT qa_grupo TO qa_restaurador WITH INHERIT FALSE;
SQL
[ "$("${COMPOSE[@]}" exec -T db psql -U frequencia -d postgres -tAc "SELECT pg_has_role('qa_restaurador', 'qa_grupo', 'SET') AND NOT pg_has_role('qa_restaurador', 'qa_grupo', 'USAGE');")" = t ] ||
  falhar 'a fixture não configurou um papel assumível sem herança'
if SAIDA=$(manutencao restaurar --conjunto "$CONJUNTO_FALHA" --origem remoto "${ID_ARGS[@]}" --confirmar --json); then
  falhar 'papel assumível não foi recusado'
else
  [ "$?" -eq 4 ] || falhar "recusa de papel assumível retornou resultado inesperado: $SAIDA"
fi
jq -e '.motivo == "privilegio_excessivo"' <<<"$SAIDA" >/dev/null || falhar 'recusa de papel assumível sem motivo esperado'
"${COMPOSE[@]}" exec -T db psql -U frequencia -d postgres -v ON_ERROR_STOP=1 \
  -c 'REVOKE qa_grupo FROM qa_restaurador;' >/dev/null

printf '%s\n' '== restauração recusa superusuário =='
jq '.usuarioRestauracao = "frequencia"' "$TMP/manutencao.json" >"$TMP/manutencao-super.json"
chmod 600 "$TMP/manutencao-super.json"
set +e
"$BINARIO" restaurar --conjunto "$CONJUNTO_FALHA" --origem remoto "${ID_ARGS[@]}" --confirmar \
  --config "$TMP/manutencao-super.json" --json >"$TMP/super.json" 2>"$TMP/super.log"
CODIGO=$?
set -e
[ "$CODIGO" -eq 4 ] || falhar "restauração com superusuário retornou $CODIGO"
jq -e '.motivo == "privilegio_excessivo"' "$TMP/super.json" >/dev/null || falhar 'superusuário não recusado'

printf '%s\n' '== descarte somente do scratch próprio =='
"${COMPOSE[@]}" exec -T db createdb -U frequencia qa_sentinela
LISTA_ANTES=$("${COMPOSE[@]}" exec -T db psql -U frequencia -d postgres -tAc "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname")
ALUNOS_ANTES=$("${COMPOSE[@]}" exec -T db psql -U frequencia -d frequencia -tAc 'SELECT count(*) FROM qa_alunos')
set +e
"${ENV_ERRADA[@]}" "$BINARIO" restaurar --conjunto "$CONJUNTO_FALHA" --origem remoto "${ID_ERRADA_ARGS[@]}" --confirmar \
  --config "$TMP/manutencao.json" --json >"$TMP/descarte.json" 2>"$TMP/descarte.log"
CODIGO=$?
set -e
[ "$CODIGO" -eq 1 ] || falhar "falha de decifração retornou código $CODIGO"
jq -e '.motivo == "falha_cifra"' "$TMP/descarte.json" >/dev/null || falhar 'falha de decifração sem motivo esperado'
LISTA_DEPOIS=$("${COMPOSE[@]}" exec -T db psql -U frequencia -d postgres -tAc "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname")
[ "$LISTA_ANTES" = "$LISTA_DEPOIS" ] || falhar 'o scratch falho não foi descartado ou outro banco mudou'
[ "$("${COMPOSE[@]}" exec -T db psql -U frequencia -d frequencia -tAc 'SELECT count(*) FROM qa_alunos')" = "$ALUNOS_ANTES" ] ||
  falhar 'o banco em uso mudou após a falha de restauração'

printf '%s\n' '== situação mantém confirmação histórica sem espelho local =='
rm -f "$TMP/backup/$CONJUNTO.json"
SAIDA=$(manutencao situacao --json)
printf '%s' "$SAIDA" | jq -e --arg nome "$CONJUNTO" '.dados.confirmacoes | map(select(.nome == $nome and .espelhoLocal == "ausente")) | length == 1' >/dev/null ||
  falhar 'situação omitiu confirmação histórica sem espelho'
printf '%s' "$SAIDA" | jq -e --arg nome "$CONJUNTO" '.mensagem | contains("Confirmação histórica " + $nome + " sem espelho local")' >/dev/null ||
  falhar 'situação não avisou sobre espelho ausente'

printf '%s\n' '== simulação e trava =='
ANTES=$(find "$TMP/backup" -maxdepth 1 -name '*.json' | wc -l)
SAIDA=$(manutencao backup --simular --json)
exigir_ok "$SAIDA" 'simulação falhou'
[ "$(printf '%s' "$SAIDA" | jq -r '.dados.simulado')" = true ] || falhar 'simulação não informou simulado'
[ "$(find "$TMP/backup" -maxdepth 1 -name '*.json' | wc -l)" -eq "$ANTES" ] || falhar 'simulação criou conjunto'
flock "$TMP/lock/manutencao.lock" -c 'sleep 2' &
PID_TRAVA=$!
sleep 0.2
set +e
SAIDA=$(manutencao backup --json 2>/dev/null)
CODIGO=$?
set -e
[ "$CODIGO" -eq 3 ] || falhar "trava ocupada retornou código $CODIGO"
printf '%s' "$SAIDA" | jq -e '.motivo == "trava_ocupada"' >/dev/null || falhar 'trava sem motivo esperado'
wait "$PID_TRAVA"

printf '%s\n' '== falha do cifrador cancela o produtor no contêiner =='
"${COMPOSE[@]}" exec -T db psql -U frequencia -d frequencia -v ON_ERROR_STOP=1 -c \
  "CREATE TABLE qa_fluxo AS SELECT i, md5(i::text) AS valor FROM generate_series(1, 1000000) i; ALTER TABLE qa_fluxo ADD PRIMARY KEY (i);" >/dev/null
mkdir -m 700 "$TMP/bin-cifra"
cat >"$TMP/bin-cifra/$TIPO" <<'BASH'
#!/usr/bin/env bash
for arg in "$@"; do
  if [ "$arg" = "--encrypt" ]; then
    sleep 0.5
    printf 'falha simulada do cifrador\n' >&2
    exit 1
  fi
done
exec "$FA_CIFRA_REAL" "$@"
BASH
chmod 700 "$TMP/bin-cifra/$TIPO"
REAL_CIFRA=$(command -v "$TIPO")
ANTES_MANIFESTOS=$(find "$TMP/backup" -maxdepth 1 -name '*.json' | wc -l)
ANTES_DUMPS=$(find "$TMP/backup" -maxdepth 1 -name "*.dump.$EXT" | wc -l)
ANTES_CONFIRMACOES=$(find "$TMP/estado/conjuntos" -maxdepth 1 -name '*.confirmacao.json' | wc -l)
set +e
PATH="$TMP/bin-cifra:$PATH" FA_CIFRA_REAL="$REAL_CIFRA" \
  manutencao backup --json >"$TMP/falha-cifra.json" 2>"$TMP/falha-cifra.log"
CODIGO=$?
set -e
[ "$CODIGO" -eq 1 ] || falhar "falha do cifrador retornou código $CODIGO"
jq -e '.motivo == "falha_cifra"' "$TMP/falha-cifra.json" >/dev/null || falhar 'falha do cifrador não foi distinguida do cancelamento do dump'
[ "$(find "$TMP/backup" -maxdepth 1 -name '*.json' | wc -l)" -eq "$ANTES_MANIFESTOS" ] || falhar 'falha do cifrador criou manifesto'
[ "$(find "$TMP/backup" -maxdepth 1 -name "*.dump.$EXT" | wc -l)" -eq "$ANTES_DUMPS" ] || falhar 'falha do cifrador criou dump final'
[ "$(find "$TMP/estado/conjuntos" -maxdepth 1 -name '*.confirmacao.json' | wc -l)" -eq "$ANTES_CONFIRMACOES" ] || falhar 'falha do cifrador criou confirmação'
if find "$TMP/backup" -maxdepth 1 -name '*.partial' | grep -q .; then
  falhar 'falha do cifrador deixou parcial'
fi
if "${COMPOSE[@]}" exec -T db sh -c 'pgrep -x pg_dump >/dev/null || pgrep -x psql >/dev/null'; then
  falhar 'processos do backup permaneceram no contêiner após o cancelamento'
fi
exigir_ok "$(manutencao confirmar-remoto --conjunto "$CONJUNTO_FALHA" --confirmar --json)" 'trava não foi liberada após o cancelamento'

printf '%s\n' '== interrupção SIGKILL do pg_dump em voo =='
ANTES_MANIFESTOS=$(find "$TMP/backup" -maxdepth 1 -name '*.json' | wc -l)
ANTES_DUMPS=$(find "$TMP/backup" -maxdepth 1 -name "*.dump.$EXT" | wc -l)
ANTES_CONFIRMACOES=$(find "$TMP/estado/conjuntos" -maxdepth 1 -name '*.confirmacao.json' | wc -l)
manutencao backup --json >"$TMP/sigkill-saida.json" 2>"$TMP/sigkill-erro.log" &
PID_BACKUP=$!
PID_PGDUMP=""
PROGRESSO_OBSERVADO=0
for _ in $(seq 1 300); do
  PID_PGDUMP=$("${COMPOSE[@]}" exec -T db sh -c 'pgrep -x pg_dump | head -n1' 2>/dev/null || true)
  if [ -n "$PID_PGDUMP" ]; then
    ESCRITO=$("${COMPOSE[@]}" exec -T db sh -c "awk '/^wchar:/ {print \$2}' /proc/$PID_PGDUMP/io 2>/dev/null" || true)
    if [ -n "$ESCRITO" ] && [ "$ESCRITO" -gt 0 ] &&
      find "$TMP/backup" -maxdepth 1 -type f -name '*.partial' -size +4k | grep -q .; then
      PROGRESSO_OBSERVADO=1
      break
    fi
  fi
  sleep 0.1
done
[ "$PROGRESSO_OBSERVADO" -eq 1 ] || {
  kill -9 "$PID_BACKUP" 2>/dev/null || true
  falhar 'progresso do pg_dump não foi observado antes do SIGKILL'
}
"${COMPOSE[@]}" exec -T db kill -KILL "$PID_PGDUMP" || falhar 'não foi possível enviar SIGKILL ao pg_dump'
for _ in $(seq 1 100); do
  if ! "${COMPOSE[@]}" exec -T db sh -c "kill -0 $PID_PGDUMP 2>/dev/null"; then
    break
  fi
  sleep 0.1
done
if "${COMPOSE[@]}" exec -T db sh -c "kill -0 $PID_PGDUMP 2>/dev/null"; then
  falhar 'pg_dump continuou em execução após o SIGKILL'
fi
set +e
esperar_processo "$PID_BACKUP" 300
CODIGO=$?
set -e
[ "$CODIGO" -eq 1 ] || falhar "backup após SIGKILL retornou $CODIGO"
jq -e '.motivo == "falha_dump" and .dados.statusProdutor == 137' "$TMP/sigkill-saida.json" >/dev/null ||
  falhar 'SIGKILL não produziu falha_dump com o estado de saída do produtor sinalizado'
[ "$(find "$TMP/backup" -maxdepth 1 -name '*.json' | wc -l)" -eq "$ANTES_MANIFESTOS" ] || falhar 'SIGKILL criou manifesto'
[ "$(find "$TMP/backup" -maxdepth 1 -name "*.dump.$EXT" | wc -l)" -eq "$ANTES_DUMPS" ] || falhar 'SIGKILL criou dump final'
[ "$(find "$TMP/estado/conjuntos" -maxdepth 1 -name '*.confirmacao.json' | wc -l)" -eq "$ANTES_CONFIRMACOES" ] || falhar 'SIGKILL criou confirmação'
if find "$TMP/backup" -maxdepth 1 -name '*.partial' | grep -q .; then
  falhar 'SIGKILL deixou parcial após o encerramento'
fi
if "${COMPOSE[@]}" exec -T db sh -c 'pgrep -x pg_dump >/dev/null || pgrep -x psql >/dev/null'; then
  falhar 'processos do backup permaneceram no contêiner após o SIGKILL'
fi
[ "$("${COMPOSE[@]}" exec -T db psql -U frequencia -d frequencia -Atc "SELECT count(*) FROM pg_stat_activity WHERE application_name LIKE 'frequenciapp-man-%';")" = 0 ] ||
  falhar 'uma sessão PostgreSQL da manutenção permaneceu após o SIGKILL'
if find "$TMP/backup" -maxdepth 1 -type f -exec sh -c 'head -c 5 "$1" 2>/dev/null | grep -q PGDMP' _ {} \; -print | grep -q .; then
  falhar 'SIGKILL deixou dump claro'
fi
exigir_ok "$(manutencao confirmar-remoto --conjunto "$CONJUNTO_FALHA" --confirmar --json)" 'trava não foi liberada após o SIGKILL'

printf '%s\n' '== despacho do restore não observável mantém scratch e pendência =='
# O dublê perde um único despacho antes de confirmar início. A consulta de
# término, a criação do scratch e as sondas continuam no PostgreSQL real.
REAL_DOCKER=$(command -v docker)
CID=$("${COMPOSE[@]}" ps -q --no-trunc db)
mkdir -m 700 "$TMP/bin-despacho"
printf '%s\n' "$REAL_DOCKER" "$CID" >"$TMP/bin-despacho/alvo"
cat >"$TMP/bin-despacho/docker" <<'BASH'
#!/usr/bin/env bash
set -euo pipefail
pasta=${0%/*}
{
  read -r real
  read -r alvo
} <"$pasta/alvo"
if [ -f "$pasta/oid-divergente" ]; then
  argumentos=("$@")
  if [ "$1" = exec ]; then
    for i in "${!argumentos[@]}"; do
      if [[ "${argumentos[$i]}" == oid=* ]]; then
        printf '%s\n' "${argumentos[$i]#oid=}" >"$pasta/oid-observado"
        argumentos[$i]=oid=1
      fi
    done
  fi
  exec "$real" "${argumentos[@]}"
fi
if [ "$1" = exec ]; then
  token=''
  cid=''
  for arg; do
    case "$arg" in
      PGAPPNAME=*) token=${arg#PGAPPNAME=} ;;
      "$alvo") cid=$arg ;;
      pg_restore)
        printf '%s %s\n' "$cid" "$token" >"$pasta/despacho"
        exit 74
        ;;
    esac
  done
fi
exec "$real" "$@"
BASH
chmod 700 "$TMP/bin-despacho/docker"
if PATH="$TMP/bin-despacho:$PATH" \
  manutencao restaurar --conjunto "$CONJUNTO_FALHA" --origem remoto "${ID_ARGS[@]}" --confirmar --json >"$TMP/despacho.json"; then
  falhar 'restore aceitou despacho sem confirmação'
else
  [ "$?" -eq 1 ] || {
    jq -c '{codigo, motivo, mensagem}' "$TMP/despacho.json" >&2
    falhar 'restore sem prova não retornou código operacional'
  }
fi
PENDENCIA=$(jq -er '.dados.pendencia' "$TMP/despacho.json")
SCRATCH=$(jq -er '.dados.scratch' "$TMP/despacho.json")
TENTATIVA=$(jq -er '.dados.tentativa' "$TMP/despacho.json")
[ "$PENDENCIA" = "$TMP/estado/tentativa-pendente.json" ] || falhar 'pendência não reside no estado persistente'
jq -e --arg cid "$CID" '.motivo == "estado_incerto" and .dados.conteiner == $cid' "$TMP/despacho.json" >/dev/null ||
  falhar 'resultado incerto sem vínculo ao contêiner'
read -r CID_DESPACHO TOKEN_DESPACHO <"$TMP/bin-despacho/despacho"
[[ "$CID_DESPACHO" == "$CID" && "$TOKEN_DESPACHO" == "$TENTATIVA-"* ]] || falhar 'o despacho não usou a identidade da tentativa'
jq -e --arg tentativa "$TENTATIVA" --arg scratch "$SCRATCH" '.tentativa == $tentativa and .scratch == $scratch' "$PENDENCIA" >/dev/null ||
  falhar 'registro durável não correlaciona tentativa e scratch'
if ! "${COMPOSE[@]}" exec -T db sh -es -- "$TENTATIVA" <<'SH'
for arquivo in /tmp/"$1"-*/fim; do
  [ ! -f "$arquivo" ] || exit 0
done
exit 1
SH
then
  falhar 'uma tentativa incerta perdeu os recibos dos comandos já observados'
fi
[ "$("${COMPOSE[@]}" exec -T db psql -U qa_restaurador -d "$SCRATCH" -Atc "SELECT count(*) FROM pg_tables WHERE schemaname = 'public';")" = 0 ] ||
  falhar 'scratch da tentativa incerta não permaneceu vazio e acessível'
if manutencao backup --json >"$TMP/repeticao.json"; then
  falhar 'pendência não impediu novo backup'
else
  [ "$?" -eq 1 ] || falhar 'pendência não retornou código operacional'
fi
jq -e --arg pendencia "$PENDENCIA" '.motivo == "estado_incerto" and .dados.pendencia == $pendencia' "$TMP/repeticao.json" >/dev/null ||
  falhar 'novo backup não informou a mesma pendência'
jq -e --arg pendencia "$PENDENCIA" '.dados.pendencia == $pendencia' <<<"$(manutencao situacao --json)" >/dev/null ||
  falhar 'situação não informou a pendência de manutenção'

printf '%s\n' '== recuperação em instância nova sem o banco e os arquivos da origem =='
CUSTODIA="$TMP/custodia"
RECUPERACAO="$TMP/recuperacao"
mkdir -m 700 "$CUSTODIA" "$RECUPERACAO" "$RECUPERACAO/backup" "$RECUPERACAO/lock" \
  "$RECUPERACAO/estado" "$RECUPERACAO/estado/conjuntos"
# A custódia é independente do rclone: recebe só metadados locais e a chave.
install -m 600 "$TMP/backup/$CONJUNTO_FALHA.json" "$CUSTODIA/"
install -m 600 "$TMP/estado/conjuntos/$CONJUNTO_FALHA.origem.json" "$TMP/estado/conjuntos/$CONJUNTO_FALHA.confirmacao.json" "$CUSTODIA/"
install -m 600 "$TMP/rclone.conf" "$RECUPERACAO/rclone.conf"
install -m 600 "$TMP/compose.yml" "$TMP/app.env" "$TMP/ops.env" "$RECUPERACAO/"
if [ "$TIPO" = age ]; then
  install -m 600 "$IDENTIDADE" "$CUSTODIA/age.txt"
  ID_ARGS=(--identidade "$CUSTODIA/age.txt")
  rm -- "$IDENTIDADE"
else
  GNUPGHOME_RECUPERACAO="$CUSTODIA/gnupg"
  mkdir -m 700 "$GNUPGHOME_RECUPERACAO"
  gpg --batch --export-secret-keys "$DESTINATARIO" |
    gpg --batch --homedir "$GNUPGHOME_RECUPERACAO" --import >/dev/null 2>"$TMP/gpg-recuperacao.log"
  install -m 644 "$CHAVE_PUBLICA" "$RECUPERACAO/publica.asc"
  gpgconf --homedir "$GNUPGHOME_ENSAIO" --kill all
  rm -r -- "$GNUPGHOME_ENSAIO"
  export GNUPGHOME="$GNUPGHOME_RECUPERACAO"
fi
jq --arg dir "$RECUPERACAO" '
  .diretorioCompose = $dir | .arquivoEnvCompose = ($dir + "/app.env") | .arquivoEnvOperacao = ($dir + "/ops.env") |
  .diretorioBackup = ($dir + "/backup") | .diretorioEstado = ($dir + "/estado") |
  .caminhoTrava = ($dir + "/lock/manutencao.lock") | .arquivoRclone = ($dir + "/rclone.conf") |
  if .cifra.tipo == "gpg" then .cifra.arquivoChavePublica = ($dir + "/publica.asc") else . end
' "$TMP/manutencao.json" >"$RECUPERACAO/manutencao.json"
chmod 600 "$RECUPERACAO/manutencao.json"

"${COMPOSE[@]}" down -v --remove-orphans
[ -z "$(docker ps -aq --no-trunc --filter "label=com.docker.compose.project=$PROJETO")" ] || falhar 'a origem não saiu do daemon'
[ -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$PROJETO")" ] || falhar 'o volume de origem continua acessível'
rm -r -- "$TMP/backup" "$TMP/estado" "$TMP/lock"
rm -- "$TMP/manutencao.json" "$TMP/compose.yml" "$TMP/app.env" "$TMP/ops.env" "$TMP/rclone.conf"
COMPOSE=(docker compose --project-name "$PROJETO" --project-directory "$RECUPERACAO" \
  --env-file "$RECUPERACAO/app.env" --env-file "$RECUPERACAO/ops.env" -f "$RECUPERACAO/compose.yml")
"${COMPOSE[@]}" up -d --wait
CID_RECUPERACAO=$("${COMPOSE[@]}" ps -q --no-trunc db)
[[ -n "$CID_RECUPERACAO" && "$CID_RECUPERACAO" != "$CID" ]] || falhar 'o destino não é um contêiner novo'
[ "$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$CID_RECUPERACAO")" = none ] || falhar 'o destino não está isolado da rede'
"${COMPOSE[@]}" exec -T db psql -U frequencia -d postgres -v ON_ERROR_STOP=1 \
  -c 'CREATE ROLE qa_restaurador LOGIN CREATEDB; REVOKE CONNECT ON DATABASE frequencia FROM PUBLIC;' >/dev/null
[ "$("${COMPOSE[@]}" exec -T db psql -U frequencia -d frequencia -Atc "SELECT count(*) FROM pg_tables WHERE schemaname = 'public';")" = 0 ] ||
  falhar 'o volume novo já contém dados de origem'
RECUPERAR=("$BINARIO" --config "$RECUPERACAO/manutencao.json")
exigir_ok "$("${RECUPERAR[@]}" verificar --remoto --conjunto "$CONJUNTO_FALHA" --json)" 'transporte remoto indisponível na recuperação'
[ -z "$(find "$RECUPERACAO/backup" "$RECUPERACAO/estado" -type f -print)" ] || falhar 'verificar materializou arquivos locais'
if SAIDA=$("${RECUPERAR[@]}" restaurar --conjunto "$CONJUNTO_FALHA" --origem remoto "${ID_ARGS[@]}" --confirmar --json); then
  falhar 'integridade remota sem custódia foi confundida com procedência'
else
  [ "$?" -eq 4 ] || falhar "recusa de ausência de custódia retornou resultado inesperado: $SAIDA"
fi
jq -e '.motivo == "origem_remota_nao_confirmada"' <<<"$SAIDA" >/dev/null || falhar 'ausência de custódia sem motivo esperado'
install -m 600 "$CUSTODIA/$CONJUNTO_FALHA.json" "$RECUPERACAO/backup/"
install -m 600 "$CUSTODIA/$CONJUNTO_FALHA.origem.json" "$CUSTODIA/$CONJUNTO_FALHA.confirmacao.json" "$RECUPERACAO/estado/conjuntos/"
SAIDA=$("${RECUPERAR[@]}" restaurar --conjunto "$CONJUNTO_FALHA" --origem remoto "${ID_ARGS[@]}" --confirmar --json) ||
  falhar "restauração com custódia independente falhou: $SAIDA"
jq -e --slurpfile espelho "$CUSTODIA/$CONJUNTO_FALHA.json" '
  .ok and .dados.origem == "remoto" and .dados.tabelas == $espelho[0].tabelas and
  .dados.tabelaTestemunha == $espelho[0].tabelaTestemunha and .dados.tabelaTestemunha != null
' <<<"$SAIDA" >/dev/null || falhar 'contagens ou testemunha da recuperação não conferem com a custódia'
SCRATCH=$(jq -er '.dados.scratch' <<<"$SAIDA")
[ "$("${COMPOSE[@]}" exec -T db psql -U qa_restaurador -d "$SCRATCH" -Atc "SELECT nome = 'QA Ana' AND criado_em = TIMESTAMPTZ '2026-12-02T10:00:00Z' FROM public.qa_alunos WHERE id = 1;")" = t ] ||
  falhar 'o scratch do contêiner novo não contém o dado esperado'
[ -z "$(find "$RECUPERACAO/backup" -type f -name '*.dump.*' -print)" ] || falhar 'a recuperação usou um dump local'

printf '%s\n' '== descarte com identidade inconclusiva preserva o scratch =='
: >"$TMP/bin-despacho/oid-divergente"
if SAIDA=$(PATH="$TMP/bin-despacho:$PATH" "${ENV_ERRADA[@]}" "${RECUPERAR[@]}" \
  restaurar --conjunto "$CONJUNTO_FALHA" --origem remoto "${ID_ERRADA_ARGS[@]}" --confirmar --json); then
  falhar 'descarte com OID divergente foi tratado como sucesso'
else
  [ "$?" -eq 1 ] || falhar "descarte inconclusivo retornou resultado inesperado: $SAIDA"
fi
jq -e '.motivo == "estado_incerto"' <<<"$SAIDA" >/dev/null || falhar 'identidade inconclusiva sem motivo esperado'
SCRATCH=$(jq -er '.dados.scratch' <<<"$SAIDA")
RESERVA=$(jq -er '.dados.scratchDescarte' <<<"$SAIDA")
OID_OBSERVADO=$(<"$TMP/bin-despacho/oid-observado")
[[ "$OID_OBSERVADO" =~ ^[0-9]+$ && "$OID_OBSERVADO" != 1 ]] || falhar 'a divergência de OID não foi injetada'
[ "$("${COMPOSE[@]}" exec -T db psql -U frequencia -d postgres -Atc "SELECT oid FROM pg_database WHERE datname = '$SCRATCH';")" = "$OID_OBSERVADO" ] ||
  falhar 'a recusa alterou ou apagou o scratch original'
[ "$("${COMPOSE[@]}" exec -T db psql -U frequencia -d postgres -Atc "SELECT count(*) FROM pg_database WHERE datname = '$RESERVA';")" = 0 ] ||
  falhar 'a recusa deixou um banco renomeado para descarte'

printf '%s\n' 'Ensaio de manutenção concluído.'
