# Backup do servidor

Rotina de backup do banco e das planilhas em servidor auto-hospedado ou Kubernetes. O desenho separa o dump lógico do PostgreSQL da cópia das planilhas Google, porque os dois cobrem riscos diferentes.

O banco é a fonte de verdade do aplicativo. As planilhas contêm fórmulas e edições manuais que não existem no banco. A cópia JSON da Gestão serve para migração e conferência, mas não substitui o `pg_dump`. O Redis da fila não entra no backup: ele é transporte recuperável, e o PostgreSQL reconstrói os trabalhos quando o volume é recriado.

A decisão está na [ADR-064](adr/064-auto-hospedagem-servidor.md). A instalação do servidor está em [auto-hospedagem.md](auto-hospedagem.md). O perfil Dropbox opt-in, com token, pasta exclusiva, autoridade e journal próprios, está em [dropbox-retencao.md](dropbox-retencao.md).

O formato de leitura do backup é declarado no arquivo protegido `ESTADO_DIR/formato-backup.json` como `legado` ou `go`, sem fallback automático. Nesta revisão, o formato `go` é recusado pelos consumidores legados e o produtor legado é o único escritor. A conferência remota explícita usa `BACKUP_TIMEOUT_DUMP_SEGUNDOS` e `BACKUP_LIMITE_MEMBRO_REMOTO_MB` (padrão 65536) como prazo e teto por membro. A prova comum, os consumidores compatíveis e os que ainda permanecem legados estão em [inventario-consumidores-backup.md](inventario-consumidores-backup.md).

## Proteções

- O dump é cifrado em fluxo, sem arquivo temporário em texto claro.
- A chave privada fica fora do servidor, em cofre ou gerenciador de senhas.
- A cópia remota é conferida por download e comparação com o hash local original.
- O envio usa `rclone copy --immutable`, sem espelhar exclusões.
- O destino remoto não tem expurgo automático, salvo `BACKUP_RETER_REMOTO=true`.
- O perfil Dropbox é opt-in. Sem `BACKUP_DROPBOX_CONFIG`, o caminho rclone continua sendo o padrão; com a adoção, o upload continua por rclone e o cliente nativo só verifica, lista, baixa e exclui de forma condicional.
- O backup das planilhas permanece no caminho rclone atual e não compartilha a pasta do banco.
- A retenção local preserva um mínimo configurável de cópias confirmadas, com padrão de cinco.
- Falhas de geração ou transporte não publicam recibo. Falha de expurgo pode ocorrer após a confirmação do novo conjunto e retorna erro sem anunciar limpeza completa.
- Nenhum teste usa dados reais.

Na atualização manual do perfil simples com o migrador na partida, o recibo precisa vincular o dump cifrado ao contêiner, cluster, banco, schema e à operação corrente. O produtor usa o ID completo do contêiner e o socket local; o atualizador compara essa origem às conexões da aplicação antes de autorizar a partida. Um recibo legado pode servir ao diagnóstico de integridade, mas não comprova origem. A cópia remota configurada deve ser verificada; aceitar apenas a cópia local quando não há destino remoto exige `ATUALIZAR_PERMITIR_BACKUP_LOCAL=true`.

Esse backup não executa expurgo. Após a intenção de troca, as rotinas revisadas que usam o mesmo estado e trava recusam novo backup, retenção e restauração até a conclusão verificada ou a análise manual. A validação dos bytes e do destino não comprova que a chave privada está disponível ou que a restauração foi ensaiada. A proteção não abrange scripts antigos ou operações diretas fora dessas rotinas.

## Modos do banco

### `BACKUP_MODO=compose`

- Executa `docker compose exec db pg_dump`.
- Não exige `pg_dump` no host.
- Recomendado para a instalação com Docker Compose.
- O banco precisa estar saudável.

### `BACKUP_MODO=url`

- Executa `pg_dump` contra `BACKUP_DATABASE_URL` ou `DIRECT_URL`.
- Recomendado para Kubernetes, PostgreSQL gerenciado e banco externo.
- Exige cliente PostgreSQL 17 no ambiente.
- A imagem de backup já inclui o cliente.
- Usar uma role somente leitura com `pg_read_all_data` quando possível.
- A produção e a conferência do backup exigem acesso de leitura a `pg_control_system().system_identifier`. Se a função estiver indisponível ou sem permissão, a operação é recusada; o script não concede privilégios nem altera o banco.
- O recibo vincula banco e schema ao identificador nativo do cluster, consultado pela conexão configurada, e não aceita automaticamente recibos antigos com alvo `url-conservador`. Clusters inicializados separadamente são distintos; réplicas e cópias físicas podem compartilhar o identificador. Essa conferência não atesta restauração nem impede troca do endpoint entre consulta e dump.
- A conexão é passada ao cliente por arquivo `pgservice` privado e ambiente restrito, sem URI ou senha nos argumentos. O adaptador preserva `+` literal nos parâmetros e a equivalência de `ssl=true` com `sslmode=require` da URI libpq.
- A retenção URL continua conservadora: não realiza expurgo local ou remoto, mesmo após identificar o cluster.
- A Transaction pooler do Supabase não é adequada para `pg_dump`.
- A restauração URL exige `BACKUP_RESTAURACAO_URL_VALIDACAO` para o ensaio em banco descartável. O script confere a identidade do servidor e do banco nas duas URLs e recusa quando ambas apontam para a mesma base, mesmo com grafias diferentes. A opção `--sem-validacao` é uma decisão explícita de risco.

