# Backup do servidor

O backup separa o dump lógico do PostgreSQL da cópia das planilhas Google. O
banco é a fonte de verdade do aplicativo; as planilhas têm fórmulas e edições
manuais que não existem no banco. O Redis da fila não entra no backup, porque
é transporte recuperável e o PostgreSQL reconstrói os trabalhos quando o volume
é recriado.

O contrato completo do executor `frequenciapp-manutencao` está em
[manutencao/README.md](../manutencao/README.md), e a decisão da manutenção
mínima em três módulos está na [ADR-100](adr/100-manutencao-minima-em-tres-modulos.md).
Enquanto o corte único não ocorre, o produtor agendado da produção continua no
caminho legado; o executor novo já está publicado como par versionado e é
operado pela CLI descrita no módulo. A receita de restauração dos conjuntos
legados, as chaves em estação isolada, as verificações pós-restore e a retenção
que rege esse produtor estão em [restauracao-legado.md](restauracao-legado.md).

## Backup do banco pelo executor

```bash
frequenciapp-manutencao backup --json
frequenciapp-manutencao backup --simular --json
frequenciapp-manutencao verificar --conjunto NOME --json
frequenciapp-manutencao verificar --conjunto NOME --remoto --json
frequenciapp-manutencao confirmar-remoto --conjunto NOME --confirmar --json
```

O fluxo adquire a trava, abre uma transação `REPEATABLE READ` somente leitura
no serviço do banco, executa `pg_dump` em streaming para `age` ou `gpg` e grava
no máximo um arquivo parcial cifrado, nunca um dump claro. Antes de publicar o
nome final, valida e serializa um manifesto v1 imutável, com exatamente um
membro, tamanho limitado, JSON estrito e sem substituição de arquivo existente.
Em seguida grava a evidência de origem local em
`diretorioEstado/conjuntos/<conjunto>.origem.json`, envia o membro e o `.sha256`
com `rclone copy --immutable`, relê o membro remoto e publica o manifesto por
último. A confirmação remota fica separada em
`diretorioEstado/conjuntos/<conjunto>.confirmacao.json` e só é gravada depois da
releitura do manifesto.

