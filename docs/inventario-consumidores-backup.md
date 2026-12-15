<!-- Inventaria os consumidores de backup e o estado atual do formato legado. -->

# Consumidores do backup

O formato de leitura é declarado no arquivo protegido
`ESTADO_DIR/formato-backup.json`: `{"versao":1,"formato":"legado"}` ou
`{"versao":1,"formato":"go","binario":"..."}`. O formato Go descrevia conjuntos
em `BACKUP_BANCO_DIR/<conjunto>/<arquivo>` e uma CLI própria de laboratório. O
módulo Go, a CLI de laboratório e os ensaios dedicados saíram do repositório.
Nesta revisão, o produtor legado é o único escritor e os consumidores recusam
`go` sem tentar o formato legado. O instalador cria o formato legado quando o
arquivo ainda não existe, e o produtor legado semeia esse arquivo na primeira
geração que encontra o estado sem formato, para que uma atualização direta sem
reinstalação não fique sem configuração.

A prova comum é `scripts/servidor/backup-compat.mjs provar`. Ela lê o catálogo
de recibos do formato configurado, confere o escopo e os artefatos e devolve um
JSON normalizado com conjunto, recibo, hashes, captura, estado local/remoto e
escopo. Não lê `ultimo-backup.json` para escolher o conjunto. A prova não baixa
o remoto por padrão; `provar --remoto` faz a conferência ativa quando o
consumidor precisa dela. O campo `remotoRegistrado` preserva a confirmação
histórica do recibo para o atualizador.

| Consumidor                       | Entrada                                                           | Formato lido                                    | Situação atual                                         |
| -------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------ |
| Instalação inicial e revalidação | `scripts/instalador/passos/backup-inicial.mjs`                    | Prova comum com `--legado` e verificador legado | Legado; Go recusado antes do produtor                  |
| Recuperação do instalador        | `scripts/instalador/operacao.mjs`                                 | Prova comum com `--legado` e verificador legado | Legado; Go recusado antes do produtor                  |
| Agendador do instalador          | `scripts/instalador/passos/agendador.mjs` + `instalar-rotinas.sh` | `backup-banco.sh`                               | Legado; o cron de transição recusa o formato Go        |
| Controlador, atualização         | `scripts/servidor/controlador/cli.mjs` (`fixar`)                  | Prova comum + conjunto/hash da tentativa        | Legado; Go recusado antes da intenção                  |
| Atualizador                      | `scripts/servidor/atualizar.sh` (`validar_backup_obrigatorio`)    | Prova comum com `--legado` e registro remoto    | Legado; Go recusado antes de executar a rotina         |
| Recuperação de migrações         | `scripts/servidor/recuperacao-migracoes-auto.mjs`                 | Prova comum, pin e intenção                     | Legado; Go recusado sem prova e sem produtor publicado |
| Restauração                      | `scripts/servidor/restaurar.sh`                                   | Dump e ponteiro                                 | Legado; Go recusado nesta revisão                      |
| Download                         | `scripts/servidor/baixar-backup.sh`                               | Dump e ponteiro                                 | Legado; Go recusado nesta revisão                      |
| Dropbox                          | `scripts/servidor/dropbox-autoridade.mjs`                         | Recibo e ponteiro                               | Legado; Go recusado nesta revisão                      |
| Catálogo e recibos               | `scripts/servidor/recibos.mjs`                                    | Recibo v1                                       | Preservado; não converte nem promove conjunto          |

## Regras de recusa

- Formato ausente, inválido ou diferente do configurado: recusar.
- Conjunto ausente, incompleto, adulterado, incerto ou de outro escopo: recusar.
- Falha do formato escolhido não tenta o outro formato.
- O ponteiro não é autoridade de seleção; quando ainda existe, é copiado ao pin
  apenas para continuidade histórica. O produtor devolve o par
  `recibo`/`reciboSha256` (com arquivo, SHA, alvo e banco serializados em JSON)
  antes de soltar a trava; atualizador, troca de canal e instalador exigem esse
  par até a verificação, sem reler o ponteiro global.
- O atualizador exige o formato legado antes do produtor (inclusive no caminho
  manual), passa o diretório efetivo `${BACKUP_BANCO_DIR:-$BACKUP_DIR/banco}` à
  prova, exige `remotoRegistrado` e entrega `conjunto`/`reciboSha256` ao `fixar`;
  a recuperação refaz a leitura remota com o verificador próprio.
- O instalador usa a prova sem baixar o remoto e executa o verificador legado
  com `--recibo`/`--recibo-sha256`, vinculando banco, ambiente e remoto ao
  mesmo recibo.
- A leitura remota explícita respeita `BACKUP_TIMEOUT_DUMP_SEGUNDOS` e
  `BACKUP_LIMITE_MEMBRO_REMOTO_MB` (padrão 65536); o teto é aplicado durante a
  leitura, não depois do download. Tipo, nome e tamanho vêm de `rclone lsjson`.
- O instalador e a semeadura Bash entregam `formato-backup.json` ao dono do
  diretório de estado; a reconfiguração do controlador também semeia o legado
  ausente antes de publicar a nova geração. Root pode ler o marcador para a
  prova inicial, mas a rotina só aceita o próprio UID.
- O pin é validado contra o recibo fixado (`conjunto`/`reciboSha256`): o recibo
  e os artefatos declarados são obrigatórios, e `ponteiro.json` é opcional. Pins
  antigos sem `conjunto` mantêm a guarda legada de quatro membros. A recuperação
  com pin novo ignora o ponteiro atual/avançado e valida o par fixado pelo
  catálogo e pela intenção.
- Consumidores legados recusam `go` antes de executar qualquer comando; não há
  CLI Go publicada nesta revisão nem fallback para o formato legado.
- O instalador mantém o verificador legado depois da prova quando o formato é
  `legado`, para preservar a conferência de banco, ambiente e remoto.
- O marcador `go` é reconhecido apenas para recusa; não há binário Go publicado
  para adotá-lo.

## Estado atual

O módulo Go, a CLI de laboratório e os ensaios dedicados saíram do repositório.
O formato `go` continua sendo recusado por instalador, atualizador, controlador
e recuperação antes de executar qualquer produtor ou verificador legado. O
controlador mantém apenas a compatibilidade de leitura do marcador e o ramo de
cron externo condicionado às dependências já provisionadas fora do checkout
(systemd efetivo, unidades carregadas e notificador). A prévia `--plano` só
renderiza a linha e não atesta essas dependências; a guarda delas ocorre antes
da publicação em `--confirmar` e confere o cliente systemd efetivo, as unidades
carregadas, o fragmento e o executável do notificador e os timers concorrentes.
Essa guarda não executa nem comprova a presença ou a saúde do executável de
backup: a prova do produtor é independente e obrigatória antes de qualquer
troca; sem ela, a troca não pode ser iniciada mesmo que a guarda aceite as
unidades. Sem os artefatos externos que a guarda verifica, a confirmação recusa
antes de criar diretórios ou arquivos; em instalação sem colisão, nada é
publicado. Numa troca no mesmo destino, a agenda anterior já pode ter sido
retirada conforme o procedimento do guia do controlador; uma falha parcial pode
deixar cron, logrotate, perfil ou recibo escritos, e os resíduos devem ser
reconciliados e restaurados conforme esse procedimento. Esta revisão não cria
nem adota unidades Go. O produtor legado segue como único escritor e não há
fallback automático entre formatos.