## Imagem de backup

`infra/servidor/backup/Dockerfile` deriva da imagem da aplicação e acrescenta:

- `postgresql-client-17`;
- `rclone`;
- `gnupg`;
- `age`;
- `curl`.

A imagem é publicada no GHCR como `frequenciapp-backup` e também pode ser construída localmente:

```bash
docker build \
  --build-arg APP_IMAGEM=frequenciapp:local \
  -t frequenciapp-backup:local \
  -f infra/servidor/backup/Dockerfile .
```

## Chaves

### GPG de chave pública

Gerar o par em uma estação autorizada, não no servidor:

```bash
gpg --quick-generate-key "Backup FrequenciApp <backup@escola.exemplo.br>" rsa4096 encr 0
gpg --armor --export backup@escola.exemplo.br > backup-publica.asc
gpg --armor --export-secret-keys backup@escola.exemplo.br > backup-privada.asc
```

- `backup-publica.asc` pode ficar no servidor em `/etc/frequenciapp/backup-publica.asc`.
- `backup-privada.asc` fica em cofre offline, com dois custodiantes.
- A senha da chave privada não entra no servidor.
- A perda da chave privada torna as cópias irrecuperáveis.

Configuração:

```text
BACKUP_CRIPTOGRAFIA=gpg
BACKUP_GPG_DESTINATARIO=FINGERPRINT_COMPLETO_DA_CHAVE_DE_CIFRA
BACKUP_GPG_FINGERPRINT=FINGERPRINT_COMPLETO_DA_CHAVE_PRIMARIA
GPG_BASE_CURTA=/tmp
BACKUP_GPG_CHAVE_PUBLICA=/etc/frequenciapp/backup-publica.asc
```

O pin da chave primária precisa ser conferido por canal independente do arquivo público. Guardar ambos em uma área que o mesmo atacante substitui não cria uma nova âncora de confiança. O destinatário deve ser fingerprint completo da primária ou da subchave de cifra; ambiguidade, revogação e expiração bloqueiam a operação. O recibo registra a chave de cifra selecionada, não uma chave privada nem prova de posse dela.

`GPG_BASE_CURTA` deve existir e permitir criar um home privado 0700. A rotina separa esse home da área do dump, confere dono e tamanho do socket informado por `gpgconf` e encerra apenas o agente do home criado pela operação. Não usa nem encerra agente pessoal herdado.

### age

Gerar o par:

```bash
age-keygen -o backup-age.txt
age-keygen -y backup-age.txt > backup-age-destinatarios.txt
```

- `backup-age-destinatarios.txt` contém apenas chaves públicas.
- `backup-age.txt` fica em cofre offline.
- A restauração usa `BACKUP_AGE_CHAVE_PRIVADA`.

Configuração:

```text
BACKUP_CRIPTOGRAFIA=age
BACKUP_AGE_DESTINATARIOS=/etc/frequenciapp/backup-age-destinatarios.txt
BACKUP_AGE_DESTINATARIOS_SHA256=HASH_SHA256_CONFERIDO_POR_CANAL_INDEPENDENTE
```

## rclone

O transporte é agnóstico. Criar um perfil de origem e outro de destino em `/etc/frequenciapp/rclone.conf`, com permissão 600.

Exemplo de estrutura, sem credenciais reais:

```ini
[destino]
type = s3
provider = Other
access_key_id = ...
secret_access_key = ...
endpoint = ...
region = ...

[origem]
type = drive
scope = drive.readonly
root_folder_id = ...
```

Regras:

- Origem e destino em pastas separadas.
- Preferir credenciais restritas à finalidade.
- Usar autenticação em duas etapas na conta do provedor.
- Criptografar a configuração do rclone quando possível.
- Não colocar o arquivo no Git.
- O diretório remoto do banco e o das planilhas são diferentes.

### Dropbox opt-in

O perfil Dropbox é opcional e não substitui o rclone. A variável `BACKUP_DROPBOX_CONFIG` aponta para um arquivo de adoção privado. Quando ela não existe ou está vazia, o caminho rclone acima continua sendo usado sem erro.

Com a adoção:

- o upload do banco continua em `rclone copy --immutable --checksum`;
- o cliente nativo do provedor faz apenas identidade de conta e pasta, listagem, download de conferência e exclusão condicional;
- não existe upload nativo;
- `BACKUP_REMOTO` e o destino Dropbox precisam apontar para a mesma pasta, e o remote rclone precisa ser do tipo `dropbox`, com o mesmo namespace da adoção;
- `BACKUP_RETER_REMOTO=true` é necessário para qualquer exclusão remota;
- a retenção usa o journal separado em `ESTADO_DIR/expurgos/dropbox` e falha de forma fechada quando o marcador de upload, a autoridade ou o journal estão incertos;
- as planilhas continuam no rclone, com `BACKUP_ORIGEM` e `BACKUP_DESTINO` próprios, e nunca usam a pasta do banco.

