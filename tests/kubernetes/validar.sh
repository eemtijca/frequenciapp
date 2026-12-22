#!/usr/bin/env bash
# Exercita o chart Kubernetes sem cluster real: helm, kubeconform, agenda e backup das planilhas.
set -Eeuo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CHART="infra/kubernetes/frequenciapp"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/frequenciapp-k8s.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

DOCKER_BIN="${DOCKER_BIN:-docker}"
HELM_IMAGE="${HELM_IMAGE:-alpine/helm:latest@sha256:e3f8d5c462d75470fbb1fce79ad5c20063657096d1f98c0fcea869e2600e2e5e}"
KUBECONFORM_IMAGE="${KUBECONFORM_IMAGE:-ghcr.io/yannh/kubeconform:latest@sha256:faffaf43f95aa6425306e1ab8d6fcad72acb9049158f38e574c085ea1ec0f64e}"
NODE_IMAGE="${NODE_IMAGE:-node:26.13.1-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1}"
REPO_HOST="${REPO_HOST:-$REPO}"

converter=false
case "$REPO_HOST" in
  [A-Za-z]:*) converter=true ;;
esac

host_path() {
  if [ "$converter" = true ]; then
    if command -v wslpath >/dev/null 2>&1; then
      wslpath -w "$1"
    elif command -v cygpath >/dev/null 2>&1; then
      cygpath -w "$1"
    else
      printf '%s\n' "$1"
    fi
  else
    printf '%s\n' "$1"
  fi
}

docker_run() {
  "$DOCKER_BIN" run --rm "$@"
}

helm() {
  docker_run -v "$(host_path "$REPO"):/repo" -w /repo "$HELM_IMAGE" "$@"
}

kubeconform_file() {
  docker_run -i "$KUBECONFORM_IMAGE" -strict -summary -kubernetes-version 1.27.0 - <"$1"
}

kubeconform_servicemonitor() {
  # A CRD do Prometheus Operator não está nos esquemas padrão do kubeconform.
  docker_run -i "$KUBECONFORM_IMAGE" -strict -summary -kubernetes-version 1.27.0 \
    -ignore-missing-schemas - <"$1"
}

falhar() {
  printf '[kubernetes] %s\n' "$*" >&2
  exit 1
}

exigir_texto() {
  grep -q -- "$1" "$2" || falhar "Não encontrado em $2: $1"
}

exigir_ausencia() {
  if grep -q -- "$1" "$2"; then
    falhar "Encontrado indevidamente em $2: $1"
  fi
}

valor_anotacao() {
  local arquivo="$1"
  local chave="$2"
  grep -m1 "checksum/$chave:" "$arquivo" | sed 's/.*: //' || true
}

valores_backup=(
  --set existingSecret=frequenciapp-segredos
  --set image.tag=1.2.3
  --set backupImage.tag=1.2.3
  --set backup.enabled=true
  --set backup.filesSecret=frequenciapp-backup-arquivos
  --set backup.spreadsheets.existingSecret=frequenciapp-backup-planilhas
  --set backup.spreadsheets.persistence.enabled=true
)

printf '[kubernetes] Lint do chart\n'
helm lint "$CHART" --namespace frequenciapp --set existingSecret=frequenciapp-segredos
helm lint "$CHART" --namespace frequenciapp "${valores_backup[@]}"
helm lint "$CHART" --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set metrics.serviceMonitor.enabled=true

printf '[kubernetes] Template e kubeconform\n'
helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos >"$TMP/instalacao.yaml"
helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --is-upgrade \
  "${valores_backup[@]}" >"$TMP/upgrade.yaml"
kubeconform_file "$TMP/instalacao.yaml"
kubeconform_file "$TMP/upgrade.yaml"

printf '[kubernetes] ServiceMonitor desligado por padrão\n'
exigir_ausencia 'kind: ServiceMonitor' "$TMP/instalacao.yaml"
helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set metrics.serviceMonitor.bearerTokenSecret.name=frequenciapp-metricas \
  --show-only templates/deployment.yaml >"$TMP/deployment-sm-desligado.yaml"
exigir_ausencia '- name: METRICAS_TOKEN' "$TMP/deployment-sm-desligado.yaml"

printf '[kubernetes] Token no Secret gerenciado\n'
helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set secrets.create=true \
  --set metrics.token=token-sintetico \
  --set metrics.serviceMonitor.enabled=true \
  --set image.tag=1.2.3 >"$TMP/metricas-gerenciado.yaml"
