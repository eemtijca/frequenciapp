# Chart Helm do FrequenciApp

Chart de referência para executar o FrequenciApp em Kubernetes. A aplicação é a mesma imagem OCI usada no Compose; o chart não instala PostgreSQL e não impõe um controlador de Ingress.

A decisão e o contrato portátil estão na [ADR-064](../../../docs/adr/064-auto-hospedagem-servidor.md). O guia de servidor está em [auto-hospedagem.md](../../../docs/auto-hospedagem.md) e o backup em [backup-servidor.md](../../../docs/backup-servidor.md).

## O que o chart entrega

- Deployment com initContainer de migração e checksum de ConfigMap e Secret no template do Pod.
- Service ClusterIP na porta 3000.
- Ingress opcional.
- ConfigMap para variáveis não sensíveis.
- Secret opcional de desenvolvimento ou `existingSecret` para produção.
- ServiceAccount sem RBAC.
- Liveness por TCP e readiness em `/api/saude`.
- `emptyDir` para `/tmp` e `/app/.next/cache`.
- CronJob de agenda a cada cinco minutos.
- CronJob opcional e PVC do backup das planilhas; o backup do banco é operado fora do chart.
- HPA e PDB opcionais.

O chart não instala PostgreSQL, cert-manager, ingress controller, External Secrets, rclone ou chaves. Esses recursos são escolhidos pela organização.

## Pré-requisitos

- Kubernetes 1.27 ou superior.
- Helm 3.14 ou superior.
- PostgreSQL 17 acessível pelo cluster.
- Imagem da aplicação publicada em um registro acessível.
- Imagem de backup publicada no mesmo registro.
- Um Ingress Controller e uma fonte de certificado, quando houver exposição externa.

## Instalação rápida

Criar o namespace:

```bash
kubectl create namespace frequenciapp
```

Criar o Secret da aplicação:

```bash
kubectl -n frequenciapp create secret generic frequenciapp-segredos \
  --from-literal=DATABASE_URL='postgresql://usuario:senha@postgres:5432/frequencia' \
  --from-literal=DIRECT_URL='postgresql://usuario:senha@postgres:5432/frequencia' \
  --from-literal=AUTH_SECRET='segredo-de-sessao-com-32-caracteres' \
  --from-literal=CRON_SECRET='segredo-da-agenda-com-32-caracteres'
```

Instalar o chart:

```bash
helm upgrade --install frequenciapp infra/kubernetes/frequenciapp \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set image.tag=1.2.3 \
  --set ingress.enabled=true \
  --set ingress.className=nginx \
  --set ingress.hosts[0].host=frequencia.exemplo.br \
  --set ingress.tls[0].secretName=frequenciapp-tls \
  --set ingress.tls[0].hosts[0]=frequencia.exemplo.br
```

O exemplo acima usa `--set` para leitura. Em produção, usar um arquivo de valores privado, fora do Git.

## Segredos

O modo recomendado é `existingSecret`. As chaves esperadas:

| Chave          | Obrigatória | Uso                        |
| -------------- | ----------- | -------------------------- |
| `DATABASE_URL` | sim         | Conexão de runtime         |
| `DIRECT_URL`   | não         | Migrações                  |
| `AUTH_SECRET`  | sim         | Sessões e chaves derivadas |
| `CRON_SECRET`  | sim         | Agenda e fila              |
| `GOOGLE_*`     | não         | Integração com Planilhas   |
| `PUSH_VAPID_*` | não         | Notificações               |
| `FERIADOS_*`   | não         | Calendário letivo          |
| `ADMIN_*`      | não         | Bootstrap inicial          |

O chart não recomenda `secrets.create` em produção. Quando usado, os valores ficam no arquivo de valores e no histórico do Helm.

Para External Secrets, criar o Secret com as mesmas chaves e apontar `existingSecret` para o nome.