O contrato completo do token, do arquivo de adoção, da autoridade e da retenção está em [dropbox-retencao.md](dropbox-retencao.md). O modo `url` e o backup do Kubernetes não usam o perfil Dropbox; eles continuam com rclone, PVC ou o transporte definido pela instalação.

## Variáveis do backup

| Variável                           | Padrão                                | Uso                                |
| ---------------------------------- | ------------------------------------- | ---------------------------------- |
| `BACKUP_MODO`                      | `compose` no host, `url` no contêiner | Origem do dump                     |
| `BACKUP_DATABASE_URL`              | vazio                                 | URL para modo `url`                |
| `BACKUP_DIR`                       | `/var/backups/frequenciapp`           | Diretório local                    |
| `BACKUP_BANCO_DIR`                 | `BACKUP_DIR/banco`                    | Dumps do banco                     |
| `BACKUP_PLANILHAS_DIR`             | `BACKUP_DIR/planilhas`                | Cópias das planilhas               |
| `BACKUP_RETER_DIAS`                | `30`                                  | Retenção local                     |
| `BACKUP_RETER_MINIMO`              | `5`                                   | Cópias confirmadas sempre mantidas |
| `BACKUP_RETER_REMOTO`              | `false`                               | Limpeza remota opcional            |
| `BACKUP_RESTAURACAO_URL_VALIDACAO` | vazio                                 | Banco descartável no modo URL      |
| `RESTAURAR_MANTER_ANTERIOR`        | `true`                                | Preserva o banco anterior          |
| `BACKUP_ESPACO_MINIMO_MB`          | `512`                                 | Espaço mínimo antes do dump        |
| `BACKUP_TIMEOUT_DUMP_SEGUNDOS`     | `3600`                                | Prazo de dump e cifra              |
| `BACKUP_CRIPTOGRAFIA`              | `gpg`                                 | `gpg` ou `age`                     |
| `BACKUP_GPG_DESTINATARIO`          | vazio                                 | Fingerprint completo               |
| `BACKUP_GPG_CHAVE_PUBLICA`         | vazio                                 | Chave pública GPG                  |
| `BACKUP_AGE_DESTINATARIOS`         | vazio                                 | Arquivo de destinatários age       |
| `BACKUP_REMOTO`                    | vazio                                 | Destino rclone do banco            |
| `BACKUP_DROPBOX_CONFIG`            | vazio                                 | Adoção Dropbox opt-in              |
| `BACKUP_RCLONE_CONFIG`             | vazio                                 | Configuração do rclone             |
| `RCLONE_CONFIG_PASS`               | vazio                                 | Senha da configuração do rclone    |
| `BACKUP_VERIFICAR_REMOTO`          | `true`                                | Confere o arquivo remoto           |
| `BACKUP_EXIGIR_REMOTO`             | `false`                               | Exige destino e verificação remota |
| `BACKUP_CATALOGO_PERSISTENTE`      | `true`                                | Exige catálogo persistente         |
| `BACKUP_INCLUIR_AMBIENTE`          | `true` no Compose                     | Cifra o `app.env` junto            |
| `BACKUP_AMBIENTE_ARQUIVO`          | `/etc/frequenciapp/app.env`           | Arquivo de ambiente                |
| `BACKUP_PLANILHAS_LOCAL`           | `true`                                | Copia o ZIP confirmado para o host |
| `BACKUP_ORIGEM`                    | vazio                                 | Origem rclone das planilhas        |
| `BACKUP_DESTINO`                   | vazio                                 | Destino rclone das planilhas       |
| `BACKUP_CHAVE`                     | vazio                                 | Chave do ZIP AES-256 das planilhas |

## Fluxo do banco

1. Validar ambiente, permissões, espaço e trava.
2. Executar `pg_dump -Fc` em um fluxo que passa por `pg_restore -l` e pela cifra.
3. Usar `--schema` quando `DATABASE_SCHEMA` estiver definida.
4. Confirmar que o fluxo passou na validação do `pg_restore`.
5. Calcular SHA-256 do arquivo cifrado.
6. Cifrar o arquivo de ambiente pela entrada padrão, quando configurado.
7. Copiar para o diretório local.
8. Enviar com `rclone copy --immutable` e guardar o hash local.
9. Baixar cada arquivo remoto e comparar com o hash local original.
10. Publicar recibo individual versionado após as etapas exigidas e manter cópia no catálogo persistente `ESTADO_DIR/recibos`.
11. Atualizar atomicamente `ultimo-backup.json`, que é ponteiro e não catálogo histórico.
12. Planejar expurgo por recibos válidos do mesmo alvo; verificar novamente o remoto contra o catálogo local independente antes de excluir seus membros exatos.
13. Publicar `$ESTADO_DIR/metricas/ultimo-backup.prom` com o instante do último backup verificado.

A conferência de planejamento do instalador usa `backup-banco.sh --verificar --sem-escrita`. Esse modo resolve a identidade e o banco, confere os artefatos locais e o remoto em leitura e não adquire trava, não cria diretórios nem temporários na instalação.

