# Manutenção do banco

Módulo próprio da manutenção mínima do FrequenciApp. Entrega o executor
`frequenciapp-manutencao` com backup do PostgreSQL, verificação, confirmação
remota, restauração em banco scratch, leitura de situação, plano de atualização,
preparo da imagem candidata, qualificação de migrações em banco descartável,
aplicação manual e automática, conciliação de estado bloqueado e recuperação
vinculada à transação. O executor Go é o produtor canônico do backup agendado e
da atualização; conjuntos históricos do produtor Bash têm apenas o procedimento
manual de restauração em [restauração histórica](../docs/restauracao-legado.md).

## Compilar

O módulo usa apenas a biblioteca padrão do Go.

```bash
cd manutencao
go test ./...
go build -trimpath -buildvcs=false -o frequenciapp-manutencao ./cmd/frequenciapp-manutencao
```

O binário é estático quando compilado com `CGO_ENABLED=0`. O instalador do
produto gera o `manutencao.json` em português a partir do ambiente do host e
publica o binário e a configuração como um par versionado em
`/opt/frequenciapp-executor/versoes/<revisao>-<hash>/`, atrás da referência
única `/opt/frequenciapp-executor/atual`. A compilação no host usa a imagem Go
pinada por digest e injeta a revisão com `-ldflags "-X main.revisao=<commit>"`.
O ensaio de integração usa PostgreSQL 17 em Compose, `rclone` local e `age` ou
`gpg`.

```bash
MANUTENCAO_BIN=/caminho/frequenciapp-manutencao \
  bash tests/servidor/manutencao/integracao.sh
```

O ensaio focal em laboratório exercita a aplicação com migração e worker, o
rollback, o reuso do contêiner anterior comprovado por recibo durável, a recusa
do reinício autônomo sem prova, as interrupções durante e depois da migração e
depois do `up`, a recriação sem SQL e a conciliação aplicada:

```bash
bash tests/servidor/manutencao/aplicacao-focal.sh
```

O ensaio do instalador compila o par na imagem Go pinada e exercita a
publicação atômica, o backup remoto e a restauração remota em scratch:

```bash
bash tests/servidor/manutencao/instalador-par.sh
```

## Comandos

```text
frequenciapp-manutencao situacao [--config P] [--json]
frequenciapp-manutencao backup [--simular] [--config P] [--json]
frequenciapp-manutencao backup --recuperacao --transacao ID --confirmar [--config P] [--json]
frequenciapp-manutencao verificar --conjunto NOME [--remoto] [--config P] [--json]
frequenciapp-manutencao confirmar-remoto --conjunto NOME --confirmar [--config P] [--json]
frequenciapp-manutencao restaurar --conjunto NOME --origem local|remoto --confirmar [--identidade ARQUIVO] [--config P] [--json]
frequenciapp-manutencao restaurar --conjunto NOME --origem local|remoto --recuperacao --transacao ID --confirmar [--identidade ARQUIVO] [--config P] [--json]
frequenciapp-manutencao atualizar [plano] [--config P] [--json]
frequenciapp-manutencao atualizar preparar [--config P] [--json]
frequenciapp-manutencao atualizar qualificar [--config P] [--json]
frequenciapp-manutencao atualizar aplicar [--plano-hash H] [--permitir-migracoes] [--confirmar] [--config P] [--json]
frequenciapp-manutencao atualizar automatico [--config P] [--json]
frequenciapp-manutencao atualizar conciliar [--confirmar] [--config P] [--json]
frequenciapp-manutencao validar-config [--config P] [--json]
frequenciapp-manutencao versao [--json]
frequenciapp-manutencao --ajuda | <comando> --ajuda
```

Sem `--config`, a execução resolve o caminho real do executável uma vez e lê
`manutencao.json` ao lado dele. O `--config` explícito é o caminho de ensaio e
de validação de um par candidato. O arquivo precisa ser regular, sem link, com
modo privado e no máximo 1 MiB.

O modo humano imprime uma mensagem curta. Em `--json`, a saída é um único
objeto com `esquema`, `ok`, `comando`, `codigo`, `motivo`, `mensagem` e `dados`.
Os códigos são `0` para sucesso, `1` para falha operacional, `2` para uso ou
configuração, `3` para trava ocupada e `4` para recusa de segurança. Com
`--json` ou sem terminal, nenhum comando pergunta; `restaurar` e
`confirmar-remoto` exigem `--confirmar`. `situacao` também mostra o último
candidato preparado quando o registro existir, sem escrever estado.

## Configuração

O arquivo `manutencao.json` usa chaves em português, sem acentos, e um conjunto
exato de chaves. Chave desconhecida, caminho fora do padrão, arquivo de
ambiente com permissão coletiva ou seção incompleta recusam antes de qualquer
efeito. O exemplo está em [manutencao.exemplo.json](manutencao.exemplo.json).

Campos principais:

- `diretorioCompose`, `arquivosCompose`, `arquivoEnvCompose`,
  `arquivoEnvOperacao`, `projeto` e `servicoBanco`: montagem do Compose. A CLI
  usa `--project-name`, `--project-directory` e os arquivos `-f` resolvidos a
  partir de `diretorioCompose`. Os arquivos Compose precisam ficar nessa raiz.
  A CLI executa com ambiente mínimo, sem herdar variáveis do
  chamador. O daemon é fixado no socket local (`unix:///var/run/docker.sock`)
  com contexto `default`. Os dois arquivos de ambiente são passados na ordem
  `app.env`, `ops.env`, como no legado. A validação lê o Compose renderizado em
  JSON, calcula o hash do serviço, exige um único contêiner em execução e
  compara o hash e os rótulos de projeto e serviço com o contêiner real. A
  execução e a conferência usam o ID completo desse contêiner, sem voltar a
  selecionar o serviço. Os clientes PostgreSQL usam o socket interno
  `/var/run/postgresql` e a porta `5432`. Serviço ausente, instalação
  ausente ou contêiner divergente recusam com código `2` antes do banco.
- `nomeBanco`, `usuarioBanco` e `usuarioRestauracao`: identificadores do
  PostgreSQL. A senha não faz parte da configuração. `usuarioRestauracao` pode
  ficar vazio e, nesse caso, usa `usuarioBanco`, que ainda precisa satisfazer
  as guardas do restore. Configure um papel dedicado com `CREATEDB` e acesso
  ao banco de controle `postgres`, sem `CONNECT` efetivo no `nomeBanco`.
- `diretorioBackup`: diretório privado dos conjuntos, manifestos e checksums.
- `montagemBackup` (opcional): objeto com `diretorio` (ponto de montagem
  absoluto, canônico e diferente da raiz) e `uuid` (UUID do sistema de arquivos
  como informado por `findmnt`, não `PARTUUID`). `diretorioBackup` precisa
  estar nesse ponto ou abaixo dele, na mesma montagem. Se a chave não for
  informada, o comportamento anterior é mantido.
- `diretorioEstado`: diretório privado das confirmações remotas e do estado da
  atualização (`atualizacao-preparado.json`, journal, estado bloqueado,
  qualificações e pendência de retenção). Esta chave separa o estado do
  diretório dos conjuntos e permite o ensaio isolado. O diretório pai precisa existir e
  ser canônico. Use armazenamento persistente; `tmpfs` e `ramfs` são recusados.
  Se o estado ou `estado/conjuntos` já existir, precisa ser
  diretório canônico, sem link e com modo `0700`; a CLI recusa o incompatível
  com código `2` antes dos efeitos e não altera o modo de diretórios existentes.
  O backup prepara o estado antes de iniciar o dump ou qualquer efeito remoto e
  grava em `conjuntos/<conjunto>.origem.json` a evidência de origem emitida por
  ele, ligada ao projeto, ao banco e aos hashes do manifesto e do membro.
- `remoto` e `arquivoRclone`: destino `rclone` e configuração de transporte.
  O backup passa o `rclone.conf` original diretamente ao `rclone`; as operações
  remotas sem upload, como `verificar --remoto`, `confirmar-remoto` e a
  restauração remota, usam uma cópia temporária privada para que uma leitura
  não altere a configuração original. Sem `remoto`, o backup fica somente
  local e o `verificar --remoto` recusa.
