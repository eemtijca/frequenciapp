# Backup do servidor

O backup separa o dump lógico do PostgreSQL da cópia das planilhas Google. O
banco é a fonte de verdade do aplicativo; as planilhas têm fórmulas e edições
manuais que não existem no banco. O Redis da fila não entra no backup, porque
é transporte recuperável e o PostgreSQL reconstrói os trabalhos quando o volume
é recriado.

O contrato completo do executor `frequenciapp-manutencao` está em
[manutencao/README.md](../manutencao/README.md), e a decisão da manutenção
mínima em três módulos está na [ADR-100](adr/100-manutencao-minima-em-tres-modulos.md).
O produtor agendado é o executor Go descrito no módulo. Conjuntos históricos
anteriores a esse executor usam o roteiro de
[restauração histórica](restauracao-legado.md).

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
versão.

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
uso. Conjuntos históricos anteriores ao executor Go seguem a
[restauração histórica](restauracao-legado.md).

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

O executor usa `manutencao.json`.

## Monitoramento

O executor `frequenciapp-manutencao` não publica métrica Prometheus de idade do
backup. As evidências são o manifesto local `diretorioBackup/<conjunto>.json`,
a confirmação remota
`diretorioEstado/conjuntos/<conjunto>.confirmacao.json`, o arquivo
`ultimo-backup.json` e a leitura de `situacao --json`, que separa inventário
local, confirmações históricas e `espelhoLocal` (`corresponde`, `ausente`,
`diverge`, `invalido` ou `inconclusivo`). A conferência do backup atrasado é
operacional, conforme o [guia de observabilidade](observabilidade.md#backup-atrasado).

O dump contém dados pessoais de menores. Restrinja o acesso ao diretório local,
ao destino remoto e às chaves; o provedor vê os arquivos cifrados e metadados
como nomes, tamanhos e horários. O backup não substitui a política de resposta
a incidentes da escola e nenhum teste usa dados reais.

## Kubernetes

O chart mantém o backup das planilhas descrito em [kubernetes.md](kubernetes.md)
e não fornece CronJob nem gate de backup do banco. O backup do banco em
Kubernetes deve ser operado fora do chart.

## Testes

O workflow `manutencao.yml` executa os testes Go de `manutencao/` e os ensaios
de integração em PostgreSQL 17 descartável com `rclone` local e `age` ou `gpg`,
incluindo backup, verificação, corrupção detectada, restauração local e remota,
confirmação explícita, trava ocupada e interrupção do dump. O ensaio focal em
Compose cobre ainda aplicação, rollback, reuso do contêiner anterior com recibo
durável e conciliação. O workflow `servidor.yml` mantém os testes das planilhas,
dos proxies, do Compose e da geografia.