O template do Pod recebe a anotação `checksum/secret`. Com `secrets.create=true`, o checksum sai do conteúdo do Secret gerenciado. Com `existingSecret`, o Helm consulta o Secret no cluster e usa o conteúdo; quando a consulta não existe, como em `helm template` offline, o checksum usa `existingSecretRevision`. Ao trocar o Secret fora do Helm sem alterar a revisão, o rollout não é disparado. Atualizar `existingSecretRevision` é a forma explícita de provocar o rollout nesse caso.

O ConfigMap também entra no checksum do Pod pela anotação `checksum/config`. Alterar qualquer variável de `config` reinicia os Pods no próximo upgrade.

## Ingress e TLS

O chart não escolhe o controlador. Exemplos de anotações:

```yaml
ingress:
  enabled: true
  className: nginx
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-producao
  hosts:
    - host: frequencia.exemplo.br
      paths:
        - path: /
          pathType: Prefix
  tls:
    - secretName: frequenciapp-tls
      hosts:
        - frequencia.exemplo.br
```

Para CA interna, criar um Secret TLS com o certificado da escola e apontar `ingress.tls[0].secretName`. O Ingress Controller precisa confiar na CA e repassar `X-Forwarded-For`, `X-Forwarded-Proto` e `X-Forwarded-Host`.

O chart não instala cert-manager.

## Migrações

O initContainer executa:

```text
node ./docker/app/migrar.mjs
```

O contêiner principal recebe `MIGRAR_NA_PARTIDA=false`. O migrador usa a trava consultiva do banco e a conferência de checksum já existente.

### Confirmação de backup antes do upgrade

O chart não instala gate de backup nem CronJob de backup do banco. O backup do
banco em Kubernetes deve ser operado fora do chart, com a política própria de
retenção e restauração. Recomendações:

- primeira instalação com `replicaCount: 1`;
- revisar migrações destrutivas no CHANGELOG;
- não escalar réplicas durante uma migração longa;
- em caso de falha, o Pod reinicia e repete a migração, e a trava evita concorrência.

## Agenda

O CronJob mantém `node scripts/servidor/agenda.mjs`, o mesmo comando do Compose. Na imagem nova, essa entrada apenas inicia a agenda em Go, que chama:

- `/api/notificacoes/agenda`;
- `/api/planilha/fila/agenda`;
- `/api/indicadores/agenda`.

A URL interna padrão é `http://<release>:3000`. A URL aceita um caminho base, mas não credenciais, consulta ou fragmento. O segredo vem de `CRON_SECRET`. A janela UTC de cinco minutos é fixada no início da execução e enviada somente aos indicadores.

O comando funciona com a imagem anterior e com a imagem da transição. Na imagem nova, o binário Go é obrigatório; sem ele, a agenda falha sem execução alternativa. Antes da retirada futura da entrada histórica, conferir as imagens elegíveis para retorno e os comandos dos CronJobs e Jobs existentes: um Job já criado conserva o comando original.

```yaml
agenda:
  enabled: true
  notifications: true
  spreadsheets: true
  indicators: true
  schedule: "*/5 * * * *"
  timeZone: "America/Fortaleza"
  timeoutSeconds: 300
  appUrl: ""
  existingSecret: ""
```

Cada seletor liga ou desliga uma chamada independente. Uma falha em uma rotina não impede as seguintes. `timeoutSeconds` é validado entre 1 e 2147483 e vale para cada requisição.

O campo `timeZone` é sempre renderizado e exige Kubernetes 1.27 ou superior. O padrão é `America/Fortaleza` e pode ser sobrescrito em `agenda.timeZone` e `backup.spreadsheets.timeZone`.

## Backup

O backup das planilhas é opcional e desativado por padrão. Quando `backup.enabled=true`, o chart cria o CronJob de planilhas e, com persistência habilitada, o PVC `-backup-planilhas`. O backup do banco não é fornecido pelo chart.

### Secret de arquivos

O `backup.filesSecret` deve conter o `rclone.conf` usado pelo transporte das planilhas. O arquivo é montado em `/etc/frequenciapp` com modo 0440 e `fsGroup` 1000.

### Secret das planilhas