- `caminhoTrava`: uma trava `flock` exclusiva para `backup`, `confirmar-remoto`,
  `restaurar` e para as operações de escrita de `atualizar` (`preparar`,
  `qualificar`, `aplicar`, `automatico` e `conciliar`). Leitura e simulação não
  adquirem a trava. Antes do primeiro
  comando delegado, `backup` e `restaurar` gravam
  `<diretorioEstado>/tentativa-pendente.json`,
  vinculando operação, tentativa, contêiner e eventual scratch. Se faltar
  prova de encerramento, o registro impede novas mutações mesmo depois que o
  `flock` é liberado. `situacao` informa o registro sem tentar conciliá-lo.
- `cifra.tipo`: `age` ou `gpg`. No `age`, o destinatário é a chave pública
  `age1...`. No `gpg`, o destinatário é o fingerprint ou a identidade e
  `arquivoChavePublica` aponta para o arquivo público. A chave privada não mora
  na configuração.
- `atualizacao`: bloco preservado pelo instalador com as respostas de
  habilitação, canal `release` ou `main`, tag ou `ultima`, referência da
  branch principal, permissão de migrações, `automacao` (`manual`, `preparo`
  ou `completa`, padrão `manual` quando ausente em par antigo) e repositório
  da imagem. O bloco governa o plano, o preparo, a qualificação, a aplicação
  manual, o `atualizar automatico` e a conciliação; o executor nunca se
  autoatualiza. `permitirMigracoes` é independente de `automacao` e continua
  obrigatório para aplicar migrações.

Configuração inválida, serviço ausente ou incompatibilidade de instalação
retornam código `2` antes de qualquer efeito. Caminhos relativos ou com links no
percurso são recusados; os caminhos canônicos validados são os mesmos usados na
execução.

## Atualização

`atualizar` e `atualizar plano` fazem a descoberta somente leitura. O comando
resolve o canal configurado, a revisão instalada e a candidata, as imagens do
app e do backup pareadas, as migrações novas, o sinal de manutenção
desatualizada, a qualificação e as condições de segurança do plano. O plano
não executa `git fetch`, `docker pull`, construção de imagem nem escrita de
estado. Sem a identidade exata das duas imagens preparadas no daemon, devolve
`preparacaoNecessaria` e `buildNecessario` verdadeiros e `planoHash` nulo.

- No canal `release`, a tag `ultima` escolhe a maior `vX.Y.Z` estável
  ancestral da ponta remota da branch principal, consultada por `ls-remote`
  sem escrita; pré-releases e tags fora da branch são ignoradas. Sem tag
  estável, retorna `sem_release` e nunca troca de canal. Se faltarem objetos
  locais ou história para provar a ancestralidade, o plano distingue o caso
  com `ancestralidade_inconclusiva` e orienta `atualizar preparar`, que
  materializa referências e histórico. O resumo de cada imagem é consultado
  no registro pelo Docker Buildx, sem baixar a imagem.
- No canal `main`, a ponta de `atualizacao.referenciaMain` é resolvida por
  `ls-remote`, sem `fetch` no plano. Sem os objetos locais das duas revisões,
  as migrações ficam desconhecidas e o plano não é aplicável.
- O serviço efetivo da aplicação vem de `SERVIDOR_SERVICO_APP` nos env-files
  (`app` por padrão), com a precedência do lançador, e é usado para localizar e
  conferir o contêiner atual, ler `MIGRAR_NA_PARTIDA` e verificar o destino do
  migrador.
- A imagem atual do backup de planilhas vem da renderização do Compose com o
  perfil `backup` para o serviço efetivo de
  `SERVIDOR_SERVICO_BACKUP_PLANILHAS` (`backup-planilhas` por padrão),
  seguindo a precedência do lançador legado: `APP_IMAGEM_BACKUP` do ambiente
  ou dos env-files e, sem override, `imagemBackup` do `estado.json` do
  `ESTADO_DIR` efetivo. Se o serviço ou a imagem não puderem ser conferidos, o
  plano não deriva a imagem do app nem a apresenta como observada.
- O histórico vivo de migrações é confrontado com nomes, checksums e conclusão
  da revisão instalada em `ledgerVivoCompativel`. Histórico incompleto,
  divergente ou ausente impede a aplicação e a aprovação de qualificação.
- A imagem atual do backup e o destino do migrador usam os seletores
  renderizados; `DATABASE_SCHEMA` não vazio prevalece sobre o parâmetro
  `schema` da URL, cuja consulta é estrita, e o schema efetivo precisa
  coincidir com o ledger observado em `public`. Parâmetro inválido ou repetido
  não equivale a ausente.
- `manutencaoDesatualizada` indica que o intervalo entre a revisão do binário
  do executor e a candidata toca `manutencao/**`.
- `migracaoNaPartidaPersistente` lê `MIGRAR_NA_PARTIDA` no serviço `app` da
  configuração renderizada e precisa ser exatamente `false`.
- `workerEsperado` registra se o serviço `worker` está ativo e
  `destinoMigracaoConferido` confere a URL do migrador contra o serviço,
  banco, usuário e schema `public` configurados.
- `qualificacao` fica `nao_exigida` sem migrações novas; com migrações, usa
  `ausente`, `aprovada`, `invalida` ou `reprovada`. Um registro só vale quando
  a revisão instalada, a revisão candidata, a origem, a identidade da imagem,
  as migrações e o fingerprint do ledger vivo conferem; com
  `ledgerVivoCompativel` falso, a qualificação fica `invalida` e o histórico
  incoerente impede a aplicação.
- `tentativa-pendente.json` existente é observado pela mesma consulta usada
  antes das mutações, sem adquirir a trava nem alterar o registro; o plano
  recusa com `estado_incerto`.
- `impedimentos` e `proximaAcao` orientam as ações disponíveis. `planoHash`
  cobre o retrato completo somente quando as duas identidades preparadas foram
  conferidas; sem mudança de revisão, `preparacaoNecessaria` e
  `buildNecessario` ficam falsos e o hash fica nulo se não houver as duas
  identidades. Quando o plano está aplicável, `proximaAcao` indica
  `atualizar aplicar`; com ledger vivo incompatível ele não indica
  `atualizar qualificar`.

`atualizar preparar` exige ordem explícita, adquire a trava e atualiza as
referências Git locais da tag e da branch principal configuradas antes de
resolver o alvo; em checkout raso, materializa o histórico com `--unshallow`.
Quando checkout e `.git` confirmam a mesma conta, consultas e escritas Git
rodam sob a conta operacional dona do checkout, conferida antes da execução,
mesmo quando a conta administrativa é outra; uma origem inacessível à conta
operacional é recusada na descoberta em vez de resolvida pelo administrador.
Se checkout e `.git` não confirmam a mesma autoridade, a descoberta e a
escrita são recusadas antes de chamar o Git, sem fallback para root. A
descoberta continua somente leitura, sem ampliar permissões, e a worktree
temporária não abre o estado privado à conta operacional. Em `release`, baixa exatamente os digests
resolvidos para app e backup e confere a revisão das imagens. Em `main`, cria
uma worktree temporária do commit candidato, constrói as imagens do app e do
backup e a remove ao final. O último candidato preparado fica em
`<diretorioEstado>/atualizacao-preparado.json` com modo `0600`; o código `3`
indica trava ocupada e a repetição é idempotente. Preparar não sobe serviço,
não migra banco, não troca `atual` e não altera o cron.

Com `montagemBackup`, o preparo manual confere a montagem e a reserva de
espaço no descritor do diretório de backup antes do `fetch` e reconfere ambas
antes de preparar as imagens. Se a primeira conferência recusar, o comando
não faz `fetch`, build ou pull e não grava um candidato; pode existir o
arquivo usado para a trava comum. O preparo não gera um conjunto de backup.
Essa guarda não se aplica a `atualizar plano` nem ao preparo sem `montagemBackup`.

