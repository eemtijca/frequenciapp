<!-- Inventaria os consumidores de backup durante a transição legado/Go. -->

# Consumidores do backup

O PR 03 lê o formato em `ESTADO_DIR/formato-backup.json`, arquivo privado com
`{"versao":1,"formato":"legado"}` ou `{"versao":1,"formato":"go","binario":"..."}`.
O instalador cria o formato legado quando o arquivo ainda não existe. O produtor
legado continua sendo o único escritor até o PR 04.

A prova comum é `scripts/servidor/backup-compat.mjs provar`. Ela lê o catálogo
de recibos do formato configurado, confere o escopo e os artefatos e devolve um
JSON normalizado com conjunto, recibo, hashes, captura, estado local/remoto e
escopo. Não lê `ultimo-backup.json` para escolher o conjunto.

| Consumidor | Entrada | Formato lido | Situação no PR 03 |
| ---------- | ------- | ------------ | ----------------- |
| Instalação inicial e revalidação | `scripts/instalador/passos/backup-inicial.mjs` | Prova comum | Compatível com legado e Go |
| Recuperação do instalador | `scripts/instalador/operacao.mjs` | Prova comum | Compatível com legado e Go |
| Agendador do instalador | `scripts/instalador/passos/agendador.mjs` | `backup-banco.sh` | Continua legado; nenhum agendador Go neste PR |
| Controlador, atualização | `scripts/servidor/controlador/cli.mjs` (`fixar`) | Prova comum | Compatível; o ponteiro continua apenas como artefato histórico do pin |
| Atualizador | `scripts/servidor/atualizar.sh` (`validar_backup_obrigatorio`) | Prova comum | Compatível com legado e Go |
| Recuperação de migrações | `scripts/servidor/recuperacao-migracoes-auto.mjs` | Recibo, pin e ponteiro | Permanece legado; Go exige o recibo ligado à operação no PR de corte |
| Restauração | `scripts/servidor/restaurar.sh` | Dump e ponteiro | Legado; Go será o PR 08/11 |
| Download | `scripts/servidor/baixar-backup.sh` | Dump e ponteiro | Legado; Go será o PR 08/11 |
| Dropbox | `scripts/servidor/dropbox-autoridade.mjs` | Recibo e ponteiro | Legado; Go será o PR 08/09 |
| Catálogo e recibos | `scripts/servidor/recibos.mjs` | Recibo v1 | Preservado; não converte nem promove conjunto |

## Regras de recusa

- Formato ausente, inválido ou diferente do configurado: recusar.
- Conjunto ausente, incompleto, adulterado, incerto ou de outro escopo: recusar.
- Falha do formato escolhido não tenta o outro formato.
- O ponteiro não é autoridade de seleção; quando ainda existe, é copiado ao pin
  apenas para continuidade histórica.
- O CLI Go só é aceito com perfil de laboratório e binário absoluto indicado no
  arquivo de formato.

## Próximos cortes

O PR 04 só pode cortar o produtor quando o formato `go` estiver provisionado e
os consumidores indispensáveis tiverem prova Go. A recuperação de migrações
ainda precisa ligar o recibo Go à operação antes do corte; enquanto isso, o
formato `go` deve permanecer bloqueado nesse consumidor.
