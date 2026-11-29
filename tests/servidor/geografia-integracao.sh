#!/bin/bash
# Executa os motores reais com massa sintética num Docker reservado ao ensaio.
set -Eeuo pipefail
umask 077
unset DOCKER_CONTEXT
: "${GEO_QA_SOCKET:?informe o socket exclusivo do daemon de ensaio}"
: "${GEO_QA_DADOS_DAEMON:?informe o diretório de dados isolado do daemon}"
: "${GEO_QA_TRABALHO:?informe um diretório privado e gravável para este ensaio}"
[[ $GEO_QA_SOCKET == /* && -S $GEO_QA_SOCKET && ! -L $GEO_QA_SOCKET ]]
case "${1:-}" in
  "")
    [[ $# == 0 && $(stat -c %u "$GEO_QA_SOCKET") == "$(id -u)" ]]
    ;;
  --github-hosted)
    # Só o job dedicado pode selecionar o Engine da VM efêmera.
    [[ $# == 1 && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
      $GEO_QA_SOCKET == /var/run/docker.sock && $(stat -c %u "$GEO_QA_SOCKET") == 0 &&
      $GEO_QA_DADOS_DAEMON == /var/lib/docker && -n ${RUNNER_TEMP:-} && -d $RUNNER_TEMP ]]
    runner_temp=$(realpath -e -- "$RUNNER_TEMP")
    [[ $(realpath -e -- "$GEO_QA_TRABALHO") == "$runner_temp"/geografia.* ]]
    ;;
  *) printf '%s\n' 'Modo de ensaio desconhecido.' >&2; exit 2 ;;
esac
export DOCKER_HOST="unix://$GEO_QA_SOCKET"
[[ $(docker info --format '{{.DockerRootDir}}') == "$GEO_QA_DADOS_DAEMON" ]]
seguranca=$(docker info --format '{{json .SecurityOptions}}')
case "${1:-}" in
  "") [[ $seguranca == *'name=rootless'* ]] ;;
  --github-hosted)
    [[ $seguranca != *'name=rootless'* ]]
    redes_iniciais=$(docker network ls --filter type=custom --format '{{.ID}}')
    volumes_iniciais=$(docker volume ls --format '{{.Name}}')
    [[ -z $redes_iniciais && -z $volumes_iniciais ]]
    ;;
esac
inicio=$(docker ps -aq)
[[ -z $inicio ]] || { printf '%s\n' 'O daemon de ensaio deve começar sem contêineres.' >&2; exit 2; }
repo=$(cd "$(dirname -- "$0")/../.." && pwd -P)
receita="$repo/infra/servidor/geografia"
fixture="$repo/tests/servidor/geografia"
raiz=$(realpath -e -- "$GEO_QA_TRABALHO")
[[ $(stat -c '%u:%a' "$raiz") == "$(id -u):700" ]]
work=$(mktemp -d "$raiz/ensaio.XXXXXXXX")
inode=$(stat -c '%d:%i' "$work")
sufixo=${work##*.}
sufixo=${sufixo,,}
app="app-qa-$sufixo"
node_img='node:26.13.1-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1'
selecionar() {
  local grupo=$1
  projeto="geografia-qa-$sufixo-$grupo"
  export GEO_HOST="geo-$sufixo-$grupo.qa.test" GEO_REDE="$projeto" GEO_DADOS="$work/geracao-$grupo"
  export GEO_CERTIFICADO="$work/certificado-$grupo.pem" GEO_CHAVE="$work/chave-$grupo.pem"
  compose=(docker compose --env-file /dev/null -p "$projeto" -f "$receita/compose.yml")
}
selecionar a
nom=$("${compose[@]}" config --images | grep '/nominatim:')
declare -A redes=() conts=()
externa=
limpar() {
  local status=$? grupo id membros resto dados ok=1
  trap - EXIT INT TERM
  for grupo in a b; do
    id=${redes[$grupo]:-}
    [[ -n $id ]] || continue
    selecionar "$grupo"
    if ! membros=$(docker network inspect --format '{{.Id}} {{.Name}}' "$id") || [[ $membros != "$id $GEO_REDE" ]]; then
      ok=0; continue
    fi
    if ! resto=$(docker ps -aq --no-trunc --filter "label=com.docker.compose.project=$projeto" | sort) ||
      [[ $resto != "${conts[$grupo]:-}" ]]; then ok=0; continue; fi
    if ! "${compose[@]}" down; then ok=0; continue; fi
    if ! membros=$(docker network inspect --format '{{len .Containers}}' "$id") || [[ $membros != 0 ]] || ! docker network rm "$id" >/dev/null; then
      ok=0
    fi
  done
  if [[ -n $externa ]]; then
    if ! membros=$(docker network inspect --format '{{.Id}} {{.Name}} {{len .Containers}}' "$externa") ||
      [[ $membros != "$externa qa-separada-$sufixo 0" ]] || ! docker network rm "$externa" >/dev/null; then ok=0; fi
  fi
  if ! resto=$(docker ps -aq) || [[ -n $resto || $(stat -c '%d:%i' "$work") != "$inode" ]]; then ok=0; fi
  if ((ok)); then
    for grupo in a b; do
      dados="$work/geracao-$grupo/nominatim"
      [[ -e $dados || -L $dados ]] || continue
      if [[ -L $dados || ! -d $dados || $(realpath -e -- "$dados") != "$dados" ]]; then ok=0; break; fi
      # Um diretório ainda vazio pode pertencer ao operador, não ao PostgreSQL.
      if rmdir -- "$dados" 2>/dev/null; then continue; fi
      # O PostgreSQL grava com UID subordinado; o próprio usuário remove o conteúdo.
      if ! docker run --pull never --rm --network none --cap-drop ALL --user postgres:postgres \
        --mount "type=bind,src=$dados,dst=/limpar" --entrypoint /usr/bin/find "$nom" \
        /limpar -mindepth 1 -delete || ! rmdir -- "$dados"; then
        ok=0; break
      fi
    done
    if ((ok)); then rm -rf -- "$work" || ok=0; fi
  fi
  if ((!ok)); then
    printf '%s\n' 'Limpeza não confirmada; massa de ensaio preservada.' >&2
    ((status != 0)) || status=1
  fi
  exit "$status"
}
trap limpar EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ ${1:-} == --github-hosted ]]; then
  # O build só usa o Engine que passou pelas guardas acima, depois do checkout sem credenciais.
  contexto=$(mktemp -d "$work/contexto.XXXXXXXX")
  revisao=$(git -C "$repo" rev-parse HEAD)
  git -C "$repo" archive "$revisao" | tar -x -C "$contexto"
  docker build --build-arg "COMMIT_SHA=$revisao" --tag frequenciapp:geo-qa "$contexto"
  # Resolve os pins pela própria receita; os contêineres não podem baixar nada na partida.
  referencias=$("${compose[@]}" config --images)
  mapfile -t imagens <<< "$referencias"
  [[ ${#imagens[@]} == 3 ]]
  for imagem in "${imagens[@]}" "$node_img"; do
    [[ $imagem =~ @sha256:[a-f0-9]{64}$ ]]
    timeout 180s docker pull "$imagem"
    docker image inspect --format '{{.Id}}' "$imagem" >/dev/null
  done
fi

verificar() {
  "${compose[@]}" config --format json | node "$repo/scripts/servidor/geografia/verificar.mjs" "$app"
}
subir() {
  local grupo=$1 id servico ids=()
  selecionar "$grupo"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$GEO_HOST" \
    -addext "subjectAltName=DNS:$GEO_HOST" -keyout "$GEO_CHAVE" -out "$GEO_CERTIFICADO" >/dev/null 2>&1
  # Chave descartável: o diretório de fora mantém a leitura privada no host.
  chmod 0444 "$GEO_CHAVE" "$GEO_CERTIFICADO"
  id=$(docker network create --internal -o com.docker.network.bridge.gateway_mode_ipv4=isolated "$GEO_REDE")
  [[ $id =~ ^[0-9a-f]{64}$ ]]
  redes[$grupo]=$id
  verificar
  "${compose[@]}" create --pull never
  for servico in osrm nominatim proxy; do
    id=$(docker ps -aq --no-trunc --filter "label=com.docker.compose.project=$projeto" \
      --filter "label=com.docker.compose.service=$servico" --filter label=com.docker.compose.oneoff=False)
    [[ $id =~ ^[a-f0-9]{64}$ ]]
    ids+=("$id")
  done
  conts[$grupo]=$(printf '%s\n' "${ids[@]}" | sort)
  "${compose[@]}" start
  verificar
}
preparar() {
  bash "$repo/scripts/servidor/geografia/preparar.sh" "$1" "$(sha256sum < "$1" | cut -d ' ' -f1)" \
    https://qa.test/recorte.osm.pbf 2026-01-01 "$2" 2 4
}
converter() {
  docker run --pull never --rm --network none --mount "type=bind,src=$work,dst=/dados" \
    --entrypoint python3 "$nom" -c '
import osmium,sys
escritor=osmium.SimpleWriter("/dados/"+sys.argv[2])
class Conversor(osmium.SimpleHandler):
    def node(self, objeto):
        escritor.add_node(objeto)
    def way(self, objeto):
        escritor.add_way(objeto)
try:
    Conversor().apply_file("/dados/"+sys.argv[1])
finally:
    escritor.close()
' "$1" "$2"
}
cliente() {
  docker run --pull never --rm --network "$GEO_REDE" \
    --mount "type=bind,src=$fixture/consultar.mjs,dst=/consulta.mjs,readonly" \
    --mount "type=bind,src=$GEO_CERTIFICADO,dst=/ca.pem,readonly" \
    -e NODE_EXTRA_CA_CERTS=/ca.pem "$node_img" node /consulta.mjs "$GEO_HOST" "$1"
}

cp "$fixture/fixtures/recorte.osm" "$work/a.osm"
awk '{gsub("Biblioteca Arquipelago Sintetico", "Biblioteca Horizonte Sintetico"); print}' "$work/a.osm" > "$work/b.osm"
converter a.osm a.osm.pbf
converter b.osm b.osm.pbf
preparar "$work/a.osm.pbf" "$GEO_DADOS"
if preparar "$work/a.osm.pbf" "$GEO_DADOS"; then
  printf '%s\n' 'Uma geração existente foi aceita indevidamente.' >&2
  exit 1
fi
conferir() {
  local nome=$1 i
  for ((i=0; i<10; i++)); do
    if cliente "$nome" >"$work/cliente.log" 2>&1; then
      printf '%s\n' 'HTTPS, matriz, rota e busca conferidos.'; return
    fi
    sleep 2
  done
  while IFS= read -r linha; do printf '%s\n' "$linha" >&2; done < "$work/cliente.log"
  return 1
}
subir a
conferir 'Biblioteca Arquipelago Sintetico'
conferir_perimetro() {
  local servico id
  for servico in osrm nominatim proxy; do
    id=$("${compose[@]}" ps -q "$servico")
    [[ -n $id && $(docker inspect --format '{{json .HostConfig.PortBindings}} {{.HostConfig.LogConfig.Type}}' "$id") =~ ^(null|\{\})\ none$ ]]
    docker exec "$id" sh -ec 'awk "\$2 == \"00000000\" { saida=1 } END { exit saida }" /proc/net/route'
  done
}
conferir_perimetro
"${compose[@]}" restart nominatim
conferir 'Biblioteca Arquipelago Sintetico'
mkdir -p "$work/parcial/osrm" "$work/parcial/nominatim"
rc=0
GEO_DADOS="$work/parcial" verificar >"$work/recusa.log" 2>&1 || rc=$?
[[ $rc == 1 ]]
grep -Fxq 'Falta o manifesto da geração concluída.' "$work/recusa.log"
conferir 'Biblioteca Arquipelago Sintetico'
preparar "$work/b.osm.pbf" "$work/geracao-b"
subir b
conferir 'Biblioteca Horizonte Sintetico'
conferir_perimetro
for servico in osrm nominatim; do
  rc=0
  "${compose[@]}" run --no-deps --rm -T --pull never \
    -v "$work/geracao-a/manifesto.txt:/geracao/manifesto.txt:ro" "$servico" >"$work/recusa.log" 2>&1 || rc=$?
  if [[ $rc != 5 ]]; then printf 'Motor %s: esperava recusa de geração, código %s.\n' "$servico" "$rc" >&2; exit 1; fi
done
if [[ ${1:-} == --github-hosted ]]; then
  # shellcheck source=tests/servidor/geografia/app.sh
  source "$fixture/app.sh"
  ensaiar_app "$repo" "$app" "$fixture" "$receita"
fi
selecionar a
conferir 'Biblioteca Arquipelago Sintetico'
# Um cliente da mesma rede sem a CA não consegue consultar a API.
docker run --pull never --rm --network "$GEO_REDE" "$node_img" node --input-type=module -e '
import assert from "node:assert/strict";
await assert.rejects(fetch(`https://${process.argv[1]}:8443/nominatim/search?q=teste`,
  {signal: AbortSignal.timeout(4000)}), e => ["DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN"].includes(e.cause?.code));
' "$GEO_HOST"
proxy=$("${compose[@]}" ps -q proxy)
ip=$(docker inspect --format "{{(index .NetworkSettings.Networks \"$GEO_REDE\").IPAddress}}" "$proxy")
[[ $ip =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]
docker run --pull never --rm --network "$GEO_REDE" \
  --mount "type=bind,src=$GEO_CERTIFICADO,dst=/ca.pem,readonly" \
  -e NODE_EXTRA_CA_CERTS=/ca.pem "$node_img" node --input-type=module -e '
import assert from "node:assert/strict";
import { get } from "node:https";
import { checkServerIdentity } from "node:tls";
await assert.rejects(new Promise((resolve, reject) => {
  get(`https://${process.argv[1]}:8443/nominatim/search?q=teste`, {
    signal: AbortSignal.timeout(4000),
    checkServerIdentity: (_, cert) => checkServerIdentity("outro.qa.test", cert),
  }, resolve).on("error", reject);
}), e => e.code === "ERR_TLS_CERT_ALTNAME_INVALID");' "$GEO_HOST"
externa=$(docker network create --internal -o com.docker.network.bridge.gateway_mode_ipv4=isolated "qa-separada-$sufixo")
[[ $externa =~ ^[a-f0-9]{64}$ ]]
docker run --pull never --rm --network "$externa" "$node_img" node --input-type=module -e '
import assert from "node:assert/strict";
await assert.rejects(fetch(`https://${process.argv[1]}:8443/nominatim/search?q=teste`,
  {signal: AbortSignal.timeout(4000)}), e => e.name === "TimeoutError" || ["ENETUNREACH", "EHOSTUNREACH"].includes(e.cause?.code));
' "$ip"
printf '%s\n' 'Gerações lado a lado, retorno, isolamento e controles de TLS conferidos.'
