#!/bin/bash
# Prepara os dois índices em um destino novo; nunca escreve numa geração existente.
set -Eeuo pipefail
umask 077

falhar() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# == 7 ]] || falhar 'Uso: preparar.sh PBF SHA256 ORIGEM DATA DESTINO MEMORIA_GIB MINUTOS'
pbf=$1 hash=$2 origem=$3 data=$4 destino=$5 memoria=$6 minutos=$7
[[ -f $pbf && ! -L $pbf && -r $pbf && -s $pbf ]] || falhar 'PBF regular, legível e não vazio é obrigatório.'
[[ $hash =~ ^[0-9a-f]{64}$ ]] || falhar 'SHA-256 inválido.'
[[ $origem =~ ^https://[A-Za-z0-9.-]+(/[A-Za-z0-9._/%-]*)?$ ]] || falhar 'Informe a origem HTTPS sem credencial ou consulta.'
[[ $data =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ && $(date -u -d "$data" +%F 2>/dev/null) == "$data" ]] || falhar 'Data inválida.'
[[ $destino == /* && $destino != */ && ${destino##*/} =~ ^[a-z0-9][a-z0-9-]{0,54}$ ]] || falhar 'Informe caminho absoluto de uma geração nova.'
[[ $memoria =~ ^([2-9]|[1-9][0-9])$ && $minutos =~ ^[1-9][0-9]{0,2}$ ]] || falhar 'Limites inválidos: memória de 2 a 99 GiB e prazo de 1 a 999 minutos.'
[[ ! -e $destino && ! -L $destino ]] || falhar 'A geração já existe; não será sobrescrita.'
[[ $(realpath -e -- "${destino%/*}") == "${destino%/*}" ]] || falhar 'O diretório pai deve existir, sem redirecionamentos.'
[[ $(stat -c '%u' -- "${destino%/*}") == "$(id -u)" ]] || falhar 'O diretório pai deve pertencer ao operador.'
permissao=$(stat -c '%a' -- "${destino%/*}")
(( (8#$permissao & 0022) == 0 )) || falhar 'O diretório pai não pode permitir escrita de terceiros.'

arquivo_bytes=$(stat -c '%s' -- "$pbf")
livre=$(df -B1 --output=avail -- "${destino%/*}" | tail -n 1)
# Piso conservador de entrada, não é uma cota de disco nem estimativa do índice final.
(( livre > 2147483648 && arquivo_bytes <= (livre - 2147483648) / 8 )) || falhar 'Sem espaço mínimo para uma geração adicional.'
sha=$(sha256sum < "$pbf")
[[ ${sha%% *} == "$hash" ]] || falhar 'SHA-256 do PBF diverge.'

mkdir -- "$destino"
trap 'printf "%s\n" "A geração incompleta foi preservada sem manifesto de conclusão." >&2' ERR
mkdir -m 0755 -- "$destino/osrm" "$destino/nominatim"
cp --reflink=auto -- "$pbf" "$destino/osrm/mapa.osm.pbf"
chmod 0444 -- "$destino/osrm/mapa.osm.pbf"
sha=$(sha256sum < "$destino/osrm/mapa.osm.pbf")
[[ ${sha%% *} == "$hash" ]] || falhar 'SHA-256 da cópia local diverge.'

receita=$(realpath -- "$(dirname -- "$0")/../../../infra/servidor/geografia")
GEO_UID=$(id -u)
GEO_GID=$(id -g)
seguranca=$(docker info --format '{{range .SecurityOptions}}{{println .}}{{end}}')
if [[ $seguranca == *name=rootless* ]]; then
  # No Docker rootless, UID/GID 0 do contêiner correspondem ao dono do daemon.
  GEO_UID=0
  GEO_GID=0
fi
IFS= read -r GEO_GERACAO < /proc/sys/kernel/random/uuid
export GEO_DADOS="$destino" GEO_UID GEO_GID GEO_MEMORIA="${memoria}g" GEO_PRAZO="$((minutos * 60))" GEO_GERACAO
projeto="geoprep-$(printf '%s' "$GEO_DADOS" | sha256sum | cut -c1-14)"
compose=(docker compose --project-directory "$receita" --env-file /dev/null -p "$projeto" -f "$receita/compose.preparo.yml")
"${compose[@]}" config --quiet
imagem_osrm=$("${compose[@]}" config --images osrm)
imagem_nominatim=$("${compose[@]}" config --images nominatim)
"${compose[@]}" run --rm --no-deps -T --pull never osrm
[[ -s "$destino/osrm/mapa.osrm.partition" && -s "$destino/osrm/mapa.osrm.cells" ]] || falhar 'O grafo OSRM está incompleto.'
find "$destino/osrm" -maxdepth 1 -type f ! -name '*.pbf' -exec chmod a+r -- {} +
"${compose[@]}" run --rm --no-deps -T --pull never nominatim
rm -- "$destino/osrm/mapa.osm.pbf"
printf '%s\n' "$GEO_GERACAO" > "$destino/osrm/geografia-geracao"
chmod 0444 -- "$destino/osrm/geografia-geracao"

# O manifesto só aparece depois que ambos os produtores encerram com sucesso.
{
  printf 'formato=2\ngeracao=%s\ndata=%s\norigem=%s\nsha256=%s\nperfil=osrm-car-mld\n' "$GEO_GERACAO" "$data" "$origem" "$hash"
  printf 'osrm=%s\nnominatim=%s\n' "$imagem_osrm" "$imagem_nominatim"
} > "$destino/.manifesto.tmp"
chmod 0444 -- "$destino/.manifesto.tmp"
sh "$receita/conferir-manifesto.sh" "$destino/.manifesto.tmp" "$destino/osrm/geografia-geracao" "$imagem_osrm" "$imagem_nominatim"
mv -T -- "$destino/.manifesto.tmp" "$destino/manifesto.txt"
printf '%s\n' 'Geração preparada. Valide as consultas antes de trocar a configuração ativa.'