A inspeção de imagem lê o JSON bruto de `docker image inspect` e tolera
`Config` ou `Labels` ausentes, inclusive na imagem PostgreSQL 17 fixada por
digest. `atualizar qualificar` exige o candidato preparado e as migrações conhecidas;
sem isso, recusa com código `4` e não constrói nem baixa a imagem candidata,
embora possa obter a imagem PostgreSQL 17 fixada por digest quando ausente. O
histórico vivo precisa ser compatível com a revisão instalada; caso contrário
recusa com `ledger_incompativel` sem executar nem reescrever a evidência. O
ensaio usa PostgreSQL 17 fixado por digest em rede interna descartável, espera
conexão TCP real ao servidor, aplica as migrações da revisão instalada a partir
da imagem em execução, aplica o intervalo com a imagem exata da candidata,
repete a aplicação para confirmar a idempotência e recolhe contêiner e rede
pelo rótulo do ensaio mesmo que a criação perca a resposta. As imagens do
migrador são lançadas com `--pull=never`; ausência de imagem é recusada sem
baixar, e somente o PostgreSQL 17 auxiliar pode ser obtido explicitamente pelo
digest. Se a limpeza falhar, a informação é acrescentada ao primeiro erro. A
evidência fica em
`<diretorioEstado>/qualificacoes/<revisao-instalada>-<identidade>.json`, modo
`0600`, com as revisões, origem e identidade da candidata, hashes das
migrações, fingerprint do ledger vivo, hash do log, executor que gerou o
registro e, quando produzida pelo modo `completa`, hash da configuração. Falha
do ensaio grava `estado: reprovada`; drift do ledger, mudança de identidade ou
configuração diferente da vinculada aparecem no plano como `invalida`. Rebuild
local com image ID novo invalida o preparo, o plano e a evidência anteriores.

### Aplicação manual

`atualizar aplicar` exige `--plano-hash` e `--confirmar` em modo máquina; em
terminal sem `--json`, resolve o plano na mesma execução, apresenta o resumo e
pede `SIM`. O plano é resolvido novamente sob a trava e precisa manter o mesmo
`planoHash`; divergência recusa com `plano_desatualizado` antes de qualquer
troca. Antes de tocar na referência de imagem, o comando confere a autorização
de migrações (`permitirMigracoes` na configuração ou `--permitir-migracoes`),
a qualificação vigente, `MIGRAR_NA_PARTIDA=false` renderizado, o destino do
migrador e `manutencaoDesatualizada`. A ordem dos gates é: preparação, ledger,
migrações desconhecidas, manutenção desatualizada, modo de partida, destino,
autorização e qualificação.

O fluxo é:

1. adquire a trava e cria um backup completo verificado com o mesmo algoritmo
   de `backup`, inclusive a confirmação remota quando há destino configurado;
2. grava o journal `transacao-atualizacao.json` com a identidade da transação,
   o `planoHash`, as imagens atuais e candidatas, o conjunto de backup, o
   histórico de migrações anterior e esperado, o worker esperado e o destino
   do migrador sem senha;
3. revalida as duas imagens preparadas, a saúde e o worker esperado antes da
   troca, e a configuração renderizada com as imagens exatas; em `registro` usa
   `repo@sha256:...` e em `local` usa a tag já preparada, sempre sem `pull` ou
   `build` na aplicação. O serviço `app` e o worker esperado precisam estar
   saudáveis; `sem-healthcheck` não conta como saúde;
4. se houver migrações novas, para o app e o worker esperado, cria com
   `--pull never` e inicia uma tarefa avulsa destacada chamada
   `frequenciapp-migrador-<id>`, com a imagem exata, `--restart no`, a rede
   interna do banco, o ambiente renderizado do serviço app com o destino já
   validado passado por arquivo privado e nunca pela linha de comando, sem
   socket do Docker. Antes de iniciar, exige estado `created` com
   `StartedAt` zero válido e `.Image` vinculado à identidade preparada;
   timestamp vazio ou identidade indeterminada recusa sem partir. Acompanha o
   término por inspeção e captura logs, e confere o ledger contra o intervalo
   esperado;
5. atualiza a referência persistente de `APP_IMAGEM`, `APP_IMAGEM_BACKUP` e
   `COMMIT_SHA` nos env-files, preservando formato, modo e dono, e no
   `estado.json` do lançador, e confere a configuração persistente resultante;
   sobe app e, quando era esperado, o worker com
   `--no-deps --no-build --pull never --wait`, confere a imagem usada pelo
   contêiner na semântica da origem, a saúde e o ledger final;
6. grava o desfecho `aplicada` em `estado-atualizacao.json`, remove o journal e
   só então remove a tarefa de migração encerrada.

Se a falha ocorrer antes de a tarefa ou o candidato iniciarem, o comando
restaura a referência anterior, sobe a imagem anterior e registra o desfecho
`revertida`; se não houver efeito externo, registra `revertida` sem rollback.
O journal registra a intenção antes de cada `up` de app, worker e rollback,
guardando o serviço, a tentativa e as instâncias existentes antes do despacho.
O comando de subida roda sob um invólucro que, depois do término, grava de
forma atômica e sincronizada um recibo privado em
`<diretorioEstado>/recibos-subida/<transacao>-<tentativa>.json`, ligado à
transação, fase, tentativa, serviço e status do comando. Um erro sem desfecho
observado ou um retorno não zero do cliente mantém a fase em voo e bloqueia; o
rollback imediato só ocorre quando o processo comprovadamente não foi
despachado e o migrador e o candidato não iniciaram. Uma saída não zero do
cliente não prova o resultado no daemon, e recibo ausente, inválido ou com
status diferente de zero não autoriza a retomada. Para uma subida ainda em
voo, a recuperação e a conciliação exigem um ID de contêiner não capturado
antes do despacho, com início posterior à intenção, ou o recibo conclusivo da
tentativa quando o `up` reutilizar o contêiner anterior. Um reinício do mesmo
ID sem esse recibo não prova que o `up` terminou; não recrie o serviço só para
satisfazer a verificação. A prova fica preservada no journal como
`subida_encerrada` para fechar também o extremo anterior. O rollback só fecha
depois de conferir imagem e ID, saúde do app e do worker esperado, ledger
anterior e a configuração persistente restaurada nos env-files e no
`estado.json`; divergência bloqueia. Depois de a tarefa migradora ou o
contêiner candidato ter iniciado, não há rollback de imagem: o backup, a
referência persistente e o journal são preservados, o estado vira
`bloqueada` com motivo `estado_incerto` e novas tentativas são recusadas até
`atualizar conciliar`. Erro de `start` só é tratado como sem efeito quando o
processo nem chegou a iniciar; ausência de tarefa ou timestamp vazio não
provam não-início. Quando a falha comprova que o migrador não foi despachado,
o journal preserva `migradorNaoDespachado`; nas demais fases, tarefa ausente
continua mantendo `migracao_em_andamento`. A tarefa avulsa continua no daemon
se o executor morrer; o journal órfão mantém o bloqueio e cada comando de
leitura ou escrita revalida o bloqueio sob a trava antes do primeiro efeito.

### Automação

`atualizar automatico` sai com código `0` e sem efeito quando
`atualizacao.habilitada` é falsa, com motivo `desativado`. O campo
`atualizacao.automacao` escolhe o contrato:

- `manual`: mantém o comportamento anterior. Não faz `fetch` nem qualificação
  automática; candidata já disponível localmente e sem migração nova continua
  sendo preparada e aplicada com backup verificado, e as retenções e códigos
  anteriores permanecem iguais. Par antigo sem o campo equivale a `manual`.
- `preparo`: antes de qualquer rede confere trava, backup, Compose, ledger e
  estado incerto; quando o alvo ainda não está provado nos objetos locais, faz
  um único `fetch` com timeout, restrito ao remoto e ramo de
  `referenciaMain`, com `--tags --prune --force` e `--unshallow` em repositório
  raso. Prepara a imagem candidata e pode aplicar candidata sem migração na
  mesma invocação. Com migração nova, pode preparar, mas não qualifica nem
  aplica; sem `permitirMigracoes` retém em `migracoes_retidas`, e com
  autorização sem evidência retém em `migracoes_sem_qualificacao`. Depois de
  qualificação manual e autorização, a invocação seguinte aplica.
- `completa`: faz o mesmo que `preparo` e, com migração nova e
  `permitirMigracoes=true`, executa a mesma qualificação em PostgreSQL 17
  descartável pelo caminho isolado de `atualizar qualificar`. A invocação que
  gera evidência aprovada grava `aguardando_aplicacao` com vínculos de
  candidata, imagens, plano, configuração e evidência e termina sem aplicar.
  Uma invocação posterior, com os mesmos vínculos e autorização, revalida plano
  e `planoHash` sob a trava e aplica. Qualificação reprovada grava a evidência
  reprovada, registra `qualificacao_reprovada` e não aplica. Mudança de
  candidata, imagem, plano ou configuração invalida o reuso e refaz o ciclo.

