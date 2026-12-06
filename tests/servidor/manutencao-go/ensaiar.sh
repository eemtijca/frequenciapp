#!/usr/bin/env bash
# Prepara insumos públicos e lança um ensaio no runner hospedado descartável.
set -euo pipefail
umask 077

recusar() { printf 'Ensaio recusado: %s.\n' "$1" >&2; exit 2; }
[[ $# -le 1 ]] || recusar 'argumentos inválidos'
case "${1---troca}" in
  --verificar-ambiente) teste= ;;
  --troca) teste=TestTrocaSeladaEngineDescartavel ;;
  --trocas-sucessivas) teste=TestTrocasSucessivasEngineDescartavel ;;
  --primeiro-pai-ddl) teste=TestRodadaDDLPrimeiroPaiEngineDescartavel ;;
  --preflight-primeiro-pai-ddl) teste=TestPreflightCgroupPrimeiroPai ;;
  --contato-primeiro-pai-ddl) teste=TestContatoCgroupPrimeiroPai ;;
  --preparo-ddl) teste=TestPostgresDoComposeParaAtorDDL ;;
  --transicao-ddl) teste=TestTransicaoDDLDoCompose ;;
  --troca-ddl) teste=TestTrocaComDDLDoCompose ;;
  *) recusar 'argumento inválido' ;;
