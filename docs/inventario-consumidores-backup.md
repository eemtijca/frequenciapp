<!-- Inventaria os consumidores de backup durante a transição legado/Go. -->

# Consumidores do backup

O PR 03 lê o formato em `ESTADO_DIR/formato-backup.json`, arquivo privado com
`{"versao":1,"formato":"legado"}` ou `{"versao":1,"formato":"go","binario":"..."}`.
No formato Go, o conjunto vive em `BACKUP_BANCO_DIR/<conjunto>/<arquivo>` e o
inventário da CLI entrega `reciboSha256`; a prova confere esse hash e o layout.
O instalador cria o formato legado quando o arquivo ainda não existe. O produtor
legado também semeia esse arquivo na primeira geração que encontra o estado sem
formato, para que uma atualização direta sem reinstalação não fique sem
configuração. O produtor legado continua sendo o único escritor até o PR 04.

A prova comum é `scripts/servidor/backup-compat.mjs provar`. Ela lê o catálogo
de recibos do formato configurado, confere o escopo e os artefatos e devolve um
JSON normalizado com conjunto, recibo, hashes, captura, estado local/remoto e
escopo. Não lê `ultimo-backup.json` para escolher o conjunto. A prova não baixa
o remoto por padrão; `provar --remoto` faz a conferência ativa quando o
consumidor precisa dela. O campo `remotoRegistrado` preserva a confirmação
histórica do recibo para o atualizador.

| Consumidor                       | Entrada                                                           | Formato lido                                    | Situação no PR 03                                                             |
| -------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------- |
| Instalação inicial e revalidação | `scripts/instalador/passos/backup-inicial.mjs`                    | Prova comum com `--legado` e verificador legado | Legado neste recorte; Go recusado antes do produtor                           |
| Recuperação do instalador        | `scripts/instalador/operacao.mjs`                                 | Prova comum com `--legado` e verificador legado | Legado neste recorte; Go recusado antes do produtor                           |
| Agendador do instalador          | `scripts/instalador/passos/agendador.mjs` + `instalar-rotinas.sh` | `backup-banco.sh`                               | Legado; systemd e cron não recriam o produtor quando o formato é Go           |
| Controlador, atualização         | `scripts/servidor/controlador/cli.mjs` (`fixar`)                  | Prova comum + conjunto/hash da tentativa        | Legado neste recorte; Go recusado até vínculo independente com o alvo Compose |
| Atualizador                      | `scripts/servidor/atualizar.sh` (`validar_backup_obrigatorio`)    | Prova comum com `--legado` e registro remoto    | Legado neste recorte; Go recusado antes da CLI                                |
| Recuperação de migrações         | `scripts/servidor/recuperacao-migracoes-auto.mjs`                 | Prova comum, pin e intenção                     | Legado neste recorte; Go é recusado até prova de origem física                |
| Restauração                      | `scripts/servidor/restaurar.sh`                                   | Dump e ponteiro                                 | Legado; Go será o PR 08/11                                                    |
| Download                         | `scripts/servidor/baixar-backup.sh`                               | Dump e ponteiro                                 | Legado; Go será o PR 08/11                                                    |
| Dropbox                          | `scripts/servidor/dropbox-autoridade.mjs`                         | Recibo e ponteiro                               | Legado; Go será o PR 08/09                                                    |
| Catálogo e recibos               | `scripts/servidor/recibos.mjs`                                    | Recibo v1                                       | Preservado; não converte nem promove conjunto                                 |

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
- Consumidores legados recusam `go` antes de iniciar a CLI. A prova Go executa
  o binário com o UID/GID do dono do executável quando o leitor é root; assim a
  autoridade do marcador não vira execução root.
- O instalador mantém o verificador legado depois da prova quando o formato é
  `legado`, para preservar a conferência de banco, ambiente e remoto.
- Download, restauração, Dropbox e retenção remota recusam formato `go` com
  mensagem de comando ainda não disponível; a ausência do arquivo mantém o
  caminho legado de instalações anteriores.
- O CLI Go só é aceito com perfil de laboratório e binário absoluto indicado no
  arquivo de formato.

## Próximos cortes

O PR 04 só pode cortar o produtor quando o formato `go` estiver provisionado e
os consumidores indispensáveis tiverem prova Go com autoridade administrativa
para o binário. Neste recorte, instalador, atualizador, controlador e recuperação
recusam Go antes de qualquer execução; o adaptador Go permanece apenas em teste
de laboratório. O pin e a intenção do journal já fixam o conjunto exato do legado.
