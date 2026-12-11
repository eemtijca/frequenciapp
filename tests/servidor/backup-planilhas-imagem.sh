#!/usr/bin/env bash
# Exerce o ciclo real do backup de planilhas no contêiner construído, com rclone local.
set -euo pipefail
umask 077

imagem="${BACKUP_IMAGE:-frequenciapp-backup:teste}"
entrada="${BACKUP_ENTRADA:-padrao}"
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
printf 'backup-planilhas-imagem: imagem %s id %s entrada %s\n' \
  "$imagem" \
  "$(docker image inspect --format '{{.Id}}' "$imagem")" \
  "$entrada"
comando=()
if [ "$entrada" = "antiga" ]; then
  # Mesmo despacho dos manifestos atuais (serviço Compose e CronJob): a ponte
  # do caminho antigo, sobreposta à imagem-base do aplicativo.
  comando=(--entrypoint /bin/bash "$imagem" scripts/servidor/backup-planilhas-interno.sh)
else
  comando=("$imagem")
fi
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
  "${comando[@]}")

arquivo=$(printf '%s' "$saida" | head -n 1 | node -e 'let d="";process.stdin.on("data",(b)=>{d+=b});process.stdin.on("end",()=>{process.stdout.write(JSON.parse(d).arquivo)})')
sha=$(printf '%s' "$saida" | head -n 1 | node -e 'let d="";process.stdin.on("data",(b)=>{d+=b});process.stdin.on("end",()=>{process.stdout.write(JSON.parse(d).sha256)})')
bytes=$(printf '%s' "$saida" | head -n 1 | node -e 'let d="";process.stdin.on("data",(b)=>{d+=b});process.stdin.on("end",()=>{process.stdout.write(String(JSON.parse(d).bytes))})')
test -n "$arquivo" && test -n "$sha" && test -n "$bytes"
test -f "$tmp/destino/$arquivo"
test -f "$tmp/destino/$arquivo.confirmado.json"
test -f "$tmp/local/$arquivo"
test -f "$tmp/local/$arquivo.confirmado.json"
test "$(sha256sum "$tmp/destino/$arquivo" | cut -d" " -f1)" = "$sha"
test "$(sha256sum "$tmp/local/$arquivo" | cut -d" " -f1)" = "$sha"
test "$(stat -c %s "$tmp/destino/$arquivo")" = "$bytes"
test "$(stat -c %s "$tmp/local/$arquivo")" = "$bytes"
cmp "$tmp/destino/$arquivo" "$tmp/local/$arquivo"
cmp "$tmp/destino/$arquivo.confirmado.json" "$tmp/local/$arquivo.confirmado.json"
for recibo in "$tmp/destino/$arquivo.confirmado.json" "$tmp/local/$arquivo.confirmado.json"; do
  node --input-type=module -e '
    import fs from "node:fs";
    const [arquivo, sha, bytes, caminho] = process.argv.slice(1);
    const recibo = JSON.parse(fs.readFileSync(caminho, "utf8"));
    if (recibo.arquivo !== arquivo || recibo.sha256 !== sha || recibo.bytes !== Number(bytes)) {
      console.error("recibo divergente", caminho, recibo);
      process.exit(1);
    }
  ' "$arquivo" "$sha" "$bytes" "$recibo"
done

conferencia=$(docker run --rm --network none \
  --user "$(id -u):$(id -g)" \
  -v "$tmp:/dados:ro" \
  -e "BACKUP_CHAVE=$chave" \
  --entrypoint node \
  "$imagem" backup-planilhas/backup-externo.mjs --conferir "/dados/destino/$arquivo")
printf '%s' "$conferencia" | grep -q '"ok":true'

echo "backup-planilhas-imagem: ciclo concluído ($arquivo, entrada $entrada, recibos conferidos)"