`situacao` mostra o modo efetivo e a última retenção. As retenções gravadas em
`atualizacao-retencao.json` registram modo, etapa, canal e revisão; em
`aguardando_aplicacao`, também revisão instalada, identidades das imagens,
hashes do plano, da configuração e da evidência. `sem_mudanca` limpa a
retenção e o sucesso da aplicação também. `estado_incerto` ou journal ativo,
`manutencao/**` alterado, `MIGRAR_NA_PARTIDA` diferente de `false`, destino do
migrador divergente e ledger incompatível continuam bloqueando antes de rede,
preparo, qualificação ou aplicação. Falha de `fetch` retorna código `1` sem
alterar estado, e cada invocação faz no máximo uma busca, um preparo, uma
qualificação e uma aplicação, sem repetir etapa falha. `permitirMigracoes` é a
única autorização de migração e a automação nunca passa
`--permitir-migracoes` por conta própria. A qualificação e a aplicação de
candidata com migração nunca ocorrem na mesma invocação.

### Conciliação e recuperação

`atualizar conciliar` é a única saída de um estado bloqueado. Antes de pedir
confirmação, exige `MIGRAR_NA_PARTIDA=false` no serviço da aplicação no
Compose efetivo persistente, verifica a tarefa de migração da transação
(tarefa rodando, criada sem início ou ausente em fase que admitia início sem
a prova `migradorNaoDespachado` mantém `migracao_em_andamento`), itens
iniciados e não concluídos no ledger,
sessões em transação ativa por `xact_start`, DDL ativa e travas de DDL no
banco, o backup pré-atualização local e remoto, e classifica o estado real em
um dos extremos seguros: `abortada_sem_efeito` (app anterior intacto, ledger
anterior e env-files e `estado.json` restaurados), `aplicada_confirmada` (app
candidato saudável, ledger esperado, worker quando esperado e configuração
persistente da candidata com `COMMIT_SHA`) ou `recuperada`. O estágio de
subida é gravado no journal antes de cada `up` de app, worker e rollback,
com o serviço, a tentativa e as instâncias existentes antes do despacho;
enquanto a subida estiver em voo, backup de recuperação, restauração em
scratch e conciliação exigem um contêiner do alvo cujo ID não constava da
captura e cuja partida é posterior à intenção, ou o recibo conclusivo da
tentativa quando o `up` reutilizar o contêiner anterior. Um reinício do mesmo
ID sem recibo não prova o término do `up`. Não recrie o serviço só para
satisfazer essa verificação. Se o atualizador receber `SIGTERM` ou `SIGINT`
depois do despacho, aguarda a saída do `up` e a tentativa de gravar o recibo
sob a trava, sem avançar para a próxima fase. No reuso do mesmo ID, sem recibo
válido o bloqueio permanece. Para registros sem fração de segundo, partidas
no mesmo segundo não comprovam a ordem. Na conciliação, quando há subida em
voo, o comando compara `(ID, StartedAt)` do contêiner do alvo antes e depois
das consultas ao ledger e à quiescência, sem relógio de parede, e exige a
mesma partida saudável na decisão. A prova de que a partida veio depois da
intenção continua separada: registro sem precisão suficiente não autoriza a
conciliação. Se a partida mudar, repita a conciliação. Depois de `SIM`, o
comando revalida ledger, quiescência, configuração renderizada e persistente,
serviços e a instância usada na decisão antes de gravar. Para `recuperada`,
também reconfere se o OID vivo corresponde ao do banco restaurado, antes da
última inspeção dos serviços. Divergência ou consulta inconclusiva preserva
o journal e o bloqueio. A prova admitida é preservada no journal, e a
classificação com suas evidências só é gravada depois de `--confirmar` ou
`SIM`; a recusa por confirmação ausente não altera o registro. A recuperação
só fecha com o backup de recuperação conferido antes do evento de restauração
e com os eventos conferidos contra o manifesto e o membro realmente consumidos, vinculando a
restauração ao conjunto pré-atualização ou ao backup de recuperação
autorizado. A origem remota comprovada é aceita sem exigir membro local
somente nesse fluxo recuperado; `abortada_sem_efeito` e `aplicada_confirmada`
continuam exigindo a prova local do backup. O banco vivo precisa estar no OID
restaurado e o destino corrigido pode ser o app anterior ou o candidato
saudável com worker, ledger e configuração persistente compatíveis.
Restaurar apenas em scratch, conjunto não autorizado, backup posterior ao
restore ou evento divergente mantém o bloqueio e não libera
`abortada_sem_efeito`. Em máquina exige `--confirmar`; em terminal pede `SIM`
sobre a classificação. Se algo não puder ser comprovado, o bloqueio permanece
e o comando informa o que falta. A decisão, as evidências, o instante e o
operador lógico ficam registrados em `estado-atualizacao.json`, que deixa de
bloquear depois da conciliação. A promoção do banco restaurado continua manual e o procedimento está em
[Restaurar em produção (manual)](#restaurar-em-produção-manual); a conciliação
observa o OID do banco vivo e não troca nomes nem descarta o banco anterior.

Sob bloqueio, `backup --recuperacao --transacao ID --confirmar` e
`restaurar --conjunto NOME --origem local|remoto --recuperacao --transacao ID
--confirmar` só operam para a transação do journal, revalidam o ID da transação
sob a trava e comprovam escritores drenados: app e worker parados (havendo
subida ou rollback em voo, a prova aceita ID novo com início posterior à
intenção ou o recibo conclusivo da tentativa reutilizada e é gravada no
journal), tarefa migradora encerrada, ledger sem item em
andamento e banco sem transação ativa ou trava de DDL. O nome canônico do banco scratch é aceito na reabertura dos
eventos de recuperação sem relaxar a validação dos identificadores. Eles anexam eventos ao registro bloqueado sem apagá-lo, com
hash do manifesto e do membro realmente restaurados e a identidade do banco
scratch; o journal só é encerrado pela conciliação. `backup`, `restaurar`,
`confirmar-remoto`, `atualizar preparar` e `atualizar qualificar` normais
recusam sob bloqueio e revalidam o estado depois de adquirir a trava. O
procedimento manual de troca de nomes continua sendo o do runbook de produção
descrito abaixo.

## Par versionado

O comando `instalar.sh executor` gera a configuração, compila o módulo em
contêiner Go pinado e valida o par candidato antes da publicação atômica. O
`versao --json` do executável informa também os `subcomandos` de atualização.
O estágio `par-ativo` do cron é interno ao ensaio de laboratório e é recusado
pelo `aplicar`, inclusive na retomada. O estágio `final` inclui a linha
`atualizar automatico` no horário de `ATUALIZAR_HORARIO` lido somente de
`ops.env` (padrão `30 4 * * *`), só é aceito quando o par ativo oferece esse
subcomando e, na primeira publicação, exige `atualizacao.habilitada` falso;
uma agenda final já publicada pode ser reconferida com a política ligada.
Quando o par ativo está em `automacao=completa`, o estágio final acrescenta
uma segunda linha cerca de 40 minutos depois, restrita a horário diário
representável; em `manual` e `preparo` só existe a linha principal. A agenda
é derivada do modo efetivo do par ativo e não de variável lida pelo cron. A
instalação do par não troca a agenda; depois de `--somente-config --automacao`,
reconcilie-a pelo agendador, e o executor avisa quando o modo muda. O par ativo
fica em `/opt/frequenciapp-executor/atual` e as versões anteriores são
preservadas.

## Backup

O nome do conjunto é `frequenciapp-AAAAMMDDTHHMMSSZ-xxxxxxxx`. O fluxo é:

1. adquirir a trava, sem esperar;
2. abrir uma transação `REPEATABLE READ` somente leitura e exportar o snapshot;
3. executar `pg_dump -Fc --no-owner --no-privileges --snapshot=<id>` no serviço
   do banco, com o stdout ligado diretamente ao cifrador;
4. gravar no máximo um arquivo parcial cifrado, nunca um dump claro. Em caso
   de falha, fechar o pipe, aguardar a outra ponta por prazo limitado e
   distinguir a falha original do cancelamento. O cliente Docker sozinho não
   prova término. Um recibo de saída no mesmo contêiner e a ausência da sessão
   PostgreSQL identificada pelo token são obrigatórios para encerrar a
   tentativa. Sem essa prova, devolver `estado_incerto` e manter a pendência
   e os recibos observáveis;
5. contar as tabelas do schema `public` e calcular o md5 da primeira tabela com
   chave primária, no mesmo snapshot. A sessão fixa `DateStyle=ISO, YMD`,
   `TimeZone=UTC`, `IntervalStyle=postgres` e `extra_float_digits=3`, de modo
   que a representação textual seja determinística entre origens e sessões
   diferentes;
6. validar e serializar o manifesto v1 antes de publicar o nome final: no
   máximo 1 MiB, exatamente um membro cujo nome é `<conjunto>.dump.age` ou
   `<conjunto>.dump.gpg`, JSON estrito sem campos extras, fluxo vazio recusado.
   Manifesto inválido ou grande demais recusa sem efeito. Com o manifesto
   pronto, conferir o cancelamento antes de reservar o primeiro nome final
   sem sobrescrever (link exclusivo do parcial,
   remoção do parcial, `fsync` do diretório), gravar o `.sha256` e o manifesto
   com reserva sem substituição. Colisão antes do link retorna
   `conjunto_existente` sem efeito; falha depois do link retorna
   `publicacao_parcial`. Nome final, checksum e manifesto nunca substituem
   arquivo existente. Antes de qualquer efeito remoto, gravar a evidência de
   origem local em `conjuntos/<conjunto>.origem.json`;
7. publicar o membro e o checksum com `rclone copy --immutable`, conferir o
   membro remoto em streaming, exigir que cada objeto remoto lido (membro,
   checksum e manifesto) seja arquivo único, não diretório, com tamanho
   esperado e limite de leitura, e publicar o manifesto por último;
8. reler o manifesto remoto e gravar a confirmação separada em
   `<diretorioEstado>/conjuntos/<conjunto>.confirmacao.json` com
   `evidenciaOrigem: manifesto-local`.

O manifesto não contém estado remoto. A confirmação guarda o hash do manifesto,
o hash do membro, o destino, a evidência de origem local e os instantes da
conferência e da releitura, registrados depois das respectivas provas. O
`situacao` lista o inventário local e as confirmações históricas em campos
separados, compara o hash do manifesto local quando o espelho existe e indica
`espelhoLocal` como `corresponde`, `ausente`, `diverge`, `invalido` ou
`inconclusivo` (erro de leitura); para o conjunto
local, a cópia remota só é considerada conferida quando o registro existe, o
destino confere e os hashes do manifesto e do membro correspondem ao espelho
local. Não consulta a rede nem relê dumps.

As contagens e a tabela-testemunha desta versão cobrem apenas o schema
`public`; suporte multischema não faz parte deste formato. Se a publicação ou a
releitura remota falhar, o comando retorna código não zero (`1` para falhas do
transporte), preserva o conjunto local exato e informa que apenas a etapa remota
falhou. A confirmação só é gravada depois da releitura do manifesto; nunca há
confirmação de um conjunto incompleto.

Em uma falha remota, `dados.faseRemota` distingue `antes_do_manifesto`,
`publicacao_incerta` e `manifesto_relido`. Sem releitura comprovada, preserve o
conjunto e use `verificar --remoto` com o mesmo ID antes de tentar confirmação.
Se apenas o registro local falhou depois da releitura, `confirmar-remoto`
relê e registra o mesmo conjunto. Nenhum desses comandos republica um manifesto
ausente. A hierarquia do estado e a evidência local são sincronizadas antes
do primeiro envio.

Nesse retorno não zero, `dados.copiaLocal: true`, `dados.etapaRemota: falhou`,
`conjunto`, `manifestoSha256` e `membros` identificam a publicação local
preservada; não são uma confirmação remota. Executores anteriores não
incluíam `membros` nesse retorno: `verificar --conjunto` pode completar a
prova local se o ID e o hash do manifesto forem os devolvidos pelo produtor.
Um retorno `estado_incerto` ou uma publicação parcial sem essa prova não
autoriza selecionar no inventário.

Na instalação limpa com executor, o instalador preserva em
`diretorioEstado/backup-inicial.json` a referência ao ID e aos dois hashes.
Retomar não gera novo dump: verifica o mesmo conjunto local e, se houver
destino remoto, exige também releitura e confirmação registrada do mesmo
conjunto e destino antes do cron. A releitura não grava a confirmação; se
o espelho corresponder, o operador pode usar `confirmar-remoto` para registrá-la.
Se a interrupção ocorreu antes de haver referência durável, o marcador Go
sem recibo continua bloqueando a retomada automática. A pendência identifica
a tentativa no banco, não o conjunto que ela teria produzido.

`backup --simular` valida a configuração, o Compose e uma consulta de leitura
ao banco, sem criar diretório, trava, parcial ou conjunto. Com `montagemBackup`,
também recusa montagem ausente ou sobreposta, UUID divergente ou não verificado,
destino em outra montagem, sistema de arquivos somente leitura ou sem a
reserva de espaço. A consulta usa `/usr/bin/findmnt` e `/proc` no namespace
em que a CLI roda; falha na consulta também impede a operação.

O backup direto, o de recuperação e o pré-atualização usam a mesma guarda.
Com a guarda, a CLI mede os blocos disponíveis ao usuário (`fstatfs`, no
descritor conferido) antes dos efeitos e reconfere antes de gravar o parcial.
Aplica a reserva existente `BACKUP_ESPACO_MINIMO_MB` lida dos env-files do
par (`ops.env` prevalece sobre `app.env`, padrão 512 MiB). Essa medida não
estima o tamanho do dump nem reserva espaço contra outras escritas. Sem a
guarda, o comportamento anterior é mantido.

O produtor fixa o diretório aberto para o dump, o checksum, o manifesto e a
limpeza. As cópias do rclone herdam o descritor em vez de reabrir o caminho
configurado. O caminho é reconferido antes e depois da publicação local e
antes de cada envio e da confirmação. A atualização manual ou automática
confere o mesmo ID de montagem e o mesmo diretório (dispositivo e inode)
usado pelo backup antes de gravar o journal e antes de alterar a aplicação.
A guarda não mantém o disco disponível depois da operação: uma desmontagem
ou falha física ainda pode tornar indisponível um conjunto gravado ali.

## Verificação

`verificar --conjunto NOME` relê o manifesto local, calcula o hash e o tamanho
de cada membro e confere o `.sha256`. Com `--remoto`, relê o manifesto e os
membros no destino, sem fallback para a cópia local, e confere o checksum
remoto. Os dois leitores aplicam a mesma validação v1. A verificação não
escreve estado, não decifra e não restaura.

`confirmar-remoto` é a operação explícita que, sob a trava, relê o conjunto
remoto e grava a confirmação separada do mesmo conjunto. Só oriente este comando
quando o manifesto remoto já tiver sido publicado e puder ser relido. Ele exige
o manifesto local como espelho de origem e compara o hash remoto com esse
espelho; não republica nem altera o manifesto. Sem espelho local ou com
manifesto remoto ausente ou divergente, a confirmação é recusada. O
`verificar --remoto` continua somente leitura e nunca grava confirmação.

## Restauração em banco scratch

`restaurar` cria um banco novo a partir de `template0`, com nome
`<nomeBanco>-restore-<8hex>`, usando `usuarioRestauracao` (ou `usuarioBanco`
quando vazio). Antes de criar o scratch, a CLI prova em `postgres` que o
papel tem `LOGIN` e `CREATEDB`, não é superusuário e não tem outros papéis,
`CREATEROLE`, replicação ou `BYPASSRLS`. `nomeBanco` deve existir, ser distinto
de `postgres` e não ser template. A conta não pode ser dona do banco, já ter
sessão nele ou obter `CONNECT`, inclusive via `PUBLIC`. O teste também recusa
`CONNECT` concedido ao papel implícito `pg_database_owner`. Assim a prova
não depende de inventariar ACLs por tabela, coluna ou função. Não mude os
papéis ou ACLs concorrendo com a restauração.

A origem local exige a evidência em `conjuntos/<conjunto>.origem.json`,
emitida pelo backup para esse projeto e banco. O manifesto também deve indicar
o banco configurado. A origem remota exige confirmação local com
`evidenciaOrigem: manifesto-local`,
o manifesto espelho local íntegro, a evidência de origem do backup e hashes de
manifesto e membro iguais; sem isso, a restauração recusa com
`origem_remota_nao_confirmada` ou `origem_nao_comprovada`. O arquivo do dump é
lido pelo mesmo descritor aberto com `O_NOFOLLOW` e copiado para um estágio
privado com `O_EXCL` antes da conferência de hash; o download remoto já usa o
mesmo tipo de estágio privado, de modo que mudanças no caminho de origem depois
da conferência não alteram os bytes restaurados. A cifra do membro precisa ser
a da configuração antes de criar o banco.

Depois de criar o scratch, a CLI registra o OID do banco, prova que o schema
`public` está vazio e só então executa
`pg_restore --exit-on-error --single-transaction` com o dump decifrado em pipe
pela cifra declarada no membro. Ao final, confere as contagens e a
tabela-testemunha contra o manifesto. O papel de restauração é reservado à
CLI: não o compartilhe nem crie, renomeie ou descarte os bancos scratch e os
nomes reservados durante a operação.

No ramo `age`, informe a chave privada com `--identidade`; o arquivo precisa ser
regular, privado e sem link. No ramo `gpg`, o keyring do usuário que executa o
comando precisa ter a chave privada. Age e GPG são executados em sessão sem
terminal de controle e com decifração em lote, sem prompt. A identidade nunca é
gravada no manifesto, no estado ou no log. Com `--json` ou sem terminal,
`restaurar` exige `--confirmar` e não pergunta nada. Com `--origem remoto`,
informe sempre `--conjunto` explicitamente; a lista interativa é de cópias locais.

A recusa preserva o destino: se a prova de vazio falhar (código `1`) ou o
destino não estiver vazio (código `4`), o comando recusa sem restaurar e sem
solicitar descarte. Depois da prova de vazio e de término do trabalho, a
limpeza reserva um nome exclusivo sob bloqueio do PostgreSQL e confere o
mesmo OID antes de confirmar a reserva. O comando de descarte não usa o nome
scratch original nem força a desconexão de outras sessões. Falha de
decifração, restauração, contagem ou testemunha
retorna código `1` ou `4`. Se o término ou a identidade não puderem ser
comprovados, não é solicitado descarte. Se a solicitação de descarte já foi
enviada e não pôde ser confirmada, o resultado é desconhecido. Ambos retornam
`estado_incerto` com o nome do scratch. A restauração roda no serviço do banco
configurado e aceita apenas conjunto local íntegro ou remoto com confirmação e
espelho local, sempre com usuário limitado. Se não puder comprovar a separação
do papel no serviço em uso, use uma instância descartável isolada. A CLI exige
a mesma evidência de origem na instância isolada. Não use hashes lidos apenas
do remoto como prova de procedência.

### Restaurar em produção (manual)

A restauração em produção **não** é um comando desta CLI. A promoção do banco
restaurado em scratch é um procedimento manual do mantenedor, sob ordem
explícita, com os gatilhos suspensos, os escritores drenados e sem alteração
automática do cron ou do par ativo. Vale apenas para conjuntos do formato novo,
com manifesto `.json`, evidência de origem e confirmação próprios. Conjuntos do
produtor legado seguem a
[restauração do backup legado](../docs/restauracao-legado.md).

Fixe o par ativo para toda a janela. Nos comandos a seguir,
`frequenciapp-manutencao` representa o caminho absoluto do binário da geração
conferida, e `CAMINHO`, o caminho absoluto do `manutencao.json` dessa mesma
geração. Use ambos em todas as chamadas, inclusive nas leituras. Sem
`--config`, a CLI usa o arquivo ao lado do executável real, que pode não ser
o arquivo autorizado. Não troque de geração nem de configuração durante a
operação.

Para cada chamada em `--json`, só prossiga com código de saída zero e
`ok=true`. Falhas podem informar `dados.conjunto` ou `dados.scratch` para
diagnóstico; não use esses valores como resultado confirmado.

#### Suspender gatilhos e drenar escritores

Faça esta preparação antes de qualquer backup de recuperação, restauração ou
troca de nomes, nos dois ramos:

1. Suspenda todos os disparos efetivos: remova ou comente, com uma cópia
   preservada, as linhas ativas de cron e timers que chamem backup, retenção,
   atualização, restauração, agenda desnecessária ou `backup-planilhas`. Feche
   também qualquer entrada manual ou script que possa iniciar `app`, `worker`
   ou `backup-planilhas`; o backup de planilhas depende do serviço `app` e pode
   religá-lo. Suspenda o tráfego de usuários no proxy, mas preserve as sondas
   de saúde necessárias às execuções em curso. Não pare serviços nesta etapa.
2. Leia `frequenciapp-manutencao situacao --config CAMINHO --json`. Exija
   `ok=true` e ausência de `dados.pendencia`. Se `dados.atualizacaoBloqueada`
   existir, confira `transacao`, `backup` e `registro`; bloqueio sem ID ou com
   registro inconclusivo impede a operação, não autoriza o ramo comum.
3. Drene as execuções já disparadas, inclusive backups do banco e das
   planilhas, retenção, atualização e restauração, sem parar nem recriar os
   serviços dos quais dependem. Preserve os contêineres e demais provas da
   tentativa. Confira a trava e comprove o término das execuções, incluindo a
   tarefa `frequenciapp-migrador-<id>` e qualquer subida despachada. `situacao`
   não comprova o término desses trabalhos nem que a trava esteja livre.
   Trava livre, por si só, não prova que uma subida já despachada terminou.
   Se o despacho do migrador for incerto, a ausência da tarefa não prova
   término.
4. Para uma subida pendente, confirme o serviço, o projeto e a imagem da
   tentativa. No serviço pendente, exige-se recibo conclusivo com `status=0`
   da mesma transação, fase, tentativa e serviço, ou contêiner distinto dos
   IDs capturados antes do despacho, iniciado depois da intenção. Não recrie
   manualmente uma instância para produzir essa prova. Reinício do mesmo ID
   sem recibo não basta. Sem prova ou com a trava ocupada, mantenha a
   suspensão e não avance para a parada dos serviços.
5. Pare o `app`, o `worker` quando existir e o `backup-planilhas` quando
   estiver em execução, somente depois da drenagem comprovada e com a trava
   livre. Mantenha-os parados. Confirme no banco que não há sessão aberta no
   vivo nem transação ativa, DDL ativa ou trava de DDL. Sob a própria trava,
   o comando de recuperação repete a verificação e recusa escritores ativos.
   A trava da CLI termina com cada comando. Mantenha as entradas suspensas
   entre as chamadas e durante a troca, a validação e a decisão de liberação.
   Repita a leitura de situação do passo 2 após a drenagem, já com os serviços
   parados, para confirmar o ramo e o ID efetivos.

#### Ramo comum (sem bloqueio)

Use quando a leitura da situação foi bem-sucedida e não mostra bloqueio nem
pendência. Há uma única chamada de `restaurar` neste ramo.

1. Escolha explicitamente o conjunto alvo `ALVO` e registre o nome e a origem
   `local` ou `remoto`; não o selecione apenas pelo mais recente. Para origem
   local, rode `frequenciapp-manutencao verificar --conjunto ALVO --config CAMINHO --json`
   (sem `--remoto`, que só faz sentido na origem remota) e confirme a evidência
   `diretorioEstado/conjuntos/ALVO.origem.json`. O destino remoto pode nem
   estar configurado nesse caminho. Para origem remota, preserve o manifesto
   espelho `diretorioBackup/ALVO.json`, a evidência de origem e a confirmação
   local `diretorioEstado/conjuntos/ALVO.confirmacao.json`; rode
   `frequenciapp-manutencao verificar --conjunto ALVO --remoto --config CAMINHO --json`,
   sem tratar essa verificação como substituta dos três arquivos locais
   exigidos pela restauração remota.
2. Gere um backup novo do banco vivo com
   `frequenciapp-manutencao backup --config CAMINHO --json` e anote
   `dados.conjunto` como backup de segurança (`CONJUNTO_SEGURANCA`), separado de
   `ALVO`.
3. Faça a única restauração do ramo em banco scratch novo, com a origem
   escolhida e `--confirmar`:
   - origem local:
     `frequenciapp-manutencao restaurar --conjunto ALVO --origem local --confirmar [--identidade ARQUIVO] --config CAMINHO --json`
   - origem remota:
     `frequenciapp-manutencao restaurar --conjunto ALVO --origem remoto --confirmar [--identidade ARQUIVO] --config CAMINHO --json`
     No ramo `age`, entregue `--identidade` somente na invocação; no ramo `gpg`,
     a chave privada fica no keyring do operador. Anote `dados.scratch`,
     `dados.tabelas` e `dados.tabelaTestemunha`.

#### Ramo bloqueado (transação registrada)

Use quando a leitura da situação mostra `dados.atualizacaoBloqueada` com ID e
conjunto pré-atualização identificados. O journal fica inteiro do início ao fim
e só `atualizar conciliar` o encerra; não edite, apague ou substitua o registro.
Há uma única chamada de `restaurar` neste ramo.

1. Exija ordem explícita que nomeie o ID em
   `dados.atualizacaoBloqueada.transacao`. Sem autorização para o ID, não
   execute o backup de recuperação nem a restauração.
2. Faça a preparação acima de suspender gatilhos e drenar escritores antes de
   qualquer backup de recuperação; o comando de recuperação revalida
   escritores drenados sob a trava.
3. Crie o backup de recuperação com o mesmo ID:
   `frequenciapp-manutencao backup --recuperacao --transacao ID --confirmar --config CAMINHO --json`.
   Anote `dados.conjunto` como `CONJUNTO_RECUPERACAO`, separado do alvo.
4. Escolha `ALVO` explicitamente entre o conjunto pré-atualização registrado
   em `dados.atualizacaoBloqueada.backup` e `CONJUNTO_RECUPERACAO`; nunca
   selecione pelo conjunto mais recente. A conciliação aceita somente esses
   dois vínculos. Confira o alvo conforme a origem `local` ou `remoto` como
   no ramo comum.
5. Faça a única restauração do ramo em banco scratch novo, usando o mesmo ID
   nas duas operações de recuperação:
   `frequenciapp-manutencao restaurar --conjunto ALVO --origem local|remoto --recuperacao --transacao ID --confirmar [--identidade ARQUIVO] --config CAMINHO --json`.
   Substitua `local|remoto` pela origem escolhida; passe `--identidade` apenas
   para a cópia em age, como no ramo comum.
   O evento `recuperacao_restauracao` guarda `bancoRestaurado` e
   `oidRestaurado` no registro bloqueado, sem apagar o journal. Não use o
   `restaurar` comum neste estado, que a CLI recusa por bloqueio.

#### Conferir o scratch, o escopo e os papéis

Nos dois ramos, antes da troca de nomes, use `dados.scratch` da resposta de
`restaurar` e o banco de controle `postgres` do mesmo serviço e cluster
efetivos do banco vivo:

1. Confirme que o banco `dados.scratch` e o banco `nomeBanco` existem no mesmo
   cluster efetivo (mesma instância PostgreSQL e `pg_control_system()`), e
   registre os nomes, os OIDs e o dono dos dois. Anote o OID do banco vivo
   (`oidAnterior`) e o OID do scratch (`oidRestaurado`); no ramo bloqueado, o
   OID do scratch deve ser o mesmo anotado no evento de restauração.
2. Confira o escopo restaurado: as contagens `dados.tabelas` e a
   `dados.tabelaTestemunha` contra o manifesto, no schema configurado (a v1
   cobre o schema `public`).
3. Prepare o scratch para ser o novo vivo antes da troca. O restaurador é o
   dono inicial, a importação não reaplica os donos nem as permissões do dump,
   e renomear não muda nenhuma dessas propriedades. Com um papel
   administrativo, transfira a propriedade do banco ao papel de operação
   previsto na instalação e ajuste no scratch os donos e acessos de schema,
   tabelas, sequências e demais objetos. Confira os acessos efetivos do app,
   worker quando esperado, migrador e backup, sem fazer escritas de teste.
4. No OID a promover, confira o dono em `pg_database.datdba` e o `CONNECT`
   efetivo com `has_database_privilege`. O restaurador não pode ser o dono
   nem ter `CONNECT`, inclusive por `PUBLIC`; confira também a ausência de
   `CONNECT` para `pg_database_owner`, como exige a CLI. Revogar apenas a
   permissão explícita do restaurador não basta. Não amplie o papel isolado
   nem altere os acessos no OID anterior. Sem comprovar o isolamento e os
   acessos de serviço, não faça a troca.

#### Troca de nomes no PostgreSQL

Antes da troca, confira também se é possível executar a partida sem escritas
descrita abaixo, nas duas direções. Sem esse caminho, não promova o scratch.
Mantenha os clientes parados e confirme que não há conexão nem reconexão aos
dois alvos. Use o banco de controle `postgres` do serviço do banco efetivo,
com um papel administrativo capaz de renomear os dois bancos, nunca o papel
isolado de restauração nem uma sessão conectada ao vivo ou ao scratch. Envie
o bloco inteiro pela entrada padrão ou por `psql -f`, em uma única invocação
por sentido.

1. Escolha o nome de segurança `<nomeBanco>-pre-restore-<AAAAMMDDTHHMMSS>`,
   dentro do limite de nomes do PostgreSQL, e confirme que ele não existe.
   Registre `oidAnterior` e `oidRestaurado`.
2. Faça as duas renomeações em uma única transação, como no legado, com
   `ON_ERROR_STOP=1`; não execute os dois `ALTER DATABASE` em autocommit:

   ```sql
   BEGIN;
   ALTER DATABASE :"vivo" RENAME TO :"anterior";
   ALTER DATABASE :"scratch" RENAME TO :"vivo";
   COMMIT;
   ```

   O `psql` deve receber `-v ON_ERROR_STOP=1 -v vivo=NOME -v scratch=NOME -v anterior=NOME`
   e conectar em `postgres`, sem conexões abertas nos dois alvos.

3. Se houver falha ou commit incerto, não repita nem faça volta imediatamente:
   consulte `pg_database` para inspecionar nomes e OIDs e descobrir se a
   troca ficou parcial, completa ou ausente. Preserve os dois bancos em
   qualquer caso; só repita a transação ou faça a volta depois de conhecer o
   estado real.
4. Depois do commit, confirme em `pg_database` que o nome `nomeBanco` passou a
   ter `oidRestaurado` e que o banco anterior está no nome de segurança com
   `oidAnterior`. Antes de subir serviços, confira novamente donos e acessos
   no OID promovido, inclusive o isolamento do papel de restauração.

#### Partida e validação

Mantenha tráfego e gatilhos suspensos durante toda a validação. As mesmas
verificações valem na volta, usando `oidAnterior` e a pilha anterior em vez
de `oidRestaurado` e da pilha escolhida para a promoção.

1. Renderize o Compose efetivo com o mesmo projeto, os mesmos arquivos e os
   mesmos env-files persistentes. Antes da troca, registre as referências da
   pilha que atende o OID anterior. Na partida, confira que as imagens de
   `app`, `worker` (quando esperado) e `backup-planilhas` são as exatas do
   extremo pretendido (ID ou digest) e que `APP_IMAGEM`, `APP_IMAGEM_BACKUP`,
   `COMMIT_SHA` e o `estado.json` do lançador correspondem a ele. No ramo
   bloqueado, use o extremo registrado compatível com o ledger e, se houver
   subida pendente, com a fase da tentativa. Não faça `pull` nem `build`.
2. Confira `MIGRAR_NA_PARTIDA=false` no Compose efetivo do `app`, a partir da
   configuração persistente e sem depender de override temporário.
   O entrypoint migra por padrão; essa variável não desliga o bootstrap do
   administrador: o entrypoint ainda executa `criar-admin.mjs --somente-criar`
   quando `ADMIN_EMAIL` e `ADMIN_SENHA` estão preenchidos. Na partida de
   validação, os dois precisam estar vazios no ambiente efetivo do contêiner,
   sem gravar essa alteração nos env-files persistentes.
3. No Compose com worker, fechar proxy e cron não interrompe a reconciliação
   e as agendas que o worker inicia por conta própria. Só para a partida de
   validação, renderize e confirme em `app` e `worker` os valores
   `FILA_DRIVER=postgres`, `FILA_PLANILHA_TRANSPORTE=direto` e
   `FILA_TRABALHOS_HABILITADA=false`. Passe esses valores apenas à invocação
   de validação do Compose, mantendo os env-files e o estado persistentes.
   Com esse driver o worker não consome nem registra ou remove agendas no
   Redis; sua saúde ainda consulta o PostgreSQL. Não limpe filas nem dispense
   o worker quando o perfil ou `workerEsperado` no journal o exigir. Se não
   for possível comprovar saúde sem processamento, mantenha a janela fechada.
4. Confira antes da partida que `_prisma_migrations` não tem item iniciado e
   não concluído. Compare nomes e checksums com a revisão escolhida e, no
   ramo bloqueado, com `ledgerAnterior` ou `ledgerEsperado`, conforme o
   extremo. Suba apenas o app e o worker esperado com
   `up -d --no-deps --no-build --pull never`.
   Confira nos contêineres os valores efetivos de validação e as imagens.
   Confira saúde do app e `/api/saude`, saúde do worker esperado, OID pela
   conexão efetiva ao banco selecionado e ledger igual ao conferido antes da
   partida. Não faça login, chamada nem outra escrita. Se houver divergência
   na primeira partida, mantenha tráfego e gatilhos suspensos e siga a volta.
5. No ramo bloqueado, com a promoção e a pilha de validação conferidas, rode
   `frequenciapp-manutencao atualizar conciliar --config CAMINHO` em terminal
   interativo. Responda `SIM` na mesma execução apenas para a classificação
   `recuperada` e a transação `ID` esperada. A CLI revalida as evidências
   após o `SIM`. Uma invocação antecipadamente confirmada não vincula o
   aceite ao relatório de uma prévia anterior. Após saída zero, confira no
   `diretorioEstado/estado-atualizacao.json` da mesma configuração que `id` é
   `ID`, `estado` é `conciliada` e `decisao` é `recuperada`. Esse é o arquivo
   do desfecho, não o caminho da transação em andamento, que pode ter sido
   removido. Repita a leitura de situação do passo 2 da preparação e exija
   ausência de bloqueio e pendência. Sem essas provas, mantenha a suspensão.

Somente depois da validação e, quando exigida, da conciliação, recrie pelo
Compose os serviços que receberam valores temporários, desta vez com o
ambiente de operação. Confira ambiente efetivo, saúde, OID e ledger antes de
reativar tráfego e gatilhos. Ao retomar os consumidores, novos efeitos já
podem ocorrer mesmo com o proxy fechado. Em falha nessa etapa, preserve ambos
os bancos e verifique se houve escritas antes de decidir outra volta; renomear
não desfaz esses efeitos.

#### Volta da troca e preservação

Se a pilha falhar ou divergir na partida de validação, pare `app`, `worker` e
qualquer escritor. Confirme que não há conexões nem reconexões aos dois bancos
e faça a volta em uma única transação a partir do banco de controle `postgres`,
com `ON_ERROR_STOP=1` e nomes e OIDs conferidos:

```sql
BEGIN;
ALTER DATABASE :"novo" RENAME TO :"falha";
ALTER DATABASE :"anterior" RENAME TO :"vivo";
COMMIT;
```

O `psql` deve receber `-v ON_ERROR_STOP=1 -v novo=NOME -v falha=NOME_FALHA -v anterior=NOME_ANTERIOR -v vivo=NOME`.
Use `<nomeBanco>-falha-<AAAAMMDDTHHMMSS>` para o banco restaurado rejeitado e
confirme os OIDs em `pg_database` antes e depois. Se a volta falhar ou o commit
for incerto, inspecione nomes e OIDs antes de repetir ou de decidir outra
transação; preserve os dois bancos em qualquer hipótese. Depois da volta, o
banco antigo volta ao nome vivo e o banco restaurado fica preservado no nome
de falha. Reponha a configuração persistente e as referências de imagem da
pilha anterior, sem editar o journal, e aplique a mesma partida de validação
sem escritas com `oidAnterior`. No ramo comum, siga a etapa de liberação
acima: recrie os serviços que receberam valores temporários com o ambiente
anterior e confira saúde, OID e ledger antes de reabrir. No ramo bloqueado,
a volta ao OID anterior não encerra o journal; mantenha tráfego e gatilhos
suspensos e reavalie o motivo pela conciliação.

O banco anterior nunca é descartado automaticamente. Depois de conferir a
aplicação e o ledger, remova-o apenas por decisão administrativa registrada.
Registre no relatório operacional o conjunto alvo, o `dados.conjunto` do
backup novo do vivo (separado do alvo), o `dados.scratch`, os dois nomes de
banco e OIDs, a transação quando houver e o resultado. O procedimento manual de
restauração histórica vale somente para os conjuntos do produtor legado e está
em [restauração do backup legado](../docs/restauracao-legado.md); não é
alternativa para conjuntos do formato novo com manifesto `.json`. Use
`restaurar` apenas para conferir uma cópia em banco descartável.

### Recuperar após perder o host

1. Enquanto a origem existir, guarde em custódia independente do destino rclone
   o `<conjunto>.json` original e os dois registros de `estado/conjuntos`:
   `<conjunto>.origem.json` e `<conjunto>.confirmacao.json`. Guarde também, em
   custódia protegida fora do host, a chave de decifração, o acesso ao remoto e
   os valores de perfil (`projeto`, `nomeBanco`, `remoto` e cifra). O upload do
   dump não cria nem substitui essa custódia.
2. Num daemon independente da produção, prepare um Compose só com PostgreSQL
   17, volume novo, sem portas, sem montagens do host original e com
   `network_mode: none`. Reconstitua a configuração com diretórios novos e
   com o mesmo `projeto`, `nomeBanco`, `remoto` e cifra da custódia. Não use
   um novo nome de projeto para atestar a origem de um conjunto antigo.
3. Somente nessa instância descartável, inicialize `nomeBanco` vazio e crie o
   papel dedicado `LOGIN CREATEDB`, sem grupos nem atributos especiais. Dê
   acesso a `postgres` e retire `CONNECT` de `PUBLIC` no banco que representa
   `nomeBanco`. Não altere as permissões do serviço em uso para fazer o ensaio.
4. Instale o manifesto de custódia em `diretorioBackup` e os dois registros
   em `diretorioEstado/conjuntos`, sob diretórios privados, com arquivos
   `0600`. Não copie o dump para `diretorioBackup`. Confira a origem, o nome
   do scratch, as contagens, a testemunha e a leitura dos dados.

   ```bash
   # age: indique a chave privada recuperada da custódia protegida
   frequenciapp-manutencao restaurar --conjunto NOME --origem remoto \
     --confirmar --config CAMINHO --identidade /caminho/identidade.txt --json

   # GPG: use o keyring que já contém a chave privada correspondente
   frequenciapp-manutencao restaurar --conjunto NOME --origem remoto \
     --confirmar --config CAMINHO --json
   ```

Se a custódia estiver ausente, não a substitua com o manifesto do próprio
remoto: `verificar --remoto` prova integridade, não autoriza restauração.
O [manual do PostgreSQL](https://www.postgresql.org/docs/17/app-pgrestore.html)
explica por que o banco scratch não torna confiável o código vindo de um dump.

### Recuperar de uma tentativa incerta

Não troque a trava nem repita a mutação para contornar a pendência. Com os
gatilhos suspensos, use o contêiner e a tentativa do registro para conferir o
trabalho delegado; os marcadores no contêiner e as sessões PostgreSQL têm
esse prefixo. A observação não consome os recibos; a CLI tenta removê-los só
após baixar a pendência de forma durável. Uma sondagem vazia, um cliente
encerrado ou um serviço novo não provam que uma requisição anterior não possa
iniciar. Se não houver prova do
fim de cada efeito, mantenha o bloqueio. Só arquive o registro sob a mesma
trava após comprovar quiescência e conciliar o scratch, o nome reservado para
descarte ou os artefatos da tentativa. A CLI não remove pendências incertas
automaticamente.

## Limites desta revisão

- O executor Go é o escritor agendado em produção; scripts Bash de backup legado
  foram retirados do repositório, e conjuntos antigos seguem o procedimento
  manual de restauração histórica.
- A linha de `atualizar automatico` entra no estágio final do instalador e
  começa desligada na configuração do par. O estágio `par-ativo` é restrito ao
  laboratório e não agenda atualização.
- Não há retenção automática de conjuntos nesta etapa.
- A restauração em banco vivo e a troca de nomes não são automatizadas; o
  procedimento manual está em
  [Restaurar em produção (manual)](#restaurar-em-produção-manual).
- O ensaio unitário usa um dublê mínimo de Docker; o ensaio de integração usa
  I/O Docker real e `rclone` local, sem comprovar um provedor remoto real, DNS,
  OAuth ou uma VPS de produção.
- O ensaio não usa dados reais de alunos.