O `backup.spreadsheets.existingSecret` deve conter:

| Chave                | Uso                                           |
| -------------------- | --------------------------------------------- |
| `BACKUP_ORIGEM`      | Origem rclone                                 |
| `BACKUP_DESTINO`     | Destino rclone                                |
| `BACKUP_CHAVE`       | Chave do ZIP AES-256                          |
| `RCLONE_CONFIG_PASS` | Senha da configuração do rclone, quando usada |

### PVC, estado e fuso

O backup das planilhas usa o PVC `-backup-planilhas` em `/backups/planilhas` e mantém o pacote confirmado e o `.confirmado.json`. O PVC carrega `helm.sh/resource-policy: keep` e não é removido pelo `helm uninstall`. A cópia local exige `backup.spreadsheets.persistence.enabled=true`; sem o PVC, o destino remoto precisa estar configurado.

```yaml
backup:
  enabled: true
  filesSecret: frequenciapp-backup-arquivos
  spreadsheets:
    enabled: true
    existingSecret: frequenciapp-backup-planilhas
    timeZone: America/Fortaleza
    persistence:
      enabled: true
      size: 10Gi
```

## Atualização e rollback

Atualizar a imagem:

```bash
helm upgrade frequenciapp infra/kubernetes/frequenciapp \
  --namespace frequenciapp \
  --reuse-values \
  --set image.tag=1.2.4 \
  --set backupImage.tag=1.2.4
```

O initContainer aplica as migrações antes de o contêiner principal iniciar. O rollout usa `RollingUpdate`.

Rollback do Helm:

```bash
helm history frequenciapp --namespace frequenciapp
helm rollback frequenciapp <revisao> --namespace frequenciapp
```

O rollback do Helm não desfaz migração aplicada. Em caso de migração destrutiva, usar o runbook de restauração.

## Testes

O ensaio reproduzível roda em contêiner e não usa cluster:

```bash
bash tests/kubernetes/validar.sh
```

Ele executa `helm lint`, `helm template`, `kubeconform -strict` e confere os checksums de ConfigMap e Secret, o PVC das planilhas, o `timeZone`, o backup das planilhas e as oito combinações da agenda.

Validação manual:

```bash
helm lint infra/kubernetes/frequenciapp
helm template frequenciapp infra/kubernetes/frequenciapp \
  --namespace frequenciapp \
  --set existingSecret=frequenciapp-segredos \
  --set image.tag=1.2.3 >/tmp/frequenciapp.yaml
kubeconform -strict -summary /tmp/frequenciapp.yaml
helm test frequenciapp --namespace frequenciapp
```

O `helm test` verifica `/api/saude` pelo Service interno.

## Remoção

```bash
helm uninstall frequenciapp --namespace frequenciapp
kubectl delete namespace frequenciapp
```

Os PVCs de backup não são removidos automaticamente por causa da anotação `helm.sh/resource-policy: keep`. Conferir a política de retenção antes de apagar. Uma reinstalação que precise recriar os volumes exige a remoção manual dos PVCs antigos.

## Limitações

- O chart não instala PostgreSQL.
- O chart não instala cert-manager, ingress controller, External Secrets ou operador de backup.
- O backup local das planilhas em PVC não é recuperação de desastre. O backup do banco em Kubernetes é responsabilidade de mecanismo externo ao chart.
- O CronJob de backup usa a imagem de backup, não a imagem da aplicação.
- O `values.exemplo.yaml` é ilustrativo e não contém segredos reais.
- A primeira instalação deve usar uma réplica. O aumento de réplicas depende de migração concluída e do limite de tentativas compartilhado no banco.
- O teste `helm test` depende de a imagem estar acessível ao cluster.

## Contratos operacionais

A agenda expõe `agenda.notifications`, `agenda.spreadsheets` e `agenda.indicators`, todos booleanos com padrão `true`, além de `agenda.timeoutSeconds`. Valores desligados não geram chamadas. Manter apenas uma agenda ativa de indicadores entre plataformas.