exigir_texto 'kind: ServiceMonitor' "$TMP/metricas-gerenciado.yaml"
exigir_texto 'METRICAS_TOKEN: "token-sintetico"' "$TMP/metricas-gerenciado.yaml"
grep -q 'name: "frequenciapp"' < <(grep -A2 'credentials:' "$TMP/metricas-gerenciado.yaml") ||
  falhar 'O ServiceMonitor não aponta para o Secret gerenciado.'
grep -q 'key: "METRICAS_TOKEN"' < <(grep -A2 'credentials:' "$TMP/metricas-gerenciado.yaml") ||
  falhar 'O ServiceMonitor não usa a chave padrão METRICAS_TOKEN.'
exigir_ausencia '- name: METRICAS_TOKEN' "$TMP/metricas-gerenciado.yaml"
kubeconform_servicemonitor "$TMP/metricas-gerenciado.yaml"

printf '[kubernetes] Token no existingSecret\n'
helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set image.tag=1.2.3 \
  --set metrics.serviceMonitor.enabled=true \
  --set metrics.serviceMonitor.labels.equipe=observabilidade >"$TMP/metricas-existing.yaml"
exigir_texto 'kind: ServiceMonitor' "$TMP/metricas-existing.yaml"
exigir_texto 'port: http' "$TMP/metricas-existing.yaml"
exigir_texto 'path: /api/metricas' "$TMP/metricas-existing.yaml"
exigir_texto 'type: Bearer' "$TMP/metricas-existing.yaml"
exigir_texto 'interval: "30s"' "$TMP/metricas-existing.yaml"
exigir_texto 'scrapeTimeout: "10s"' "$TMP/metricas-existing.yaml"
exigir_texto 'app.kubernetes.io/managed-by: Helm' "$TMP/metricas-existing.yaml"
exigir_texto 'equipe: observabilidade' "$TMP/metricas-existing.yaml"
grep -q 'name: "frequenciapp-segredos"' < <(grep -A2 'credentials:' "$TMP/metricas-existing.yaml") ||
  falhar 'O ServiceMonitor não deriva o nome do existingSecret.'
grep -q 'key: "METRICAS_TOKEN"' < <(grep -A2 'credentials:' "$TMP/metricas-existing.yaml") ||
  falhar 'O ServiceMonitor não usa a chave padrão no existingSecret.'
exigir_ausencia '- name: METRICAS_TOKEN' "$TMP/metricas-existing.yaml"
kubeconform_servicemonitor "$TMP/metricas-existing.yaml"

helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set metrics.serviceMonitor.enabled=true \
  --set metrics.serviceMonitor.bearerTokenSecret.name=frequenciapp-segredos \
  --show-only templates/deployment.yaml >"$TMP/deployment-existing-explicito.yaml"
exigir_ausencia '- name: METRICAS_TOKEN' "$TMP/deployment-existing-explicito.yaml"

printf '[kubernetes] Chave própria no existingSecret\n'
helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set metrics.serviceMonitor.enabled=true \
  --set metrics.serviceMonitor.bearerTokenSecret.key=TOKEN_CUSTOM \
  --show-only templates/servicemonitor.yaml >"$TMP/servicemonitor-chave.yaml"
grep -q 'name: "frequenciapp-segredos"' < <(grep -A2 'credentials:' "$TMP/servicemonitor-chave.yaml") ||
  falhar 'O ServiceMonitor não deriva o nome do existingSecret com chave própria.'
grep -q 'key: "TOKEN_CUSTOM"' < <(grep -A2 'credentials:' "$TMP/servicemonitor-chave.yaml") ||
  falhar 'O ServiceMonitor não usa a chave configurada.'
helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set metrics.serviceMonitor.enabled=true \
  --set metrics.serviceMonitor.bearerTokenSecret.key=TOKEN_CUSTOM \
  --show-only templates/deployment.yaml >"$TMP/deployment-chave.yaml"
grep -q 'name: "frequenciapp-segredos"' < <(grep -A4 -- '- name: METRICAS_TOKEN' "$TMP/deployment-chave.yaml") ||
  falhar 'O Pod não lê a chave própria no mesmo Secret do ServiceMonitor.'
grep -q 'key: "TOKEN_CUSTOM"' < <(grep -A4 -- '- name: METRICAS_TOKEN' "$TMP/deployment-chave.yaml") ||
  falhar 'O Pod não usa a mesma chave própria do ServiceMonitor.'