### Métrica de idade do backup

Depois de um backup verificado, a rotina publica `$ESTADO_DIR/metricas/ultimo-backup.prom`, com o instante do último sucesso em segundos Unix:

```text
# HELP frequenciapp_backup_ultimo_sucesso_timestamp_seconds Momento do último backup verificado.
# TYPE frequenciapp_backup_ultimo_sucesso_timestamp_seconds gauge
frequenciapp_backup_ultimo_sucesso_timestamp_seconds 1762486200
```

- O diretório `$ESTADO_DIR/metricas` usa modo 755 e o arquivo usa modo 644, para o node exporter ler o conteúdo sem privilégio extra.
- A escrita é atômica: o conteúdo vai para um temporário no mesmo diretório e é renomeado para `ultimo-backup.prom`.
- A publicação acontece no fim de um backup verificado e em uma verificação sem `--sem-escrita`, que reaproveita o instante de `ultimo-backup.json`.
- Uma falha de backup não altera o arquivo. `--verificar --sem-escrita` também não altera, porque o modo de planejamento não escreve na instalação.
- Se o diretório ou o arquivo não puderem ser escritos, a rotina registra um aviso e retorna sucesso. O backup continua válido e o recibo não muda.
- O conteúdo não tem caminho, host, chave, nome de arquivo de dump ou dado escolar. Apenas o instante do último sucesso.
- O node exporter lê o diretório pelo coletor de textfile. A regra `FrequenciappBackupAtrasado` dispara quando o instante tem mais de 24 horas.

Antes do primeiro backup verificado, o arquivo não existe e a série não aparece no Prometheus. A regra não dispara por ausência; a ausência é conferida pelo `ultimo-backup.json`, pelo cron e pelo `MAILTO`.

Execução manual no Compose:

```bash
scripts/servidor/backup-banco.sh
```

Execução no contêiner de backup, modo URL:

```bash
docker run --rm \
  --network frequenciapp_interna \
  -e BACKUP_MODO=url \
  -e BACKUP_DATABASE_URL='postgresql://usuario:senha@db:5432/frequencia' \
  -e BACKUP_CRIPTOGRAFIA=age \
  -e BACKUP_AGE_DESTINATARIOS=/etc/frequenciapp/age-destinatarios.txt \
  -e BACKUP_DIR=/backups \
  -e BACKUP_RCLONE_CONFIG=/etc/frequenciapp/rclone.conf \
  -e BACKUP_REMOTO='destino:frequenciapp/banco' \
  -v /var/backups/frequenciapp:/backups \
  -v /etc/frequenciapp:/etc/frequenciapp:ro \
  frequenciapp-backup:local
```

O comando exato depende do nome da rede e do projeto Compose.

## Arquivos gerados

```text
frequenciapp-20261107T033000Z-a1b2c3d4.dump.gpg
frequenciapp-20261107T033000Z-a1b2c3d4.dump.gpg.sha256
frequenciapp-20261107T033000Z-a1b2c3d4.dump.age
frequenciapp-20261107T033000Z-a1b2c3d4.dump.age.sha256
frequenciapp-20261107T033000Z-a1b2c3d4-ambiente.env.gpg
frequenciapp-20261107T033000Z-a1b2c3d4-ambiente.env.gpg.sha256
```

- O horário é UTC.
- O sufixo aleatório evita colisão.
- O JSON de estado não contém nomes de alunos, URL do banco ou token.

## Retenção local

`BACKUP_RETER_DIAS` define a idade e `BACKUP_RETER_MINIMO` protege os conjuntos confirmados mais recentes, com padrão de cinco. A confirmação exige recibo `<base>.confirmado.json` versão 1 com escopo, alvo, formato, destinatário, lista exata de artefatos, hashes e etapas tipadas. Recibo local só conta se todos os membros e checksums conferirem; nomes, legados ou uploads incompletos não contam nem autorizam exclusão por prefixo.

A etapa `recuperacaoExercitada` permanece `false`: cifra, hash, transporte e listagem não comprovam recuperação. O ensaio completo em estação isolada com chave privada separada, restauração oficial e comparação de dados, constraints e migrações continua obrigatório. Cópias legadas exigem adoção e verificação explícitas, não confirmação retroativa por nome.

O catálogo em `ESTADO_DIR/recibos` é independente do provedor. Sem persistência comprovada (`BACKUP_CATALOGO_PERSISTENTE=false`), o expurgo remoto é suspenso. No modo URL, ambos os expurgos ficam conservadoramente suspensos até existir identidade operacional verificável do banco, sem usar URL ou senha como identidade.

A exclusão deriva apenas dos membros validados do recibo, inclusive ambiente e seu checksum com a extensão original. Recibo remoto é removido por último. A limpeza remota é opcional (`BACKUP_RETER_REMOTO=true`) e usa `backup-recibos.mjs`, chamado pelo consumidor `backup-banco.sh` sob a trava e identidade Compose já conferidas.

