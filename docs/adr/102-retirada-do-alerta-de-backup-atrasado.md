# ADR-102: retirada do alerta de backup atrasado sem produtor

## Estado

Aceita em 2026-12-22.

## Contexto

A regra `FrequenciappBackupAtrasado` consultava a série
`frequenciapp_backup_ultimo_sucesso_timestamp_seconds`, publicada apenas pelo
produtor Bash legado em `$ESTADO_DIR/metricas/ultimo-backup.prom`. O executor
`frequenciapp-manutencao` grava `ultimo-backup.json` e não publica essa série.
Manter a regra e o coletor de textfile do node exporter deixaria um alerta sem
produtor e uma montagem sem uso.

## Decisão

- Retirar a regra `FrequenciappBackupAtrasado`, o coletor de textfile do node
  exporter e a montagem de `$ESTADO_DIR/metricas` na configuração de
  observabilidade.
- Registrar que o backup atrasado passa a depender de conferência operacional
  por `frequenciapp-manutencao situacao --json`, `ultimo-backup.json`, logs do
  cron e `instalar.sh situacao` ou `diagnosticar`.
- Não criar nesta mudança um exportador novo. Um alerta automático de backup
  atrasado exige decisão própria, com produtor confiável, limiar, ensaio e
  documentação.

## Alternativas

- Manter a regra sem métrica: deixaria um alerta ativo que nunca dispara.
- Criar um exportador Prometheus lendo `ultimo-backup.json`: adiciona um serviço
  ou script com permissões, tratamento de arquivo atômico e provas próprias.
- Criar uma verificação agendada externa ao Prometheus: exige definir o canal de
  notificação e a operação da rotina.

## Consequências

- O painel e o Alertmanager deixam de exibir uma regra cuja série nunca é
  publicada pelo executor atual.
- Não há alerta automático de idade do backup enquanto uma decisão futura não
  criar outro mecanismo.
- A conferência do backup continua possível pelo estado do executor e pelos
  comandos do instalador.