printf '[kubernetes] Secret alternativo com nome e chave próprios\n'
helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set image.tag=1.2.3 \
  --set metrics.serviceMonitor.enabled=true \
  --set metrics.serviceMonitor.bearerTokenSecret.name=frequenciapp-metricas \
  --set metrics.serviceMonitor.bearerTokenSecret.key=token-coleta >"$TMP/metricas-alternativo.yaml"
exigir_texto 'kind: ServiceMonitor' "$TMP/metricas-alternativo.yaml"
grep -q 'name: "frequenciapp-metricas"' < <(grep -A2 'credentials:' "$TMP/metricas-alternativo.yaml") ||
  falhar 'O ServiceMonitor não aponta para o Secret alternativo.'
grep -q 'key: "token-coleta"' < <(grep -A2 'credentials:' "$TMP/metricas-alternativo.yaml") ||
  falhar 'O ServiceMonitor não usa a chave do Secret alternativo.'
grep -q 'name: "frequenciapp-metricas"' < <(grep -A4 -- '- name: METRICAS_TOKEN' "$TMP/metricas-alternativo.yaml") ||
  falhar 'O Pod não lê o token no Secret alternativo.'
grep -q 'key: "token-coleta"' < <(grep -A4 -- '- name: METRICAS_TOKEN' "$TMP/metricas-alternativo.yaml") ||
  falhar 'O Pod não usa a mesma chave do ServiceMonitor.'
total_secretrefs=$(grep -c 'secretRef:' "$TMP/metricas-alternativo.yaml" || true)
[ "$total_secretrefs" -eq 2 ] ||
  falhar 'O Deployment deve manter o envFrom do Secret principal nos dois contêineres.'
secretrefs_principais=$(grep -A1 'secretRef:' "$TMP/metricas-alternativo.yaml" | grep -c 'name: frequenciapp-segredos' || true)
[ "$secretrefs_principais" -eq 2 ] ||
  falhar 'O envFrom do Pod deixou de usar o Secret principal.'
kubeconform_servicemonitor "$TMP/metricas-alternativo.yaml"

printf '[kubernetes] Combinações recusadas\n'
if helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set metrics.serviceMonitor.enabled=true \
  --show-only templates/servicemonitor.yaml >"$TMP/servicemonitor-sem-secret.yaml" 2>"$TMP/servicemonitor-sem-secret.log"; then
  falhar 'O ServiceMonitor foi renderizado sem nome de Secret.'
fi
exigir_texto 'metrics.serviceMonitor.bearerTokenSecret.name' "$TMP/servicemonitor-sem-secret.log"

if helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set secrets.create=true \
  --set metrics.serviceMonitor.enabled=true \
  --show-only templates/servicemonitor.yaml >"$TMP/servicemonitor-sem-token.yaml" 2>"$TMP/servicemonitor-sem-token.log"; then
  falhar 'O ServiceMonitor foi renderizado com Secret gerenciado sem token.'
fi
exigir_texto 'O Secret gerenciado não tem METRICAS_TOKEN' "$TMP/servicemonitor-sem-token.log"

if helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set secrets.create=true \
  --set metrics.token=token-sintetico \
  --set metrics.serviceMonitor.enabled=true \
  --set metrics.serviceMonitor.bearerTokenSecret.key=TOKEN_CUSTOM \
  --show-only templates/servicemonitor.yaml >"$TMP/servicemonitor-chave-gerenciada.yaml" 2>"$TMP/servicemonitor-chave-gerenciada.log"; then
  falhar 'O ServiceMonitor aceitou chave própria no Secret gerenciado.'
fi
exigir_texto 'só oferece a chave METRICAS_TOKEN' "$TMP/servicemonitor-chave-gerenciada.log"

if helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set metrics.serviceMonitor.enabled=true \
  --set-string metrics.serviceMonitor.bearerTokenSecret.key= \
  --show-only templates/servicemonitor.yaml >"$TMP/servicemonitor-sem-chave.yaml" 2>"$TMP/servicemonitor-sem-chave.log"; then
  falhar 'O ServiceMonitor foi renderizado com chave vazia.'
fi
exigir_texto 'metrics.serviceMonitor.bearerTokenSecret.key' "$TMP/servicemonitor-sem-chave.log"

helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set secrets.create=true \
  --set metrics.token=token-sintetico \
  --show-only templates/secret.yaml >"$TMP/secret-metricas.yaml"
exigir_texto 'METRICAS_TOKEN: "token-sintetico"' "$TMP/secret-metricas.yaml"

helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set secrets.create=true \
  --set-string secrets.data.AUTH_SECRET=segredo-sintetico \
  --show-only templates/secret.yaml >"$TMP/secret-sem-metricas.yaml"
exigir_ausencia 'METRICAS_TOKEN' "$TMP/secret-sem-metricas.yaml"

if helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set secrets.create=true \
  --set metrics.token=token-sintetico \
  --set-string secrets.data.METRICAS_TOKEN=outro-token \
  --show-only templates/secret.yaml >"$TMP/secret-conflitante.yaml" 2>"$TMP/secret-conflitante.log"; then
  falhar 'O chart aceitou dois valores para METRICAS_TOKEN.'
fi
exigir_texto 'Use apenas metrics.token ou secrets.data.METRICAS_TOKEN' "$TMP/secret-conflitante.log"

printf '[kubernetes] Checksums de ConfigMap e Secret\n'
helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set-string config.TZ_APP=America/Fortaleza \
  --show-only templates/deployment.yaml >"$TMP/config-a.yaml"
helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set-string config.TZ_APP=America/Sao_Paulo \
  --show-only templates/deployment.yaml >"$TMP/config-b.yaml"
checksum_config_a=$(valor_anotacao "$TMP/config-a.yaml" config)
checksum_config_b=$(valor_anotacao "$TMP/config-b.yaml" config)
[ -n "$checksum_config_a" ] || falhar "O Deployment não tem checksum do ConfigMap."
[ "$checksum_config_a" != "$checksum_config_b" ] ||
  falhar "O checksum do ConfigMap não muda com o conteúdo."

helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set secrets.create=true \
  --set-string secrets.data.AUTH_SECRET=segredo-a \
  --show-only templates/deployment.yaml >"$TMP/secret-a.yaml"
helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set secrets.create=true \
  --set-string secrets.data.AUTH_SECRET=segredo-b \
  --show-only templates/deployment.yaml >"$TMP/secret-b.yaml"
checksum_secret_a=$(valor_anotacao "$TMP/secret-a.yaml" secret)
checksum_secret_b=$(valor_anotacao "$TMP/secret-b.yaml" secret)
[ -n "$checksum_secret_a" ] || falhar "O Deployment não tem checksum do Secret gerenciado."
[ "$checksum_secret_a" != "$checksum_secret_b" ] ||
  falhar "O checksum do Secret gerenciado não muda com o conteúdo."

helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set-string existingSecretRevision=1 \
  --show-only templates/deployment.yaml >"$TMP/revisao-1.yaml"
helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set-string existingSecretRevision=2 \
  --show-only templates/deployment.yaml >"$TMP/revisao-2.yaml"
checksum_revisao_1=$(valor_anotacao "$TMP/revisao-1.yaml" secret)
checksum_revisao_2=$(valor_anotacao "$TMP/revisao-2.yaml" secret)
[ "$checksum_revisao_1" != "$checksum_revisao_2" ] ||
  falhar "O checksum do existingSecret não usa a revisão explícita sem cluster."

printf '[kubernetes] PVC e fuso dos CronJobs\n'
total_pvcs=$(grep -c '^kind: PersistentVolumeClaim$' "$TMP/upgrade.yaml" || true)
[ "$total_pvcs" -eq 1 ] || falhar "O chart deve criar apenas o PVC das planilhas."
exigir_texto 'name: frequenciapp-backup-planilhas' "$TMP/upgrade.yaml"
exigir_texto 'helm.sh/resource-policy: keep' "$TMP/upgrade.yaml"
exigir_ausencia 'frequenciapp-backup-banco' "$TMP/upgrade.yaml"
exigir_ausencia 'backup-gate' "$TMP/upgrade.yaml"

helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --show-only templates/cronjob-backup-planilhas.yaml \
  "${valores_backup[@]}" >"$TMP/cronjob-planilhas.yaml"
exigir_texto 'claimName: frequenciapp-backup-planilhas' "$TMP/cronjob-planilhas.yaml"
exigir_texto 'value: /backups/planilhas' "$TMP/cronjob-planilhas.yaml"
exigir_texto 'mountPath: /backups' "$TMP/cronjob-planilhas.yaml"
exigir_texto 'command: \["bash", "backup-planilhas/interno.sh"\]' "$TMP/cronjob-planilhas.yaml"

