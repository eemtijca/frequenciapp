#!/usr/bin/env bash
# Qualifica o disparo real do cron de laboratório sobre uma agenda sintética já gerada.
set -Eeuo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# Somente em raiz privada (tmpfs), com namespaces de usuário, PID, montagem e rede
# descartáveis e tmpfs próprios em /etc, /run e /var/spool/cron. Projete só ferramentas
# e arquivos sintéticos de conta/PAM. Não monte a raiz, homes, sockets ou dados do host.
# No modo marcador, /lab é tmpfs. No modo postgres, crie um diretório descartável
# privado (0700) e vazio em disco e monte-o em /lab com bind rw,nodev,nosuid, sem
# propagação compartilhada de volta; um bind escravo do host é aceito pelo bwrap.
# O Go exige estado persistente. Não faça montagens dentro de /lab.
# Prepare a massa de instalador-par.sh até antes do primeiro backup (PG 17, age e
# rclone local). Sem socket do Engine: no recorte PG, use apenas transporte dublê
# ligado ao PostgreSQL sintético por Unix; sem listeners IP. Chame agendador.executar
# na raiz /lab/<fixture>, como root interno, fuso UTC, com os quatro horários no mesmo
# minuto futuro ou a cada minuto. Os scripts auxiliares são sentinelas sem efeitos:
# escrevem cron-par:agenda:0, cron-par:planilhas:0 e cron-par:certificado:0 em stdout.
# O modo marcador espera cron-par:backup:0 de um binário sentinela; não prova PG.
# No modo postgres, forneça compose-renderizado.json do preparo separado. O ensaio
# não aplica, sobe app nem chama o migrador. Compare dados, diretório PGDATA e histórico
# antes e depois. PG nativo não comprova a preservação de um volume do Engine.

falhar() { printf 'FALHA: %s\n' "$1" >&2; exit 1; }
tmpfs_proprio() {
  awk -v alvo="$1" '$4 == "/" && $5 == alvo {
    for (i = 7; i < NF; i++) if ($i == "-" && $(i+1) == "tmpfs") ok=1
  } END { exit !ok }' /proc/self/mountinfo
}
lab_persistente() {
  [[ ! -L /lab && $(stat -c '%u:%a' -- /lab) == 0:700 ]] &&
    awk '$5 ~ /^\/lab\// { invalido=1 }
      $5 == "/lab" {
        n++
        if ($4 == "/" || $6 !~ /(^|,)rw(,|$)/ || $6 !~ /(^|,)nodev(,|$)/ ||
          $6 !~ /(^|,)nosuid(,|$)/) invalido=1
        for (i = 7; i < NF && $i != "-"; i++)
          if ($i ~ /^(shared|propagate_from):/) invalido=1
        if ($i == "-" && $(i+1) != "tmpfs" && $(i+1) != "ramfs") disco=1
      } END { exit (n != 1 || !disco || invalido) }' /proc/self/mountinfo
}