O `--simular` valida configuração, Compose e uma consulta de leitura sem criar
diretório, trava, parcial ou conjunto. O `verificar` local ou remoto apenas
calcula hashes e tamanhos, relê o manifesto e o `.sha256` e não escreve estado
nem decifra. O `confirmar-remoto` exige o manifesto local como espelho de
origem, relê o remoto sob a trava e grava o registro separado; não republica um
manifesto ausente. O formato do executor não tem expurgo automático nesta
versão; a retenção do produtor legado está indicada em
[restauracao-legado.md](restauracao-legado.md#retenção-que-rege-o-produtor-legado).

Os conjuntos, manifestos e registros de estado vivem em diretórios privados
informados em `manutencao.json`; a chave privada fica fora do servidor e nunca
entra no manifesto, no estado ou na linha de comando. O `rclone.conf` original
é passado ao upload; leituras remotas usam uma cópia temporária privada para não
alterar a configuração original. Detalhes de cifra, transporte, limites e
recuperação de tentativa incerta estão em
[manutencao/README.md](../manutencao/README.md).

## Restauração e recuperação

A CLI restaura apenas em banco scratch novo e vazio, com papel dedicado limitado
e conferência de contagens e tabela-testemunha. Ela nunca troca o banco vivo.
O procedimento manual de promoção, com escritores parados, troca de nomes no
PostgreSQL e retorno ao banco anterior em caso de falha, está no
[runbook de restauração em produção](../manutencao/README.md#restaurar-em-produção-manual).

Em estado bloqueado por uma atualização, `backup --recuperacao --transacao ID
--confirmar` e `restaurar --recuperacao --transacao ID --confirmar` atuam somente
para a transação do journal, exigem escritores drenados e anexam eventos ao
registro sem apagá-lo. A promoção do banco restaurado continua manual, e a
conclusão depende de `atualizar conciliar` reconhecer o destino restaurado em
uso. Conjuntos do produtor legado continuam seguindo a
[restauração do backup legado](restauracao-legado.md) até a remoção dos scripts
antigos, com a retenção descrita nesse guia; os perfis Controlador e Dropbox em
transição estão em [controlador-manutencao.md](controlador-manutencao.md) e
[dropbox-retencao.md](dropbox-retencao.md).

## Backup das planilhas

O módulo `backup-planilhas/` mantém a rotina do contêiner `backup-planilhas`:
ZIP com AES-256, manifesto e confirmação próprios, transporte por rclone e
cópia local opcional em `BACKUP_PLANILHAS_DIR`. O contêiner usa as variáveis
`BACKUP_ORIGEM`, `BACKUP_DESTINO`, `BACKUP_CHAVE`, `BACKUP_RCLONE_CONFIG` e
`RCLONE_CONFIG_PASS`, quando a configuração estiver cifrada. A exportação para
xlsx não preserva todos os recursos do Google Planilhas e não há garantia de
retrato transacional; o banco continua sendo a fonte de verdade.

## Chaves e custódia

- O dump é cifrado antes de sair do servidor; a chave privada fica fora dele,
  em cofre ou gerenciador de senhas, com dois custodiantes.
- A chave pública age ou a chave pública GPG fica no servidor; a chave privada
  correspondente só é apresentada na restauração, na estação autorizada.
- O token rclone, `RCLONE_CONFIG_PASS`, o `AUTH_SECRET` e as credenciais da
  role de backup são segredos de custódia equivalente.
- Mantenha chaves antigas enquanto existirem cópias que dependam delas e
  registre rotações com teste de decifração.
- Nunca coloque chaves, `rclone.conf`, `app.env` ou dados de alunos no Git, em
  issue, log ou captura.

As variáveis do produtor legado permanecem em
`infra/servidor/servidor.env.example` e nos guias de transição até a remoção do
legado; o executor novo usa `manutencao.json`.

## Métrica legada e monitoramento

A métrica abaixo é publicada pelo produtor legado (`scripts/servidor/backup-banco.sh`),
não pelo executor `frequenciapp-manutencao`, que não atualiza
`ultimo-backup.prom`. Depois de um backup verificado, a rotina legada publica o
instante do último sucesso em `$ESTADO_DIR/metricas/ultimo-backup.prom`:

```text
# HELP frequenciapp_backup_ultimo_sucesso_timestamp_seconds Momento do último backup verificado.
# TYPE frequenciapp_backup_ultimo_sucesso_timestamp_seconds gauge
frequenciapp_backup_ultimo_sucesso_timestamp_seconds 1762486200
```

- O diretório `$ESTADO_DIR/metricas` usa `modo 755` e o arquivo usa `modo 644`
  para o node exporter ler o conteúdo pelo coletor de textfile.
- A escrita é atômica e uma falha de backup não altera o último instante bom.
- A conferência de planejamento do produtor legado usa `--sem-escrita` para
  não criar diretórios, temporários ou trava na instalação.
- A regra legada `FrequenciappBackupAtrasado` dispara quando o instante tem
  mais de `24 horas`; antes do primeiro backup legado verificado, o arquivo não
  existe e a ausência é conferida pelo `ultimo-backup.json`, pelo cron e pelo
  `MAILTO`. A regra acompanha apenas o produtor legado e não reflete os
  backups feitos pelo executor novo.
- O conteúdo não contém caminho, host, chave, nome de dump ou dado escolar.

As evidências do executor novo são o manifesto local
`diretorioBackup/<conjunto>.json`, a confirmação remota
`diretorioEstado/conjuntos/<conjunto>.confirmacao.json` e a leitura de
`situacao --json`, que separa inventário local, confirmações históricas e
`espelhoLocal` (`corresponde`, `ausente`, `diverge`, `invalido` ou
`inconclusivo`). Não trate a métrica nem o alerta legados como prova de backup
do executor novo.

O dump contém dados pessoais de menores. Restrinja o acesso ao diretório local,
ao destino remoto e às chaves; o provedor vê os arquivos cifrados e metadados
como nomes, tamanhos e horários. O backup não substitui a política de resposta
a incidentes da escola e nenhum teste usa dados reais.

## Kubernetes

O chart continua com o contrato de PVC e destino remoto descrito em
[kubernetes.md](kubernetes.md): com PVC, o backup usa persistência local e não
exige destino remoto; sem PVC, a rotina exige `BACKUP_REMOTO` e conferência
remota. O gate de upgrade lê o recibo no PVC; sem PVC não há recibo para o gate,
e a dispensa explícita `backupGate.ensaioSemProtecao=true` é apenas modo de
ensaio, não recuperação comprovada.

No modo `url`, a produção e a conferência exigem acesso de leitura a
`pg_control_system().system_identifier`. Sem a função ou sem permissão, a
operação é recusada e o script não concede privilégios nem altera o banco. A
imagem de backup é construída a partir da imagem da aplicação e inclui
`postgresql-client-17`, `rclone`, `gnupg`, `age` e `curl`; o contrato do módulo
de planilhas é o mesmo do servidor.

## Testes

O workflow `manutencao.yml` executa os testes Go de `manutencao/` e os ensaios
de integração em PostgreSQL 17 descartável com `rclone` local e `age` ou `gpg`,
incluindo backup, verificação, corrupção detectada, restauração local e remota,
confirmação explícita, trava ocupada e interrupção do dump. O ensaio focal em
Compose cobre ainda aplicação, rollback, reuso do contêiner anterior com recibo
durável e conciliação. O workflow `servidor.yml` mantém os testes do produtor
legado e das planilhas enquanto esses caminhos permanecerem no repositório.