O catálogo original em `ESTADO_DIR/recibos` não é apagado para ocultar ausência de arquivos. Cada conjunto remoto selecionado recebe um registro privado em `ESTADO_DIR/expurgos`, com cópia e SHA-256 do recibo, intenção pendente e sequência de exclusões confirmadas. O registro não confirma um backup novo nem altera o recibo versão 1. Antes de selecionar ou retomar um conjunto, a rotina confere ownership, escopo completo, bytes dos recibos e artefatos presentes, checksums associados, ausências já confirmadas e mínimo de outros conjuntos íntegros pertinentes. Um conjunto em expurgo não conta nesse mínimo.

Falha parcial retorna erro e preserva catálogo, registro e membros restantes. A próxima execução configurada pode retomar somente o mesmo conjunto se todas as conferências voltarem a passar. O registro concluído só deixa de ocupar o catálogo ativo após nova prova de ausência de todos os seus membros exatos; a evidência original continua preservada. Ausência sem exclusão previamente confirmada, reaparecimento, alteração do recibo, erro de listagem ou estado desconhecido suspendem a limpeza para diagnóstico. Não há garantia de transação remota ou de execução exatamente uma vez: uma exclusão efetivada sem confirmação persistida exige reconciliação externa, não adoção automática da ausência.

O expurgo local mantém o comportamento conservador anterior: erro interrompe a operação e preserva o recibo restante; este registro de retomada não cobre falhas locais. O leitor CLI `recibos.mjs` continua recusando um catálogo remoto inconsistente quando usado isoladamente; a reconciliação dos expurgos próprios pertence ao consumidor remoto acima, sem baixar ou reconstruir recibos do provedor.

## Restauração

O procedimento desta seção pertence ao produtor legado e aos conjuntos do
formato legado. Conjuntos do executor `frequenciapp-manutencao` têm manifesto
`<conjunto>.json` e confirmação separada em estado; não use `baixar-backup.sh`,
`restaurar.sh` nem a troca de nomes com eles. O instalador publica esse
executor como par versionado em `/opt/frequenciapp-executor/atual`, com o
`manutencao.json` em português ao lado do binário. Essa CLI oferece apenas
restauração em banco scratch. Se o término for incerto, a CLI não solicita
descarte; se o descarte já foi solicitado e não confirmado, informa resultado
desconhecido. Siga o [guia da CLI nova](../manutencao/README.md). A troca em
produção continua sendo decisão separada do mantenedor.

### Registro de recuperação para migrações automáticas

O backup não cria nem atualiza essa prova. Para o modo opt-in de migrações agendadas com controlador adotado, um administrador registra o resultado somente depois de uma verificação independente:

1. Identifique um conjunto cifrado confirmado deste alvo, retido localmente e no destino remoto adotado. Use o catálogo protegido da instalação e confira os bytes obtidos do destino remoto contra o recibo, não só o nome ou o ponteiro mais recente. Registre o identificador do cluster PostgreSQL da origem pela conexão efetiva do backup e o retrato independente que será comparado ao resultado. O identificador não vem do banco restaurado.
2. Com a chave privada mantida fora do servidor, decifre esse conjunto em estação isolada e use a restauração oficial em um PostgreSQL descartável. Compare o resultado com o retrato da origem, incluindo dados, constraints e histórico de migrações. A listagem com `pg_restore -l`, a verificação de checksums e o ensaio sintético do CI não substituem esse procedimento.
3. Só após o sucesso, publique `recuperacao-migracoes-auto.json` diretamente na raiz de configuração do perfil adotado (campo `config` do perfil). Use diretório protegido e arquivo regular privado de `root`, sem links; grave um temporário privado e publique por renomeação atômica como parte da administração do alvo. Não inclua chaves, URLs de conexão, credenciais, SQL ou dados da escola. Não coloque o registro no checkout, num artefato do CI ou no destino de backup.

O JSON usa exatamente estes campos:

| Campo                                    | Valor                                                                                                                                                                                                                            |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `versao`                                 | Número `1`.                                                                                                                                                                                                                      |
| `resultado`                              | `restaurado-e-conferido`, somente após a comparação independente.                                                                                                                                                                |
| `ensaiadoEm`                             | Data do fim do ensaio em UTC ISO 8601 com milissegundos. Não pode estar no futuro e vale por até 30 dias.                                                                                                                        |
| `alvo`, `cluster`, `banco`, `schema`     | Alvo adotado no controlador, `system_identifier` observado na origem como texto decimal e banco e schema efetivos. Cópias físicas podem compartilhar o identificador do cluster; ele não substitui a identidade do alvo adotado. |
| `remoto`, `criptografia`, `destinatario` | Destino de backup adotado, `gpg` ou `age` e fingerprint exato da chave de cifra GPG ou SHA-256 dos destinatários age.                                                                                                            |
| `recibo`, `reciboSha256`                 | Nome do recibo `<base>.confirmado.json` ensaiado e SHA-256 dos bytes exatos do recibo no catálogo protegido.                                                                                                                     |
| `arquivo`, `sha256`                      | Nome e SHA-256 exatos do dump cifrado que foi restaurado.                                                                                                                                                                        |

