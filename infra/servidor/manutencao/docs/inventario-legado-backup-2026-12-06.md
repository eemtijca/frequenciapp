# Inventário do legado de backup no repositório

**Data:** 2026-12-06. **Base:** `6c6d0006`. **Escopo:** somente o repositório; não é inventário da instalação efetiva e não autoriza corte, revogação ou remoção.

Este inventário registra os caminhos do repositório que ainda podem produzir, consumir ou verificar o backup do banco. A instalação efetiva precisa de inventário próprio, com inodes, permissões, agendamentos, processos e credenciais reais, antes de qualquer corte.

## Produtores e chamadores

- `scripts/servidor/backup-banco.sh`: produtor principal Bash. Gera o dump PostgreSQL, cifra com GPG ou age, grava estado local, publica catálogo/recibos e pode acionar a cópia remota. Também aceita `--verificar` e `--sem-escrita`.
- `infra/servidor/systemd/frequenciapp-backup-banco.service` e `.timer`: unidade e timer do instalador, com `Persistent=true` e `[Install] WantedBy=timers.target`. O serviço usa a conta de implantação, lê `app.env`/`ops.env`, escreve em `ESTADO_DIR`, `LOG_DIR`, `BACKUP_DIR`, `CONFIG_DIR` e `LOCK_DIR` e pode falar com Docker e rede.
- `scripts/servidor/instalar-rotinas.sh`: instala uma linha de cron por usuário, apontando para `backup-banco.sh`; a linha existente pode ser recriada por reinstalação.
- `scripts/servidor/controlador/cron.mjs`: mantém a entrada do controlador (`BACKUP_HABILITADO`, `BACKUP_HORARIO`, ação `backup-banco`) e pode reconfigurá-la.
- `scripts/instalador/passos/agendador.mjs`: projeta `frequenciapp-backup-banco.timer`/`.service`, o horário civil, o `OnFailure` e os caminhos do perfil; uma nova execução do instalador pode recriar ou substituir as unidades.
- `scripts/instalador/passos/backup-inicial.mjs`: executa o produtor durante a instalação e verifica o primeiro conjunto.
- `scripts/servidor/atualizar.sh`: chama `backup-banco.sh` antes da troca e em verificações de transição.
- `scripts/servidor/restaurar.sh`: pode chamar o produtor antes de uma restauração.
- `scripts/servidor/dropbox-autoridade.mjs` e `scripts/servidor/dropbox-api.mjs`: publicam/verificam a cópia remota sob a autoridade de transporte e mantêm a trava/marcador do adaptador.
- `scripts/servidor/recibos.mjs` e `scripts/servidor/backup-recibos.mjs`: produzem e conferem recibos, catálogo e ponteiro de retomada.
- `scripts/servidor/validar-banco.mjs`, `scripts/servidor/baixar-backup.sh` e `scripts/servidor/backup-planilhas*.sh`: validação de identidade, download e rotinas de planilhas que compartilham estado, não o mesmo escopo do banco.

## Formatos e estado em jogo

- Conjunto local do banco sob `BACKUP_BANCO_DIR`, com dump cifrado, sidecar SHA-256, recibo e, quando configurado, ambiente cifrado.
- `ESTADO_DIR/ultimo-backup.json`, catálogo persistente de recibos e arquivos de pin usados pelo produtor e pelo instalador.
- Recibo plano/`original` do formato legado, consumido pelo diagnóstico Go (`internal/diagnostico`) e pela restauração `legado`.
- Espelho Dropbox com namespace, pasta, trava cooperativa e marcador de upload; a credencial OAuth não é o catálogo e não prova a recuperação.
- Trava de operações do produtor (`flock`/`SERVIDOR_LOCK_HERDADO`) e travas do controlador, do atualizador e do Dropbox.

## Consumidores e testes

- `tests/servidor/backup-restauracao.sh`, `tests/servidor/restauracao-url.sh`, `tests/servidor/dropbox-autoridade.test.mjs`, `tests/servidor/dropbox-nativo.test.mjs`, `tests/servidor/criptografia-contrato.sh` e `tests/instalador/*backup*` exercitam o formato antigo.
- `internal/diagnostico` lê recibos e o journal Go, mas não substitui o produtor legado nem converte seus conjuntos.
- `infra/kubernetes/frequenciapp/templates/cronjob-backup-banco.yaml` e o workflow de backup externo pertencem a outro alvo e não devem ser tratados como o mesmo agendador.
- A documentação de operação está em `docs/backup-servidor.md`, `docs/backup-externo.md`, `docs/adr/070-catalogo-e-recibos-de-backup.md` e `infra/servidor/servico/README.md`; os caminhos podem variar por instalação.

## Gate de corte ainda aberto

Antes de desligar o produtor legado, a instalação efetiva precisa provar, no mínimo:

1. Inventário de crontabs de root e da conta de implantação, unidades systemd, timers, links, `OnFailure`, automações externas e comandos manuais que chamem `backup-banco.sh`.
2. Identidade e inode da trava existente, do journal, do catálogo, do último recibo, do `ultimo-backup.json`, do backup corrente e dos pins, sem reconstruir o estado para simular continuidade.
3. Revogação persistente de todos os escritores legados, sobrevivendo a reinício e retorno de versão, e drenagem de processos, filhos, requisições delegadas ao Docker/PostgreSQL e credenciais Dropbox.
4. Compatibilidade dos consumidores de restauração, atualização, retenção e recuperação; um conjunto antigo não é recuperável só porque o hash confere.
5. Reversão ensaiada que preserve journals, recibos, catálogo e backups, sem reativar automaticamente o legado.

O guardião sintético de `internal/adocao` não fecha esse gate. A entrega candidata mantém o produtor legado intacto e não instala, ativa ou remove nenhuma unidade, cron, credencial ou marcador.
