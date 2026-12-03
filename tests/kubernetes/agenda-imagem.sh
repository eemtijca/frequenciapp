#!/bin/bash -p
# Lançador local da matriz. A projeção histórica só existe no tmpfs da caixa.
set -euo pipefail
umask 077

if [[ $# != 4 ]]; then
    printf 'Uso: /bin/bash -p tests/kubernetes/agenda-imagem.sh <checkout-com-histórico> <helm> <node> <raiz-do-sdk-go>\n' >&2
    exit 2
fi

export PATH=/usr/bin:/bin
raiz=$(realpath -e -- "${BASH_SOURCE[0]%/*}/../..")
git_fonte=$(realpath -e -- "$1")
helm=$(realpath -e -- "$2")
node=$(realpath -e -- "$3")
sdk=$(realpath -e -- "$4")
rede_host=$(readlink /proc/self/ns/net)
chart=infra/kubernetes/frequenciapp
entrada=scripts/servidor/agenda.mjs
modulo=infra/servidor/manutencao
revisao=057c4bbdb1f67ad2a3c0ccff2f8ffc200d528098

# O Git só lê o objeto local. A caixa não recebe checkout, .git ou arquivo de ambiente.
env -i PATH=/usr/bin:/bin LC_ALL=C GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
    GIT_NO_REPLACE_OBJECTS=1 GIT_NO_LAZY_FETCH=1 GIT_OPTIONAL_LOCKS=0 \
    timeout -k 5s 20s git -C "$git_fonte" archive --format=tar "$revisao" -- "$chart" "$entrada" |
    env -i PATH=/usr/bin:/bin LC_ALL=C timeout -k 5s 300s setpriv --no-new-privs bwrap \
        --unshare-all --unshare-user --disable-userns --cap-drop ALL --die-with-parent --new-session \
        --clearenv --proc /proc --dev /dev --ro-bind /usr /usr \
        --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
        --ro-bind "$helm" /ferramentas/helm --ro-bind "$node" /ferramentas/node \
        --ro-bind "$sdk" /go \
        --ro-bind "$raiz/$chart" "/fonte/$chart" \
        --ro-bind "$raiz/$entrada" "/fonte/$entrada" \
        --ro-bind "$raiz/$modulo/go.mod" "/fonte/$modulo/go.mod" \
        --ro-bind "$raiz/$modulo/cmd/frequenciapp-agenda/main.go" "/fonte/$modulo/cmd/frequenciapp-agenda/main.go" \
        --ro-bind "$raiz/$modulo/internal/httpcliente" "/fonte/$modulo/internal/httpcliente" \
        --ro-bind "$raiz/tests/kubernetes/agenda-imagem.py" /matriz.py \
        --perms 0700 --size 750000000 --tmpfs /tmp --remount-ro / \
        --setenv HOME /tmp --setenv TMPDIR /tmp --setenv LC_ALL C.UTF-8 \
        --chdir /fonte /usr/bin/python3 -I -B -u /matriz.py "$rede_host"