total_fusos=$(grep -c 'timeZone: "America/Fortaleza"' "$TMP/upgrade.yaml" || true)
[ "$total_fusos" -eq 2 ] || falhar "Os dois CronJobs devem ter timeZone explícito."

helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set-string agenda.timeZone=America/Sao_Paulo \
  --show-only templates/cronjob-agenda.yaml >"$TMP/agenda-fuso.yaml"
exigir_texto 'timeZone: "America/Sao_Paulo"' "$TMP/agenda-fuso.yaml"

printf '[kubernetes] Agenda independente e timeout\n'
valor_env() {
  grep -A1 -- "- name: $1" "$2" | sed -n '2s/.*value: "\([^"]*\)".*/\1/p'
}
for mascara in 0 1 2 3 4 5 6 7; do
  notificacoes=false
  planilhas=false
  indicadores=false
  ((mascara & 1)) && notificacoes=true
  ((mascara & 2)) && planilhas=true
  ((mascara & 4)) && indicadores=true
  helm template frequenciapp "$CHART" \
    --namespace frequenciapp \
    --set existingSecret=frequenciapp-segredos \
    --set agenda.notifications="$notificacoes" \
    --set agenda.spreadsheets="$planilhas" \
    --set agenda.indicators="$indicadores" \
    --show-only templates/cronjob-agenda.yaml >"$TMP/agenda-$mascara.yaml"
  [ "$(valor_env AGENDA_NOTIFICACOES "$TMP/agenda-$mascara.yaml")" = "$notificacoes" ] ||
    falhar "AGENDA_NOTIFICACOES divergente na máscara $mascara."
  [ "$(valor_env AGENDA_PLANILHAS "$TMP/agenda-$mascara.yaml")" = "$planilhas" ] ||
    falhar "AGENDA_PLANILHAS divergente na máscara $mascara."
  [ "$(valor_env AGENDA_INDICADORES "$TMP/agenda-$mascara.yaml")" = "$indicadores" ] ||
    falhar "AGENDA_INDICADORES divergente na máscara $mascara."
done

helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --show-only templates/cronjob-agenda.yaml >"$TMP/agenda-padrao.yaml"
exigir_texto 'command: \["node", "scripts/servidor/agenda\.mjs"\]$' "$TMP/agenda-padrao.yaml"
[ "$(valor_env AGENDA_TIMEOUT "$TMP/agenda-padrao.yaml")" = "300" ] ||
  falhar 'AGENDA_TIMEOUT padrão deve ser 300.'
[ "$(valor_env AGENDA_URL "$TMP/agenda-padrao.yaml")" = "http://frequenciapp:3000" ] ||
  falhar 'AGENDA_URL padrão deve apontar para o Service interno.'

helm template frequenciapp "$CHART" \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set agenda.timeoutSeconds=45 \
  --set agenda.appUrl=http://agenda.interna:3000 \
  --show-only templates/cronjob-agenda.yaml >"$TMP/agenda-customizada.yaml"
[ "$(valor_env AGENDA_TIMEOUT "$TMP/agenda-customizada.yaml")" = "45" ] ||
  falhar 'AGENDA_TIMEOUT não usa agenda.timeoutSeconds.'
[ "$(valor_env AGENDA_URL "$TMP/agenda-customizada.yaml")" = "http://agenda.interna:3000" ] ||
  falhar 'AGENDA_URL não usa agenda.appUrl.'

for caso in 'agenda.notifications=sim|deve ser booleano' 'agenda.timeoutSeconds=0|deve ser um inteiro entre 1 e 2147483' 'agenda.timeoutSeconds=2147484|deve ser um inteiro entre 1 e 2147483'; do
  configuracao="${caso%%|*}"
  mensagem="${caso#*|}"
  if helm template frequenciapp "$CHART" \
    --namespace frequenciapp \
    --set existingSecret=frequenciapp-segredos \
    --set-string "$configuracao" \
    --show-only templates/cronjob-agenda.yaml >"$TMP/agenda-invalida.yaml" 2>"$TMP/agenda-invalida.log"; then
    falhar "O chart aceitou agenda inválida: $configuracao"
  fi
  exigir_texto "$mensagem" "$TMP/agenda-invalida.log"
done

printf '[kubernetes] Ensaios do chart concluídos.\n'
