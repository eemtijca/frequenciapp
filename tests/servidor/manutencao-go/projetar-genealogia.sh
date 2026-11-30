#!/usr/bin/env bash
# Cria os dois filhos Git do ensaio em um repositório sem remotos persistentes.
set -euo pipefail
umask 077
[[ $# == 2 && $1 == /* && $2 == /* && -d $2 && ! -L $2 && ! -e $2/genealogia.git && ! -L $2/genealogia.git ]]
[[ $(/usr/bin/stat -c '%u:%a' -- "$2") == "$EUID:700" ]]
repo=$1
projecao=$2/genealogia.git

git_limpo() {
  /usr/bin/env -i PATH=/usr/bin:/bin HOME=/nonexistent LC_ALL=C GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
    GIT_ALLOW_PROTOCOL=file GIT_TERMINAL_PROMPT=0 GIT_NO_REPLACE_OBJECTS=1 \
    GIT_AUTHOR_NAME='Fixture FrequenciApp' GIT_AUTHOR_EMAIL=fixture@frequenciapp.invalid GIT_AUTHOR_DATE=2026-01-01T00:00:00Z \
    GIT_COMMITTER_NAME='Fixture FrequenciApp' GIT_COMMITTER_EMAIL=fixture@frequenciapp.invalid GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
    /usr/bin/git -c core.hooksPath=/dev/null "$@"
}

base=$(git_limpo -C "$repo" rev-parse --verify 'HEAD^{commit}')
[[ $base =~ ^[0-9a-f]{40}$ ]]
git_limpo init --quiet --bare --object-format=sha1 --template= "$projecao"
git_projecao() { git_limpo --git-dir="$projecao" "$@"; }
git_projecao fetch --quiet --depth=1 --no-tags --no-recurse-submodules --no-write-fetch-head -- "$repo" "$base"
arvore=$(git_projecao rev-parse --verify "$base^{tree}")
# Só a revisão compilada muda na fixture. As três revisões usam a mesma árvore.
intermediaria=$(git_projecao commit-tree "$arvore" -p "$base" -m 'Ensaia a primeira troca exclusiva do app')
final=$(git_projecao commit-tree "$arvore" -p "$intermediaria" -m 'Ensaia a segunda troca exclusiva do app')
git_projecao update-ref refs/heads/base "$base"
git_projecao update-ref refs/heads/ensaio "$final"
git_projecao cat-file blob "$base:tests/servidor/manutencao-go/app/main.go" > "$2/app-genealogia.go"
printf '%s %s %s\n' "$base" "$intermediaria" "$final"