esac
[[ $EUID != 0 ]] || recusar 'o lançador requer usuário sem privilégios de root'
[[ ${RUNNER_TEMP:-} == /* && -d $RUNNER_TEMP && $(/usr/bin/realpath -e -- "$RUNNER_TEMP" 2>/dev/null) == "$RUNNER_TEMP" &&
   $(/usr/bin/stat -c %u -- "$RUNNER_TEMP" 2>/dev/null) == "$EUID" ]] || recusar 'diretório temporário do runner não é canônico e próprio'
repo=$(cd -- "$(dirname -- "$0")/../../.." && pwd -P)
export CGO_ENABLED=0 GOENV=off GOFLAGS= GOPROXY=off GOSUMDB=off GOTOOLCHAIN=local GOWORK=off
versao_go=$(go version)
if [[ $versao_go =~ ^go\ version\ go1\.26\.([0-9]+)\ linux/amd64$ ]] && (( BASH_REMATCH[1] >= 11 )); then
  :
else
  recusar 'SDK Go 1.26.11 ou mais novo indisponível'
fi
( cd -- "$repo/infra/servidor/manutencao" &&
  go test -tags=integration ./internal/compose -count=1 -run '^TestAdmissaoVMHospedadaQA$' -v -args -- verificar-vm )
[[ -n $teste ]] || exit 0
work=$(mktemp -d "$RUNNER_TEMP/fa-go-qa.XXXXXXXX")
inode=$(stat -c '%d:%i' -- "$work")
limpar() {
  local rc=$?
  if [[ -d $work && ! -L $work && $(stat -c '%d:%i' -- "$work") == "$inode" ]]; then
    rm -rf -- "$work" || rc=1
  else
    rc=1
  fi
  exit "$rc"
}
trap limpar EXIT

# Nunca usa o daemon padrão, nem muda o /run ou as interfaces de rede da VM.
# O PID 1 da rodada encerra todos os filhos se o teste falhar ou for interrompido.
pai_mount=$(readlink /proc/self/ns/mnt)
pai_rede=$(readlink /proc/self/ns/net)
pai_pid=$(readlink /proc/self/ns/pid)
preparar_namespace='
    test "$$" = 1
    test "$(readlink /proc/self/ns/mnt)" != "$2"
    test "$(readlink /proc/self/ns/net)" != "$3"
    test "$(readlink /proc/self/ns/pid)" != "$4"
    umask 077
    # O migrador usa um alias de socket sob /tmp, mesmo com TMPDIR definido.
    mount -t tmpfs -o size=64m,mode=1777,nosuid,nodev tmpfs /tmp
    case "$5" in
      TestPreflightCgroupPrimeiroPai|TestContatoCgroupPrimeiroPai|TestRodadaDDLPrimeiroPaiEngineDescartavel)
        # O unshare já fixou propagação privada. Sobrepor /run deixaria a
        # montagem herdada visível em mountinfo, apesar do pin do topo.
        test -d /run && test ! -L /run || exit 1
        if mountpoint -q -- /run; then
          umount --internal-only --recursive --no-mtab -- /run
        else
          test "$?" -eq 32 # Não é um ponto de montagem, e não um erro de leitura.
        fi
        ;;
    esac
    mount -t tmpfs -o size=3g,mode=0755 tmpfs /run
    mkdir -m 0700 /run/fa-go
    mount -t tmpfs -o size=1m,mode=0755 tmpfs /mnt
    mkdir /mnt/fa-go-qa
    mount --bind -- "$1" /mnt/fa-go-qa
    mount -o remount,bind,ro /mnt/fa-go-qa
    if [[ $5 == TestContatoCgroupPrimeiroPai ]]; then
      cd /
      FA_QA_CONTATO_CGROUP=1 /mnt/fa-go-qa/ensaio -test.run="^$5$" -test.v -test.timeout=1m
      exit 0
    fi
    if [[ $5 == TestPreflightCgroupPrimeiroPai ]]; then
      cd /
      if FA_QA_ENGINE=1 /mnt/fa-go-qa/ensaio -test.run="^$5$" -test.v -test.timeout=1m; then exit 0; fi
      exit 1
    fi
    # Torna o cliente visível no caminho fixo do retrato sem alterar /usr da VM.
    mkdir -m 0700 /run/pg-upper /run/pg-work
    mount -t overlay -o lowerdir=/usr/lib,upperdir=/run/pg-upper,workdir=/run/pg-work overlay /usr/lib
    cliente=/mnt/fa-go-qa/cliente/usr/lib
    psql=/usr/lib/postgresql/17/bin/psql
    libpq=/usr/lib/x86_64-linux-gnu/libpq.so.5
    mkdir -p "${psql%/*}"
    rm -f -- "$psql" "$libpq"
    install -m 0555 "$cliente/postgresql/17/bin/psql" "$psql"
    install -m 0444 "$cliente/x86_64-linux-gnu/libpq.so.5" "$libpq"
    test "$("$psql" --version)" = "psql (PostgreSQL) 17.9 (Ubuntu 17.9-1.pgdg24.04+1)"
    if [[ $5 == TestTrocasSucessivasEngineDescartavel || $5 == TestRodadaDDLPrimeiroPaiEngineDescartavel ]]; then
      for utilitario in pg_dump pg_restore; do
        destino="${psql%/*}/$utilitario"
        rm -f -- "$destino"
        install -m 0555 "$cliente/postgresql/17/bin/$utilitario" "$destino"
        test "$("$destino" --version)" = "$utilitario (PostgreSQL) 17.9 (Ubuntu 17.9-1.pgdg24.04+1)"
      done
      test -x /usr/bin/gpg && test -x /usr/bin/gpgconf && test -x /usr/bin/gpg-connect-agent
      # Garante inode com um só link sem alterar o GPG da VM ou sua localização efetiva.
      test ! -L /usr/bin/gpg
      install -m 0555 /usr/bin/gpg /run/gpg-qa
      mount --bind /run/gpg-qa /usr/bin/gpg
      mount -o remount,bind,ro /usr/bin/gpg
    fi
    ip link set dev lo up
    cd /
    codigo=0
    FA_QA_ENGINE=1 /mnt/fa-go-qa/ensaio -test.run="^$5$" -test.v -test.timeout=10m || codigo=$?
    exit "$codigo"
  '

lancar_primeiro_pai() {
  # O guardião entra fora da hierarquia da rodada e autentica o provisionador.
  # O prazo do job limita a vida da VM; o guardião não deve cair por prazo Go.
  sudo -n /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin \
    GITHUB_ACTIONS="$GITHUB_ACTIONS" RUNNER_ENVIRONMENT="$RUNNER_ENVIRONMENT" \
    RUNNER_OS="$RUNNER_OS" RUNNER_ARCH="$RUNNER_ARCH" ImageOS="$ImageOS" ImageVersion="$ImageVersion" \
    "$work/ensaio" -test.run='^TestGuardiaoCgroupPrimeiroPai$' -test.v -test.timeout=0 -- \
    primeiro-pai-ddl "$preparar_namespace" "$work" "$pai_mount" "$pai_rede" "$teste"
}
if [[ $teste == TestContatoCgroupPrimeiroPai ]]; then
  [[ -x /usr/bin/bwrap ]] || recusar 'Bubblewrap indisponível para a sonda de contato'
fi
if [[ $teste == TestPreflightCgroupPrimeiroPai || $teste == TestContatoCgroupPrimeiroPai ]]; then
  ( cd -- "$repo/infra/servidor/manutencao" && go test -tags=integration -c -trimpath -buildvcs=false -o "$work/ensaio" ./internal/compose )
  if [[ $teste == TestContatoCgroupPrimeiroPai ]]; then
    # pipefail exige também o sucesso do guardião, após o recolhimento.
    lancar_primeiro_pai 2>&1 | awk '
      { print; fflush() }
      /^--- PASS: TestContatoCgroupPrimeiroPai \([0-9]+\.[0-9]+s\)$/ { passou = 1 }
      END { if (!passou) { print "Contato não confirmou PASS nominal." > "/dev/stderr"; exit 1 } }
    '
  else
    lancar_primeiro_pai
  fi
  exit 0
fi

[[ -x /usr/bin/bwrap && -x /usr/bin/skopeo && -x /usr/bin/dockerd && -x /usr/bin/docker ]]

if [[ $teste == TestTransicaoDDLDoCompose || $teste == TestTrocaComDDLDoCompose ]]; then
  bash "$repo/tests/servidor/manutencao-go/projetar-sql.sh" "$work"
fi

# Nenhum pull no daemon padrão. Skopeo baixa direto do registry por digest, sem configuração/login do runner.
mkdir -m 0700 "$work/home"
compose_url=https://github.com/docker/compose/releases/download/v5.5.1/docker-compose-linux-x86_64
compose_sha=db1889184726840f75c4f9c001048430d4f25b3be3cb084d3ddd762bc0aed576

if ! env -i PATH=/usr/bin:/bin HOME="$work/home" curl --proto '=https' --proto-redir '=https' --max-time 120 -fsSL "$compose_url" -o "$work/docker-compose"; then
  printf '%s\n' 'Falha no preparo do Compose fixado.' >&2; exit 1
fi
( cd -- "$work" && printf '%s  docker-compose\n' "$compose_sha" | sha256sum --check --status )
chmod 0500 "$work/docker-compose"
# Manifesto Linux amd64 do índice público fixado do PostgreSQL 17.
pg_digest=73bedc9eaa0121b92b9b26bb52e5141b3f6f37479c7ef913c0160455763ca80a
if ! env -i PATH=/usr/bin:/bin HOME="$work/home" timeout 180s skopeo --override-os linux --override-arch amd64 copy --quiet \
  --preserve-digests --src-tls-verify=true --src-no-creds "docker://docker.io/library/postgres@sha256:$pg_digest" "dir:$work/postgres"; then
  printf '%s\n' 'Falha no preparo do PostgreSQL fixado.' >&2; exit 1
fi
( cd -- "$work/postgres" && printf '%s  manifest.json\n' "$pg_digest" | sha256sum --check --status )

# Cliente Noble e libpq compatível, sem instalar pacotes no runner.
pacote() {
  local fonte=$1 sha=$2 deb=${1##*/}
  env -i PATH=/usr/bin:/bin HOME="$work/home" curl --proto '=https' --proto-redir '=https' --max-time 120 -fsSL \
    "https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/$fonte" -o "$work/$deb"
  ( cd -- "$work" && printf '%s  %s\n' "$sha" "$deb" | sha256sum --check --status )
  dpkg-deb -x "$work/$deb" "$work/cliente"
}
pacote 'postgresql-17/postgresql-client-17_17.9-1.pgdg24.04+1_amd64.deb' 646c30a7160394da7d95a96e9efabc56ae57387907fd62b676f487cea02f5fc8
pacote 'postgresql-18/libpq5_18.7-1.pgdg24.04+2_amd64.deb' c982d16d81c3dacba5b85797af37c5e6b34a73e20ddbbf41a61098276db53a3d
app="$repo/tests/servidor/manutencao-go/app/main.go"
if [[ $teste == TestRodadaDDLPrimeiroPaiEngineDescartavel ]]; then
  # A preparação exige o diretório vazio; os demais insumos ficam na raiz da rodada.
  preparo="$work/primeiro-pai"
  mkdir -m 0700 "$preparo"
  bash "$repo/tests/servidor/manutencao-go/preparar-primeiro-pai.sh" "$preparo"
  mv -- "$preparo"/app-* "$preparo/ensaio" "$preparo/primeiro-pai.git" "$work/"
  rmdir -- "$preparo"
  # Os atores sem privilégios recebem o binário por um bind somente leitura.
  chmod 0555 "$work/ensaio"
