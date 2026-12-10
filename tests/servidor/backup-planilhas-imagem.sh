#!/usr/bin/env bash
# Exerce o ciclo real do backup de planilhas no contêiner construído, com rclone local.
set -euo pipefail
umask 077

imagem="${BACKUP_IMAGE:-frequenciapp-backup:teste}"
tmp=$(mktemp -d)
limpar() {
  chmod -R u+rwX "$tmp" 2>/dev/null || true
  rm -rf "$tmp"
}
trap limpar EXIT

mkdir -p "$tmp/origem" "$tmp/destino" "$tmp/local"
chmod 777 "$tmp" "$tmp/origem" "$tmp/destino" "$tmp/local"
printf 'coluna;valor\nfrequencia;presente\n' >"$tmp/origem/planilha.csv"
printf 'notas sintéticas do ensaio\n' >"$tmp/origem/notas.txt"
cat >"$tmp/rclone.conf" <<'EOF'
[origem]
type = local

[destino]
type = local
EOF
chmod 600 "$tmp/rclone.conf"

chave="chave-sintetica-do-ensaio-backup-planilhas"
saida=$(docker run --rm --network none \
  --user "$(id -u):$(id -g)" \
  -v "$tmp:/dados" \
  -e "BACKUP_ORIGEM=origem:/dados/origem" \
  -e "BACKUP_DESTINO=destino:/dados/destino" \
  -e "BACKUP_CHAVE=$chave" \
  -e "BACKUP_RCLONE_CONFIG=/dados/rclone.conf" \
  -e "BACKUP_PLANILHAS_DIR=/dados/local" \
  -e "BACKUP_PLANILHAS_LOCAL=true" \
  -e "HOME=/tmp" \
  "$imagem")

arquivo=$(printf '%s' "$saida" | head -n 1 | node -e 'let d="";process.stdin.on("data",(b)=>{d+=b});process.stdin.on("end",()=>{process.stdout.write(JSON.parse(d).arquivo)})')
sha=$(printf '%s' "$saida" | head -n 1 | node -e 'let d="";process.stdin.on("data",(b)=>{d+=b});process.stdin.on("end",()=>{process.stdout.write(JSON.parse(d).sha256)})')
test -n "$arquivo" && test -n "$sha"
test -f "$tmp/destino/$arquivo"
test -f "$tmp/destino/$arquivo.confirmado.json"
test -f "$tmp/local/$arquivo"
test -f "$tmp/local/$arquivo.confirmado.json"
test "$(sha256sum "$tmp/destino/$arquivo" | cut -d" " -f1)" = "$sha"
test "$(sha256sum "$tmp/local/$arquivo" | cut -d" " -f1)" = "$sha"
cmp "$tmp/destino/$arquivo" "$tmp/local/$arquivo"

conferencia=$(docker run --rm --network none \
  --user "$(id -u):$(id -g)" \
  -v "$tmp:/dados:ro" \
  -e "BACKUP_CHAVE=$chave" \
  --entrypoint node \
  "$imagem" backup-planilhas/backup-externo.mjs --conferir "/dados/destino/$arquivo")
printf '%s' "$conferencia" | grep -q '"ok":true'

echo "backup-planilhas-imagem: ciclo concluído ($arquivo)"