Mantenha localmente o conjunto ensaiado durante a validade do registro. Se ele for expurgado, se a evidência vencer ou se o alvo, a cifra, o destinatário ou o destino mudar, refaça o ensaio para liberar novas atualizações automáticas. O backup imediatamente anterior à mudança é outro conjunto: exige confirmação local e remota e o pin da própria operação, com a mesma autoridade de backup. Isso estende a confiança no procedimento ensaiado ao novo backup verificado; não afirma que o novo dump, individualmente, já passou por restauração. O campo `recuperacaoExercitada` dos recibos continua `false`.

Após o build e antes da aprovação para a troca, o atualizador relê pelo rclone o recibo e todos os objetos do backup novo no destino adotado. Confere tipo, tamanho e SHA-256 contra o conjunto fixado, sem confiar só na confirmação gravada no recibo. A releitura não publica nem remove objetos, não grava os artefatos em disco e usa `BACKUP_TIMEOUT_DUMP_SEGUNDOS` como prazo total. Se qualquer objeto estiver ausente, indisponível ou divergente, o atualizador bloqueia a troca.

### Download remoto

Antes de restaurar, o conjunto remoto precisa ser baixado e conferido. O acesso remoto do helper usa apenas rclone, então funciona com qualquer destino, inclusive o Dropbox adotado, e não depende do cliente nativo nem de `BACKUP_DROPBOX_CONFIG`.

Baixar e conferir sem restaurar:

```bash
scripts/servidor/baixar-backup.sh --destino /var/backups/frequenciapp/restauracao
```

Baixar, conferir e encaminhar o dump para `restaurar.sh`:

```bash
scripts/servidor/baixar-backup.sh --destino /var/backups/frequenciapp/restauracao --restaurar
```

O helper lê `ultimo-backup.json`, recusa destino divergente do estado, baixa o recibo e os artefatos para um estágio privado, confere o recibo, os nomes, os hashes e os checksums e só então move o conjunto para `--destino` ou imprime o caminho do estágio. Com `--restaurar`, encaminha `--arquivo`, `--checksum` e `--confirmar` para `restaurar.sh` e repassa as opções seguintes, como `--sem-copia`.

Sem `--destino`, o estágio é mantido após o sucesso e o caminho é impresso. Em falha, o estágio é removido para não ser confundido com um backup válido. O download exige `BACKUP_REMOTO`, `BACKUP_RCLONE_CONFIG` e o estado local; o procedimento completo está em [dropbox-retencao.md](dropbox-retencao.md).

### Conferência independente de um conjunto local

A verificação offline de um conjunto local específico contra o hash do recibo
obtido de fonte independente está temporariamente indisponível: o binário Go de
diagnóstico saiu com o módulo antigo e a nova CLI ainda não foi publicada.

O download remoto legado (`baixar-backup.sh`) é outro procedimento: ele escolhe o
conjunto pelo `ultimo-backup.json`, baixa recibo e artefatos para um estágio
privado e confere o conjunto baixado. Ele não recebe um conjunto já disponível
localmente nem substitui a conferência independente do conjunto escolhido pelo
operador. O resultado de uma conferência local, quando existir, não comprova
disponibilidade no destino remoto ou recuperação, nem substitui a conferência
vinculada à atualização.

### Compose

```bash
scripts/servidor/restaurar.sh \
  --arquivo /var/backups/frequenciapp/banco/frequenciapp-20261107T033000Z-a1b2c3d4.dump.age \
  --confirmar
```

O script:

1. Monta e confere a instalação Compose.
2. Confere o checksum, quando o arquivo `.sha256` existe.
3. Decifra com GPG ou age em diretório privado.
4. Valida o formato com `pg_restore -l`.
5. Cria um banco descartável e restaura o dump nele.
6. Confere o histórico de migrações, as tabelas e os dados no banco validado.
7. Cria uma cópia de segurança antes da troca, salvo `--sem-copia`.
8. Para a aplicação.
9. Renomeia o banco em uso para um nome de recuperação e o banco validado para o nome de produção em uma única transação. Uma falha entre as renomeações desfaz a troca parcial; a recuperação reconhece tanto a troca completa quanto a ausência de troca.

O modo Compose recusa a restauração quando o banco em uso tem schemas fora de `DATABASE_SCHEMA`. O dump cobre apenas esse schema e a troca do banco inteiro perderia os demais; a mensagem orienta a gerar um dump integral em outro fluxo ou remover os schemas antes.

10. Sobe a aplicação e aguarda a saúde.
11. Em falha, mantém ou volta ao banco anterior e tenta religar a aplicação.
12. Preserva o banco anterior até a conferência, salvo `RESTAURAR_MANTER_ANTERIOR=false`.

O banco anterior não é descartado automaticamente. Depois de conferir login, saúde e migrações, remova-o com o comando exibido pelo script.

### URL externa

```bash
BACKUP_RESTAURACAO_URL_VALIDACAO='postgresql://usuario:senha@host:5432/frequencia_validacao' \
  scripts/servidor/restaurar.sh \
  --arquivo /caminho/backup.dump.age \
  --confirmar \
  --sem-copia
```