elif [[ $teste == TestTrocasSucessivasEngineDescartavel ]]; then
  genealogia=$(bash "$repo/tests/servidor/manutencao-go/projetar-genealogia.sh" "$repo" "$work")
  read -r base intermediaria final <<< "$genealogia"
  [[ $base =~ ^[0-9a-f]{40}$ && $intermediaria =~ ^[0-9a-f]{40}$ && $final =~ ^[0-9a-f]{40}$ ]]
  for rev in "$base" "$intermediaria" "$final"; do
    go build -trimpath -buildvcs=false -ldflags "-X main.revisao=$rev" -o "$work/app-$rev" "$work/app-genealogia.go"
  done
  # A projeção só existe até compilar o teste, nunca entra no binário estável.
  bash "$repo/tests/servidor/manutencao-go/compilar-ciclo.sh" "$repo/infra/servidor/manutencao" "$work"
else
  app_sql=
  if [[ $teste == TestTrocaComDDLDoCompose ]]; then app_sql='-X main.postgres=1'; fi
  go build -trimpath -buildvcs=false -ldflags "-X main.revisao=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa $app_sql" -o "$work/app-base" "$app"
  go build -trimpath -buildvcs=false -ldflags "-X main.revisao=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb $app_sql" -o "$work/app-alvo" "$app"
  ( cd -- "$repo/infra/servidor/manutencao" && go test -tags=integration -c -trimpath -buildvcs=false -o "$work/ensaio" ./internal/compose )
fi

if [[ $teste == TestRodadaDDLPrimeiroPaiEngineDescartavel ]]; then
  lancar_primeiro_pai
  exit 0
fi
sudo -n /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin \
  /usr/bin/unshare --mount --net --pid --fork --kill-child --mount-proc --propagation private \
  /usr/bin/bash -euc "$preparar_namespace" bash "$work" "$pai_mount" "$pai_rede" "$pai_pid" "$teste"
