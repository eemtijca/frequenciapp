#!/usr/bin/env bash
# Materializa a genealogia sintética e compila os binários, sem iniciar o runner.
set -euo pipefail
umask 077
[[ $# == 1 && $1 == /* && -d $1 && $(/usr/bin/realpath -e -- "$1") == "$1" &&
   $(/usr/bin/stat -c '%u:%a' -- "$1") == "$EUID:700" ]]
work=$1
( shopt -s dotglob nullglob; entradas=("$work"/*); [[ ${#entradas[@]} == 0 ]] )
repo=$(cd -- "$(dirname -- "$0")/../../.." && pwd -P)
git_limpo() {
  /usr/bin/env -i PATH=/usr/bin:/bin HOME=/nonexistent LC_ALL=C GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
    GIT_ALLOW_PROTOCOL= GIT_TERMINAL_PROMPT=0 GIT_NO_REPLACE_OBJECTS=1 \
    GIT_AUTHOR_NAME='Fixture FrequenciApp' GIT_AUTHOR_EMAIL=fixture@frequenciapp.invalid GIT_AUTHOR_DATE=2026-01-01T00:00:00Z \
    GIT_COMMITTER_NAME='Fixture FrequenciApp' GIT_COMMITTER_EMAIL=fixture@frequenciapp.invalid GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
    /usr/bin/git -c core.hooksPath=/dev/null "$@"
}
gitdir=$work/primeiro-pai.git
git_limpo init --quiet --bare --object-format=sha1 --template= "$gitdir"
g() { git_limpo --git-dir="$gitdir" "$@"; }
blob() { printf '%s\n' "$1" | g hash-object -w --stdin; }
migracao() { printf '100644 blob %s\tmigration.sql\n' "$1" | g mktree; }
base_sql=$(blob 'CREATE TABLE "series" ("id" text PRIMARY KEY, "nome" text NOT NULL, "ordem" integer NOT NULL);')
aditivo=$(blob 'ALTER TABLE "series" ADD COLUMN "nota_qa" INTEGER;')
nao_aditivo=$(blob 'ALTER TABLE "series" DROP COLUMN "ordem";')
historico=$(migracao "$base_sql")
app=$(g hash-object -w -- "$repo/tests/servidor/manutencao-go/app/main.go")
arvore() {
  local migracoes prisma
  migracoes=$({
    printf '040000 tree %s\t20260101000000_base_qa\n' "$historico"
    if [[ $# == 1 ]]; then printf '040000 tree %s\t20260102000000_alteracao_qa\n' "$(migracao "$1")"; fi
  } | g mktree)
  prisma=$(printf '040000 tree %s\tmigrations\n' "$migracoes" | g mktree)
  printf '100644 blob %s\tapp.go\n040000 tree %s\tprisma\n' "$app" "$prisma" | g mktree
}
base=$(g commit-tree "$(arvore)" -m 'Cria a base sintética')
arvore_alvo=$(arvore "$aditivo")
alvo=$(g commit-tree "$arvore_alvo" -p "$base" -m 'Adiciona uma coluna anulável')
outro_pai=$(g commit-tree "$(arvore)" -p "$base" -m 'Cria um salto intermediário sem DDL')
fora=$(g commit-tree "$arvore_alvo" -p "$outro_pai" -m 'Repete a árvore com primeiro pai diferente')
destrutivo=$(g commit-tree "$(arvore "$nao_aditivo")" -p "$base" -m 'Propõe DDL fora da política')
g update-ref refs/heads/base "$base"
g update-ref refs/heads/alvo "$alvo"
g update-ref refs/heads/fora-do-primeiro-pai "$fora"
g update-ref refs/heads/fora-da-politica "$destrutivo"
g symbolic-ref HEAD refs/heads/base
export CGO_ENABLED=0 GOENV=off GOFLAGS= GOPROXY=off GOSUMDB=off GOTOOLCHAIN=local GOWORK=off
for rev in "$base" "$alvo"; do
  g cat-file blob "$rev:app.go" > "$work/app-fonte.go"
  go build -trimpath -buildvcs=false -ldflags "-X main.revisao=$rev -X main.postgres=primeiro-pai" -o "$work/app-$rev" "$work/app-fonte.go"
done
rm -- "$work/app-fonte.go"
bash "$repo/tests/servidor/manutencao-go/compilar-ciclo.sh" "$repo/infra/servidor/manutencao" "$work"
printf '%s %s\n' "$base" "$alvo"