No modo `url`, a aplicação precisa ser parada pela plataforma antes da restauração. O script não controla o runtime externo. A URL de validação precisa apontar para um banco descartável e o script confere a identidade do servidor e do banco antes do ensaio; grafias equivalentes da mesma base são recusadas. A opção `--sem-validacao` substitui o banco sem o ensaio prévio e deve ser usada somente com uma decisão registrada.

### Restauração com chave offline

Para não copiar a chave privada para o servidor, decifrar em uma estação autorizada e enviar o dump em fluxo:

```bash
age --decrypt -i backup-age.txt backup.dump.age |
  scripts/servidor/restaurar.sh --entrada - --confirmar --sem-copia
```

O script aceita `--entrada -` e materializa o dump em texto claro num diretório temporário privado. Não é um fluxo sem texto claro em disco. A área é removida em sucesso, erro e sinais tratáveis; `SIGKILL` exige diagnóstico de resíduos.

A decifra nativa GPG exige chave privada explícita e usa `--batch --pinentry-mode error`, sem desbloquear chave protegida nem depender de cache pessoal. Para chave protegida, usar decifra externa em estação autorizada e entregar somente o dump via `--entrada -`. Não remover a passphrase, transferir a chave privada por conveniência ou colocar passphrase em argumentos, ambiente ou logs.

### Depois da restauração

- Conferir `/api/saude`.
- Conferir login e uma chamada.
- Executar `prisma migrate status`.
- Conferir contagens agregadas.
- Revisar a fila e os vínculos das planilhas antes de reativar envios.
- Conferir o `AUTH_SECRET` usado. Um segredo diferente exige reconectar o Google.
- Conferir o banco anterior e removê-lo somente depois da validação.
- Conferir `ultima-restauracao.json` em `/var/lib/frequenciapp`.

### Escopo e objetos globais

O dump usa `--schema` quando `DATABASE_SCHEMA` está definida e exclui publicações e assinaturas. Roles, ACLs, extensões e outros objetos globais não fazem parte do arquivo e precisam existir ou ser recriados no destino. A restauração usa `--no-owner` e `--no-acl`, portanto as permissões são definidas pela role que executa o comando.

### Privacidade dos temporários

O backup cifra o dump em fluxo. A restauração decifra em um diretório temporário com permissão restrita e o remove ao final, inclusive em falha. Um arquivo recebido por `--entrada -` também é gravado apenas nesse diretório privado.

## Backup das planilhas

A rotina existente `backup-planilhas/backup-externo.mjs` continua sendo usada. No servidor, ela roda no contêiner `backup-planilhas`:

```bash
scripts/servidor/backup-planilhas.sh
```

O contêiner precisa de:

- `BACKUP_ORIGEM`;
- `BACKUP_DESTINO`;
- `BACKUP_CHAVE`;
- `BACKUP_RCLONE_CONFIG`;
- `RCLONE_CONFIG_PASS`, quando a configuração estiver cifrada.

O ZIP usa AES-256, manifesto e `.confirmado.json`. A cópia local é opcional e fica em `BACKUP_PLANILHAS_DIR`. O contêiner usa `BACKUP_PLANILHAS_UID` e `BACKUP_PLANILHAS_GID` para gravar no volume com o dono da conta de implantação. A retenção local usa `BACKUP_RETER_DIAS` e preserva no mínimo `BACKUP_RETER_MINIMO` conjuntos confirmados.

A exportação para xlsx não preserva todos os recursos do Google Planilhas. Não há garantia de retrato transacional. O banco continua sendo a fonte de verdade.

## Custódia de chaves

O inventário deve listar:

- chave GPG ou age do dump;
- chave `BACKUP_CHAVE` do ZIP das planilhas;
- token de atualização e segredo do aplicativo Dropbox, quando o perfil opt-in estiver adotado;
- senha `RCLONE_CONFIG_PASS`, quando usada;
- `AUTH_SECRET` da aplicação;
- credenciais da role de backup.

Regras:

- dois custodiantes;
- cofre offline ou gerenciador de senhas;
- chaves antigas mantidas enquanto existirem cópias que dependam delas;
- rotação com teste de decifra;
- nenhuma chave em issue, commit, log, captura ou mensagem.

## Monitoramento

- `ultimo-backup.json` em `/var/lib/frequenciapp`.
- `ultimo-backup.prom` em `/var/lib/frequenciapp/metricas`, lido pelo node exporter.
- `MAILTO` do cron.
- `NOTIFICAR_URL` opcional, sem dados escolares.
- Alerta quando o backup mais recente tiver mais de 24 horas, pela regra `FrequenciappBackupAtrasado`.
- Alerta quando o disco de backup estiver acima do limite.
- Alerta quando a renovação do certificado falhar.
- Conferência mensal de restauração em ambiente isolado.

## Segurança e LGPD