[[ $# == 2 && ( $2 == marcador || $2 == postgres || $2 == final ) ]] ||
  falhar 'Uso: cron-par-laboratorio.sh /lab/<fixture> marcador|postgres|final.'
RAIZ=$1
MODO=$2
[[ $EUID == 0 ]] || falhar 'Exige root interno de um namespace de usuário sem privilégios.'
read -r interno externo faixa </proc/self/uid_map
[[ $interno == 0 && $externo != 0 && $faixa == 1 ]] || falhar 'Mapeamento de UID não descartável.'
for alvo in / /etc /run /var/spool/cron; do
  tmpfs_proprio "$alvo" || falhar "Falta tmpfs próprio para $alvo."
done
if [[ $MODO == marcador ]]; then
  tmpfs_proprio /lab || falhar 'Falta tmpfs próprio para /lab.'
else
  lab_persistente || falhar 'Falta bind privado e persistente em /lab, sem submontagens.'
fi
awk -F: 'NR > 2 { gsub(/ /, "", $1); if ($1 != "lo") exit 1 }' /proc/net/dev ||
  falhar 'A rede do namespace não é isolada.'
for tabela in /proc/net/{tcp,tcp6,udp,udp6}; do
  if [[ -e $tabela ]]; then
    awk 'NR > 1 { exit 1 }' "$tabela" || falhar 'Há sockets IP no namespace de ensaio.'
  fi
done
[[ ! -e /run/docker.sock && ! -e /var/run/docker.sock && ! -e /etc/crontab ]] ||
  falhar 'Foi encontrado um socket Docker ou crontab global.'
[[ -d /etc/cron.d && ! -L /etc/cron.d && -x /usr/sbin/cron ]] ||
  falhar 'Falta o cron Debian ou seu diretório sintético.'
for alvo in /etc/cron.d /var/spool/cron; do
  entrada=$(find "$alvo" -mindepth 1 -print -quit)
  [[ -z $entrada ]] || falhar 'O spool de cron não está vazio.'
done
[[ $RAIZ =~ ^/lab/[a-zA-Z0-9_.-]+$ && $(realpath -e -- "$RAIZ") == "$RAIZ" &&
  $(stat -c '%u:%a' -- "$RAIZ") == 0:700 ]] || falhar 'Raiz da fixture inválida.'

CRON="$RAIZ/etc/cron.d/frequenciapp"
BASE_EXECUTOR="$RAIZ/opt/frequenciapp-executor"
project_expected=$(awk -F= '$1 == "COMPOSE_PROJECT_NAME" { print $2; exit }' \
  "$RAIZ/etc/frequenciapp/ops.env" 2>/dev/null || true)
BIN="$BASE_EXECUTOR/atual/frequenciapp-manutencao"
LOG="$RAIZ/var/log/frequenciapp-backup.log"
LOG_ATUALIZAR="$RAIZ/var/log/frequenciapp-atualizar.log"
LOG_SERVICO="$RAIZ/var/log/frequenciapp"
[[ -f $CRON && $(realpath -e -- "$CRON") == "$CRON" && $(stat -c '%u:%a' -- "$CRON") == 0:644 ]] ||
  falhar 'Agenda gerada ausente ou com metadados inválidos.'
versao=$(readlink -- "$BASE_EXECUTOR/atual") || versao=''
[[ $versao =~ ^versoes/[a-zA-Z0-9][a-zA-Z0-9_.-]*$ && -f $BIN && -x $BIN &&
  $(realpath -e -- "$BIN") == "$BASE_EXECUTOR/$versao/${BIN##*/}" ]] ||
  falhar 'A referência atual precisa identificar um executável da versão na fixture.'

# Confira os comandos literalmente antes de o daemon interpretá-los.
esperados=(
  "umask 077 && \"$BIN\" backup >>\"$LOG\" 2>&1"
  "\"$RAIZ/opt/frequenciapp/scripts/servidor/agenda.sh\" >>\"$LOG_SERVICO/agenda.log\" 2>&1"
  "\"$RAIZ/opt/frequenciapp/scripts/servidor/backup-planilhas.sh\" >>\"$LOG_SERVICO/backup-planilhas.log\" 2>&1"
  "\"$RAIZ/opt/frequenciapp/scripts/servidor/renovar-certificado.sh\" >>\"$LOG_SERVICO/certificado.log\" 2>&1"
)
if [[ $MODO == final ]]; then
  esperados+=("umask 077 && \"$BIN\" atualizar automatico >>\"$LOG_ATUALIZAR\" 2>&1")
fi
vistos=()
for _ in "${esperados[@]}"; do vistos+=(0); done
regra='^([0-9]{1,2}|[*]) ([0-9]{1,2}|[*]) [*] [*] [*] root (.+)$'
horario=''
projeto=''
while IFS= read -r linha || [[ -n $linha ]]; do
  case "$linha" in
    ''|'#'*|'SHELL=/bin/bash'|"PATH=$PATH"|'MAILTO=""') continue ;;
    COMPOSE_PROJECT_NAME=*)
      [[ $MODO == final && $linha =~ ^COMPOSE_PROJECT_NAME=[a-z0-9][a-z0-9_-]*$ && -z $projeto ]] ||
        falhar 'Cabeçalho COMPOSE_PROJECT_NAME inesperado na agenda de laboratório.'
      projeto=${linha#COMPOSE_PROJECT_NAME=}
      continue
      ;;
  esac
  [[ $linha =~ $regra ]] || falhar 'Linha inesperada na agenda de laboratório.'
  momento="${BASH_REMATCH[1]} ${BASH_REMATCH[2]}"
  comando=${BASH_REMATCH[3]}
  [[ $momento == "${horario:-$momento}" ]] || falhar 'Horários distintos na agenda.'
  horario=$momento
  encontrado=0
  for indice in "${!esperados[@]}"; do
    [[ $comando == "${esperados[indice]}" ]] || continue
    [[ ${vistos[indice]} == 0 ]] || falhar 'Rotina duplicada na agenda.'
    vistos[indice]=1
    encontrado=1
    break
  done
  [[ $encontrado == 1 ]] || falhar 'Comando não autorizado na agenda.'
done <"$CRON"
if [[ $MODO == final ]]; then
  [[ -n $projeto && -n $project_expected && $projeto == "$project_expected" ]] ||
    falhar 'A agenda final precisa declarar o projeto Compose da instalação.'
fi
for visto in "${vistos[@]}"; do
  [[ $visto == 1 ]] || falhar 'Uma rotina esperada não foi agendada.'
done
for arquivo in "$LOG" "$LOG_SERVICO/"{agenda,backup-planilhas,certificado}.log "$RAIZ/daemon-cron.log"; do
  [[ ! -e $arquivo && ! -L $arquivo ]] || falhar 'A fixture precisa começar sem logs anteriores.'
done
if [[ $MODO == final ]]; then
  [[ ! -e $LOG_ATUALIZAR && ! -L $LOG_ATUALIZAR ]] ||
    falhar 'A fixture precisa começar sem log de atualização anterior.'
fi

limpo=(env -i "PATH=$PATH" "HOME=$RAIZ" TZ=UTC LC_ALL=C)
if [[ $MODO == postgres || $MODO == final ]]; then
  jq -e '.services.app.environment.MIGRAR_NA_PARTIDA == "false" and
    ([.services[] | (.ports // [])[]] | length == 0)' "$RAIZ/compose-renderizado.json" >/dev/null ||
    falhar 'Falta a prova do Compose renderizado sem migração na partida e sem portas.'
  if [[ $MODO == postgres ]]; then
    "${limpo[@]}" "$BIN" situacao --json |
      jq -e '.ok and .dados.quantidade == 0 and (.dados | has("pendencia") | not)' >/dev/null ||
      falhar 'O banco de ensaio precisa começar sem publicação anterior ou pendência.'
  fi
fi

install -m 0644 -- "$CRON" /etc/cron.d/frequenciapp
pid=''
finalizar() {
  if [[ -n $pid ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -f -- /etc/cron.d/frequenciapp
}
trap finalizar EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"${limpo[@]}" /usr/sbin/cron -f >"$RAIZ/daemon-cron.log" 2>&1 &
pid=$!

sucesso='^cron-par:backup:0$'
if [[ $MODO == postgres || $MODO == final ]]; then
  sucesso='^Conjunto frequenciapp-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8} criado e cópia remota conferida\.$'
fi
limite=$((SECONDS + 115))
while ! grep -Eq "$sucesso" "$LOG" 2>/dev/null ||
      ! grep -Fxq 'cron-par:agenda:0' "$LOG_SERVICO/agenda.log" 2>/dev/null ||
      ! grep -Fxq 'cron-par:planilhas:0' "$LOG_SERVICO/backup-planilhas.log" 2>/dev/null ||
      ! grep -Fxq 'cron-par:certificado:0' "$LOG_SERVICO/certificado.log" 2>/dev/null ||
      { [[ $MODO == final ]] && ! grep -Eiq 'desligada' "$LOG_ATUALIZAR" 2>/dev/null; }; do
  if ((SECONDS >= limite)) || ! kill -0 "$pid" 2>/dev/null; then
    falhar 'Despacho não confirmado no prazo.'
  fi
  sleep 1
done
finalizar
pid=''
trap - EXIT
[[ $(grep -Ec "$sucesso" "$LOG") == 1 && $(stat -c '%u:%a' -- "$LOG") == 0:600 ]] ||
  falhar 'O cron não produziu uma única execução em log privado.'
if [[ $MODO == final ]]; then
  [[ -f $LOG_ATUALIZAR && $(stat -c '%u:%a' -- "$LOG_ATUALIZAR") == 0:600 ]] ||
    falhar 'O log da atualização não foi criado com modo privado.'
  grep -Eiq 'desligada' "$LOG_ATUALIZAR" ||
    falhar 'O cron final não despachou o atualizador com a política inicial desligada.'
  [[ ! -e $RAIZ/var/lib/frequenciapp-manutencao/transacao-atualizacao.json &&
    ! -e $RAIZ/var/lib/frequenciapp-manutencao/estado-atualizacao.json ]] ||
    falhar 'O atualizador desligado criou estado de transação.'
fi
for par in "agenda.log:cron-par:agenda:0" \
  "backup-planilhas.log:cron-par:planilhas:0" \
  "certificado.log:cron-par:certificado:0"; do
  arquivo=${par%%:*}
  esperado=${par#*:}
  [[ $(grep -Fxc -- "$esperado" "$LOG_SERVICO/$arquivo") == 1 ]] ||
    falhar "O cron não despachou uma única vez a sentinela $arquivo."
done

if [[ $MODO == postgres || $MODO == final ]]; then
  conjunto=$(awk '/^Conjunto / { print $2 }' "$LOG")
  [[ $conjunto =~ ^frequenciapp-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$ ]] || falhar 'Conjunto inválido.'
  "${limpo[@]}" "$BIN" situacao --json |
    jq -e --arg conjunto "$conjunto" '
      .ok == true and .dados.quantidade == 1 and
      (.dados.conjuntos | length) == 1 and
      (.dados.confirmacoes | length) == 1 and
      .dados.ultimoDisponivel.nome == $conjunto and
      .dados.ultimoConfirmado.nome == $conjunto
    ' >/dev/null || falhar 'A situação não registra um único conjunto confirmado.'
  "${limpo[@]}" "$BIN" verificar --conjunto "$conjunto" --json | jq -e '.ok' >/dev/null
  "${limpo[@]}" "$BIN" verificar --conjunto "$conjunto" --remoto --json | jq -e '.ok' >/dev/null
  backup_dir="$RAIZ/var/backups/frequenciapp/banco"
  membro=$(jq -er '.membros[0].nome' "$backup_dir/$conjunto.json") ||
    falhar 'O manifesto local não informa o membro do conjunto.'
  [[ $membro =~ ^frequenciapp-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}\.dump\.age$ ]] ||
    falhar 'O membro local do conjunto tem nome inesperado.'
  rm -f -- "$backup_dir/$membro" "$backup_dir/$membro.sha256"
  [[ ! -e $backup_dir/$membro && ! -e $backup_dir/$membro.sha256 &&
    -z $(find "$backup_dir" -maxdepth 1 -name '*.dump.*' -print -quit) ]] ||
    falhar 'Não foi possível remover o dump local antes da restauração remota.'
  scratch=$("${limpo[@]}" "$BIN" restaurar --conjunto "$conjunto" --origem remoto \
    --identidade "$RAIZ/etc/frequenciapp/age.txt" --confirmar --json |
    jq -er 'select(.ok and .dados.origem == "remoto" and .dados.usuarioRestauracao == "qa_restaurador") | .dados.scratch') ||
    falhar 'A restauração da cópia remota não foi confirmada.'
  [[ $scratch =~ ^frequencia-restore-[0-9a-f]{8}$ && ! -e $backup_dir/$membro ]] ||
    falhar 'A restauração remota não reconheceu o banco scratch ou manteve o dump local.'
fi
printf 'Despacho do cron confirmado (modo %s).\n' "$MODO"