- O dump contém dados pessoais de menores.
- Acesso restrito ao diretório local, ao destino remoto e às chaves.
- Cifra obrigatória antes de sair do servidor.
- Retenção e descarte definidos pela escola.
- Nenhum dado real em teste automatizado.
- O `app.env` cifrado contém `AUTH_SECRET`, credenciais Google e senha do banco.
- O token Dropbox, o segredo do aplicativo e o `rclone.conf` são segredos de custódia equivalente à das chaves de backup.
- O dump continua cifrado antes do upload; o provedor armazena o arquivo cifrado, mas ainda vê nomes, tamanhos e horários.
- O backup não substitui a política de resposta a incidentes da escola.

## Testes

- Unidade do formato do pacote de planilhas.
- Integração com PostgreSQL 17 descartável.
- Dump nos modos `compose` e `url`.
- Cifra GPG e age.
- Upload e conferência por rclone local.
- Restauração em banco separado e comparação de dados, schema e migrações.
- Falha de dump, cifra, upload, verificação, checksum e permissões.
- Detecção de arquivo e checksum remotos adulterados.
- Retenção mínima de cinco cópias e preservação após falha.
- Retenção Dropbox opt-in com servidor TLS local e token sintético, incluindo identidade, autoridade, journal, exclusão condicional, limite, timeout e estado incerto.
- Fallback rclone sem `BACKUP_DROPBOX_CONFIG`, destino divergente e download remoto com rclone falso encaminhado para `restaurar.sh`.
- Fluxo URL separado do Compose.
- Limpeza de temporários.
- Verificação de permissões e ausência de segredos em log.

Os comandos estão em `tests/servidor/README.md`. O fluxo `Servidor` do GitHub Actions executa ShellCheck, a validação dos arquivos de servidor e os ensaios descartáveis.

## Diagnóstico

### GPG não encontra a chave

- Conferir `BACKUP_GPG_DESTINATARIO`.
- Conferir se a chave pública foi importada no `GNUPGHOME` temporário.
- Conferir validade e capacidade de cifra da chave.

### age recusa a chave

- Conferir se o arquivo de destinatários contém a chave pública correta.
- Conferir se a chave privada corresponde ao backup.

### rclone falha

- Conferir permissão 600 do `rclone.conf`.
- Conferir token, endpoint e pasta.
- Conferir `RCLONE_CONFIG_PASS`.
- Testar com `rclone lsd destino:`.

### Retenção Dropbox suspensa

- Conferir o marcador `${authorityLock}.upload.json` e restos `.tmp` de upload. Preservar o marcador até o conjunto ser conferido por `baixar-backup.sh`.
- Conferir o journal em `ESTADO_DIR/expurgos/dropbox`. Journal incompleto, `pendente` com objeto ausente ou `.tmp` no diretório suspendem a retenção; não editar o journal à mão.
- Conferir modo 600 dos arquivos e 700 dos diretórios do token, da adoção, do `rclone.conf` e das travas.
- Conferir `accountId`, `namespaceId`, `folderId`, `folderPath` e o estado somente leitura da pasta.
- Conferir o hash `rcloneConfigSha256` e o mapeamento da seção `dropbox` no `rclone.conf`.
- Conferir se `SERVIDOR_LOCK_HERDADO` e `targetLock` apontam para a mesma trava e se outra operação mantém o `flock`.
- Não imprimir token, segredo do aplicativo ou o `rclone.conf` integral no diagnóstico.

O procedimento detalhado está em [dropbox-retencao.md](dropbox-retencao.md).

### Restauração falha

- Conferir checksum.
- Conferir se a chave privada é a mesma da cópia.
- Conferir versão do `pg_restore`.
- Conferir permissões da role e a permissão para criar, renomear e remover bancos.
- Conferir `BACKUP_RESTAURACAO_URL_VALIDACAO` no modo URL.
- Conferir se a aplicação voltou após o rollback e se o banco anterior permanece.
- Conferir `ultima-restauracao.json` em `/var/lib/frequenciapp`.

## Backup no Kubernetes

O chart aceita duas formas de durabilidade para o backup do banco:

- PVC em `backup.database.persistence.enabled=true`, que mantém o dump, o recibo `ultimo-backup.json` e o catálogo em `/backups`;
- destino remoto em `backup.database.remote.enabled=true`, com `backup.database.local=false` quando não há PVC.

Com PVC, o chart define `BACKUP_CATALOGO_PERSISTENTE=true` e `BACKUP_EXIGIR_REMOTO=false`. Sem PVC, define `BACKUP_EXIGIR_REMOTO=true`; a rotina então recusa `BACKUP_REMOTO` vazio e exige `BACKUP_VERIFICAR_REMOTO=true`. A declaração do chart não comprova transporte nem recuperação: a prova vem do upload, da comparação do hash e do recibo gravado pela rotina.

O gate de upgrade lê o recibo no PVC do banco. Uma instalação somente remota, sem PVC, não tem onde gravar esse recibo e o gate falha por padrão; para manter upgrade protegido, use o PVC do banco mesmo quando o destino remoto estiver habilitado. O modo `backupGate.ensaioSemProtecao=true` continua sendo a única exceção explícita e não oferece proteção.

O perfil Dropbox opt-in exige `BACKUP_MODO=compose` e não se aplica ao modo `url` nem ao backup do Kubernetes. Nessas instalações, o banco continua com o transporte rclone, o PVC ou o banco externo definidos pela plataforma.
