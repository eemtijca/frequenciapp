# Instalador

Contrato do instalador do FrequenciApp. Este documento descreve a interface pública de `instalar.sh` e `scripts/instalador/`: comandos, flags, saída JSON, códigos de erro, canais, estado, matriz de distribuições e testes. Uma divergência exige atualização deste documento e dos ADRs correspondentes.

O destino de produção é um VPS Linux único com Docker. O caminho Vercel foi retirado do repositório. O instalador não configura o GitHub sozinho: ele não cria projeto, não altera domínio, não define variáveis em repositório, não cria release e não executa `gh variable set`. Essas ações ficam com o operador, conforme [auto-hospedagem.md](auto-hospedagem.md).

As decisões estão na [ADR-076](adr/076-instalador-cross-distro.md), na [ADR-077](adr/077-canais-de-atualizacao.md), na [ADR-100](adr/100-manutencao-minima-em-tres-modulos.md) e na [ADR-101](adr/101-proxy-do-sistema-e-cron-final.md). O backup e a restauração têm contrato próprio em [backup-servidor.md](backup-servidor.md).

## Visão geral

O entry point é `instalar.sh`, um bootstrap Bash pequeno. Ele confere o host, instala apenas o mínimo para executar a CLI Node interna e delega o trabalho a `scripts/instalador/`. A CLI não usa dependências externas de npm, para que a instalação não dependa de rede de pacotes JavaScript.

O bootstrap não instala nada durante `planejar`, `versao`, `esquema`, ajuda, prévia, pedido recusado ou ausência de confirmação. Quando falta Node.js 24 no PATH, ele encerra com `E_VALIDACAO` e saída 4, sem preparar o host. A instalação automática de utilitários e do runtime Node só ocorre em mutação simples já confirmada com `INSTALADOR_PERMITIR_BOOTSTRAP=1`, incluindo `executor` e `manutencao` com `--sim` (e a opção `--somente-config`), além de `aplicar`, `agendador` e `desinstalar`; entradas com opções de valor, opções contraditórias, `--config`, `--autoteste` ou opções desconhecidas exigem Node.js 24 já disponível e não preparam o host. O runtime vem do tarball oficial com SHA-256, extraído sob a conta do cache com `--no-same-owner`. O caminho de destino e o runtime em estágio são conferidos sob custódia antes da publicação; um cache privado existente só é reutilizado sob a mesma custódia, sem links e com dono e modos privados. A variável `INSTALADOR_NODE` aponta um runtime já presente. Uma falha anterior à CLI, como Node ausente, usa o stderr e o código de saída do contrato, sem produzir JSON.

```text
instalar.sh
scripts/instalador/
  cli.mjs
  detectar.mjs
  pacotes.mjs
  plano.mjs
  estado.mjs
  json.mjs
  redigir.mjs
  executor.mjs
  manutencao-executor.mjs
  formato-backup.mjs
  adocao-manutencao.mjs
  operacao.mjs
  passos/
```

O instalador orquestra os scripts atuais do servidor (`compose.sh`, `identidade.sh`, `agenda.sh`, `backup-planilhas.sh` e `renovar-certificado.sh`) e publica o par versionado do executor Go de manutenção. O backup do banco, a atualização e a restauração usam a CLI `frequenciapp-manutencao`, descrita em [manutencao/README.md](../manutencao/README.md).

### Perfis

O instalador tem um único perfil, `simples`. A retirada dos perfis `controlador`, `dropbox` e `completo` removeu o operador separado, o journal do controlador, o cliente Dropbox e a readoção ampla. O perfil `simples` usa Docker, nome DNS ou IPv4 público, contas iniciais, cron em `/etc/cron.d/frequenciapp` e o executor Go para backup e atualização.

Configurações antigas com outro perfil são recusadas; a configuração privada `instalador.json` persiste apenas as opções vigentes, sem tokens ou segredos. A retomada usa `aplicar --config <arquivo> --retomar`; as confirmações operacionais, como `--sim` e `--permitir-instavel` no canal `main`, continuam explícitas.

### Escopo

| Item           | Contrato                                                        |
| -------------- | --------------------------------------------------------------- |
| Sistema        | Linux com Bash, Docker Engine e Docker Compose 2.24 ou superior |
| Iniciador      | systemd ou OpenRC para publicar o cron                          |
| Arquitetura    | AMD64 e ARM64                                                   |
| Distribuições  | Tier 1 e Tier 2 conforme a matriz deste documento               |
| Banco          | PostgreSQL 17 no Compose                                        |
| Proxy          | Caddy ou Nginx, com TLS público ou interno                      |
| Atualização    | CLI `frequenciapp-manutencao`, canais `release` e `main`        |
| Fora do escopo | Kubernetes, Windows, macOS, WSL, 32 bits e sistemas sem Bash    |

### VPS único e GitHub

O único destino de produção deste contrato é um VPS Linux. O caminho Vercel foi retirado do repositório. Para as agendas externas opcionais, o operador pode definir `AGENDA_EXTERNA=servidor` com `gh variable set`. O instalador não executa esse comando, não altera workflow e não cria release.

## Comandos

Os comandos da CLI aceitam `--json`, `--config`, `--relatorio`, `--arquivo-log`, `--sem-cor`, `--silencioso`, `--verboso` e `--nao-interativo`. A tabela indica o efeito padrão.

| Comando        | Papel                                                              | Altera o sistema |
| -------------- | ------------------------------------------------------------------ | ---------------- |
| `planejar`     | Produz o plano completo, sem alterar o sistema                     | não              |
| `aplicar`      | Executa o plano com trava, estado e retomada                       | sim              |
| `situacao`     | Mostra containers, saúde, versão, backup, timers e disco           | não              |
| `diagnosticar` | Verifica dependências, portas, DNS, TLS, banco, migrações e backup | não              |
| `desinstalar`  | Remove serviços, preservando dados por padrão                      | sim              |
| `executor`     | Compila e publica o par versionado do executor de manutenção       | sim              |
| `agendador`    | Confere ou publica o cron final de uma instalação adotada          | condicional      |
| `versao`       | Mostra a versão do instalador e do projeto                         | não              |
| `esquema`      | Mostra o JSON Schema                                               | não              |

O comando `manutencao` é alias de `executor`. Os comandos `atualizar`, `backup`, `restaurar` e `canal` foram retirados: a aplicação, o backup e a restauração usam a CLI `frequenciapp-manutencao`, descrita em [manutencao/README.md](../manutencao/README.md).

As flags `--planejar` e `--aplicar` são equivalentes aos comandos `planejar` e `aplicar` quando usadas como primeiro argumento. A forma com subcomando é a recomendada em documentação e automação.

### planejar

O `planejar` lê o host e produz o plano determinístico. Ele não instala pacote, não cria usuário, não grava estado, não altera arquivo de ambiente, não sobe container, não muda firewall e não inicia serviço. Apenas os arquivos pedidos explicitamente por `--relatorio`, `--arquivo-log` ou `--salvar-config` são escritos.

O plano contém:

- distribuição, versão, codename, família, arquitetura e tier;
- gerenciador de pacotes, iniciador, firewall, SELinux e AppArmor;
- pacotes presentes, versão encontrada, versão mínima e ação prevista;
- Docker, serviço, grupo e versão do Compose;
- portas, DNS, relógio, disco, memória e fuso;
- instalação existente, estado, containers e volumes;
- backup, rclone e permissões dos arquivos sensíveis;
- etapas que seriam executadas, na ordem, com o motivo de cada ação.

O `planejar` não exige `--sim`. Achados bloqueantes produzem `ok: false`, código `E_*` e saída diferente de zero, sem alterar o host. Avisos não bloqueantes mantêm `ok: true`.

O `planejar` exige Node.js 24 no `PATH`. Com `--salvar-config`, os requisitos estáticos que o `aplicar` cobraria no preflight, como e-mail administrativo, fingerprint GPG, domínio, tag de release e configuração de perfil, são tratados como erros e a configuração não é gravada. Sem `--salvar-config`, esses mesmos requisitos aparecem como avisos e o inventário do host continua disponível para revisão.

#### Proxy do próprio host

O tipo de proxy continua selecionado por `--proxy caddy` ou `--proxy nginx`. `--proxy-modo container` é o padrão e mantém a receita autossuficiente. A escolha explícita `--proxy-modo sistema --proxy-host-porta 13000` usa `compose.servidor-proxy-host.yml` em vez da camada de Caddy ou Nginx do projeto. A porta de exemplo é local e precisa estar disponível para o app em `127.0.0.1`. O PostgreSQL continua sem publicação.

O instalador não configura ou inicia o proxy do host e não renova o certificado nesse modo. Prepare somente o virtual host do domínio, com TLS, encaminhamento de `Host` e `X-Forwarded-Proto`, bloqueio público de `/api/metricas` e sonda HTTPS. Consulte o [guia de proxy externo](auto-hospedagem.md#proxy-reverso-externo). A presença de um pacote instalado não muda o modo automaticamente.

### aplicar

O `aplicar` executa o plano com trava exclusiva e estado durável. A ordem das etapas é fixa por perfil e os identificadores são estáveis para retomada e automação.

| Ordem | Etapa            | Papel                                                            | Limite padrão |
| ----- | ---------------- | ---------------------------------------------------------------- | ------------- |
| 1     | `preflight`      | Confere distro, arquitetura, dependências, disco e memória       | 5 min         |
| 2     | `pacotes`        | Instala somente o que falta ou está abaixo da versão mínima      | 30 min        |
| 3     | `docker`         | Instala ou valida Docker, serviço, grupo e Compose               | 15 min        |
| 4     | `usuario`        | Cria a conta de implantação e os diretórios de operação          | 5 min         |
| 5     | `diretorios`     | Cria estado, backup, log e configuração com modo restrito        | 5 min         |
| 6     | `fonte`          | Prepara o checkout ou a origem da imagem e ajusta o proprietário | 15 min        |
| 7     | `ambiente`       | Gera `app.env` e `ops.env` com segredos e permissões corretas    | 5 min         |
| 8     | `proxy`          | Configura Caddy ou Nginx, TLS e portas públicas                  | 15 min        |
| 9     | `compose`        | Monta, valida e sobe a pilha                                     | 30 min        |
| 10    | `banco`          | Valida o PostgreSQL 17 e a conexão                               | 10 min        |
| 11    | `migracoes`      | Aplica as migrações pendentes                                    | 30 min        |
| 12    | `contas`         | Cria administração e coordenação quando solicitado               | 10 min        |
| 13    | `saude`          | Aguarda `/api/saude` e confere a versão                          | 10 min        |
| 14    | `backup-inicial` | Publica o par, executa e confere o primeiro backup Go            | 60 min        |
| 15    | `agendador`      | Agenda as rotinas em cron                                        | 10 min        |
| 16    | `firewall`       | Ajusta o firewall somente com consentimento explícito            | 5 min         |

O `aplicar` executa as 16 etapas na ordem da tabela. Interrompe na etapa exata da falha, preserva estado e recursos e não faz limpeza destrutiva. Depois de uma migração aplicada, ele não inicia automaticamente a imagem anterior; a recuperação usa o backup e o runbook de restauração. O padrão do cron é o estágio final. O primeiro backup usa a cifra configurada e exige a chave pública em `BACKUP_GPG_CHAVE_PUBLICA` ou o arquivo de destinatários age. O fingerprint de `--destinatario-gpg` também é usado como pin; quando a chave de cifra for uma subchave, definir `BACKUP_GPG_FINGERPRINT` com o fingerprint da chave primária. O executor aceita somente backup em modo `compose` no Compose interno ao checkout.

Ações destrutivas exigem `--sim`. Com `--nao-interativo` e sem `--sim`, a execução falha com `E_USO` antes de qualquer alteração. O `--forcar` repete a etapa selecionada, mas não ignora estado incerto, política de canal nem downgrade.

As flags de teste têm efeito restrito:

- `--nao-iniciar` instala e valida a configuração sem subir a pilha;
- `--pular-saude` não espera o health check e registra aviso;
- `--modo-teste` usa caminhos e nomes de projeto de teste, exige `INSTALADOR_RAIZ` apontando para um diretório sintético e é recusado em instalação real;
- `--autoteste` valida CLI, detecção, schema e estado sem alterar o host.

#### Fonte e revisão verificável

Uma origem com metadados Git precisa ser consultada com sucesso. Git ausente, acesso recusado ou propriedade incompatível produzem erro; não autorizam a cópia silenciosa como distribuição sem Git. A consulta administrativa preserva a verificação nativa de proprietário, limita a identidade `SUDO_UID` validada às chamadas Git e consulta um checkout da conta de serviço sob a identidade dessa conta. Configurações globais e de sistema não entram nessas chamadas, e o clone não executa hooks.

No canal `main`, `--ref` aceita branch ou SHA de um objeto de commit existente na origem. O SHA comprovado é propagado ao ambiente e ao estado; divergência em relação ao plano ou ao estado é recusada sem promover a revisão divergente. Uma distribuição legítima sem metadados Git continua aceita pela etapa `fonte` sem inventar um SHA, mas o cron final exige um checkout Git com o módulo `manutencao` para compilar o executor e a instalação é recusada na etapa `backup-inicial`. Informar um commit não substitui a comprovação pelo Git.

A retomada que começa depois de `fonte` também consulta o `HEAD` operacional antes de executar etapas posteriores ou retornar sem pendências. A revisão precisa corresponder ao estado e ao SHA explícito do plano, quando presente. Essa conferência não clona, não faz checkout e não ajusta permissões; uma divergência interrompe a retomada sem alterar a origem nem promover o novo SHA.

Quando existe um SHA esperado, a saúde precisa devolver esse mesmo valor: `local`, campo ausente, vazio ou outra revisão produzem `E_SAUDE`. Sem revisão esperada, o caminho de distribuição sem Git mantém seu comportamento na etapa `saude`, sem impedir a recusa posterior do executor por falta de metadados Git. A conferência da saúde não substitui a verificação do rótulo OCI da imagem construída.

#### Primeiro backup e conferência

A etapa `backup-inicial` publica o par Go quando ainda não existe, executa e confere o primeiro conjunto pelo executor. O produtor usa a transação de leitura no serviço do banco, cifra GPG ou age e grava recibo privado `backup-inicial.json`; a verificação local e, quando houver destino remoto, a verificação remota e a confirmação do `situacao` precisam corresponder ao mesmo conjunto, manifesto e membro. Alvo, banco, schema e destino vêm da configuração do par, não de um recibo apresentado.

Falhas preservam os artefatos e impedem o avanço ao agendador. Se o formato `go` já foi marcado mas falta o recibo, ou se uma tentativa anterior deixou o estado sem prova conclusiva, o instalador recusa produzir outro backup automaticamente. Repetir a conferência não gera outro dump nem comprova que a restauração foi exercitada.

#### Instalação limpa com cron final

O cron final é o estágio padrão do `aplicar` e não exige repetir `--estagio-cron final`; a flag continua aceita para explicitar a escolha. Um checkout regular já clonado é aceito; registros, par, agenda ou recursos de uma instalação anterior não são tratados como instalação limpa. Esse fluxo precisa iniciar a pilha e conferir a saúde, portanto não aceita `--nao-iniciar` ou `--pular-saude` na instalação limpa; em reaplicação e retomada com estado já instalado, as duas opções continuam disponíveis.

Se o Docker já estiver instalado, o daemon local precisa responder antes da instalação limpa. Um daemon parado ou inacessível não comprova que o projeto está vazio. Ao retomar uma intenção já salva, a indisponibilidade do daemon local bloqueia no preflight com `E_DOCKER`, sem iniciar o serviço. Confirme o host e a partida do Docker separadamente antes de repetir. O instalador volta a conferir o inventário antes de subir o Compose, inclusive quando o Docker é instalado durante o bootstrap. Não apague volumes ou registros para fazer a verificação passar.

O instalador publica o primeiro par Go, produz o conjunto inicial e confere o manifesto e o membro antes de publicar o cron. Atualização e migrações automáticas começam desligadas. Em retomadas, o mesmo conjunto é revalidado; quando o par já está ativo, o preflight exige os mesmos pré-requisitos de custódia e política.

Esse caminho não converte uma instalação existente. Para isso, use a [adoção explícita](#adotar-a-manutenção-de-uma-instalação-existente).

### executor

O comando `executor` publica o par versionado do executor de manutenção no host sem atualizar a aplicação, sem executar migrações e sem alterar `publicacao.yml`, releases ou a agenda. O alias `manutencao` aponta para o mesmo comando. A geração da configuração em português ocorre a partir dos valores do host em `app.env`, `ops.env` e da configuração do instalador; a publicação não substitui a aplicação em execução.

As respostas de atualização podem ser informadas por `--habilitar-atualizacoes` ou `--desabilitar-atualizacoes`, `--canal-atualizacao`, `--ref-atualizacao`, `--automacao manual|preparo|completa` e `--permitir-migracoes` ou `--nao-permitir-migracoes`. As flags prevalecem sobre os campos de um arquivo indicado em `--config`. Um `instalador.json` descoberto por padrão não substitui as escolhas já publicadas nem seleciona canal `main`, tag ou imagem na primeira geração. Na primeira geração, o instalador usa somente as opções legadas de atualização em `ops.env`, inclusive o canal registrado para `ATUALIZAR_MODO=auto`, `release` se não houver registro, a imagem de `APP_IMAGEM_REPOSITORIO` ou `APP_IMAGEM` e o default; a tag inicial também pode vir do estado registrado da instalação, quando for uma release `vX.Y.Z`. `ATUALIZAR_AUTOMACAO` em `ops.env` fornece a semente de `automacao` (padrão `manual`) e o passo de ambiente preserva o valor válido existente ao regravar o arquivo; valor inválido é recusado antes de efeito. A autorização canônica de migrações pertence somente ao `ops.env` privado e é recusada no `app.env`. As escolhas alimentam o bloco `atualizacao` do par; o campo `automacao` também pode vir do par ativo e de `--automacao`, com esta precedência sobre o ambiente. Par antigo sem `automacao` continua válido como `manual`. A autorização `permitirMigracoes` é independente de `automacao`. Só o estágio `final` do agendador instala a linha de atualização automática, e apenas quando o par ativo oferece o subcomando `atualizar automatico`.

O arquivo `manutencao.json` tem as chaves descritas no [módulo de manutenção](../manutencao/README.md) e modo `0600`. São aceitos o backup em modo `compose` e os arquivos Compose internos ao checkout, na ordem de `COMPOSE_ARQUIVOS` ou das sobreposições de proxy, observabilidade, fila e logs correlacionados quando ativos. No modo `PROXY_MODO=sistema`, a conferência com `--profile '*'` admite apenas as pontes de loopback de `prometheus-ui` e `grafana-ui`, esta última com destino fixo `3000` e porta diferente de `PROXY_HOST_PORTA`; incluir `compose.logs.yml` e a sobreposição de borda em `COMPOSE_ARQUIVOS` e republicar com `--somente-config` leva a lista para `arquivosCompose`. A publicação confere projeto, serviço, banco, conta do produtor legado e o destino de backup efetivo, considerando os caminhos herdados de `APP_DIR` e `SERVIDOR_CONFIG_DIR`; os env-files consumidos precisam ser os mesmos conferidos, com a sintaxe e o modo aceitos pelo produtor legado, sem normalizar o valor literal de `APP_ENV_FILE` ou `OPS_ENV_FILE` e sem redirecionamento. O `diretorioBackup` do par precisa coincidir com esse destino; divergência é recusada, sem redirecionar o backup nem alterar permissões. A agenda `par-ativo` e o estágio `final` também exigem essa coincidência antes de gravar o cron. A conferência do alvo físico legado ocorre antes de `pull`/`run` no caminho completo, novamente antes de selecionar `atual` e antes de gravar o cron nos estágios com executor: exige a conta operacional coerente com o registro e o checkout, o daemon e o projeto do registro de identidade e as montagens do banco registradas iguais às atuais, aceitando somente a montagem residual de partida manual quando a revogação é comprovada e recusando sem prova. Divergência recusa sem mudar o destino, a posse ou a agenda anterior. Os seletores libpq no contêiner do banco não podem redirecionar a conexão legada para outro socket ou porta. O próprio binário confere o contêiner e consulta o banco sem gravar. A prévia não consulta o daemon.

O destino usa `BACKUP_BANCO_DIR` quando a variável não está vazia. Caso contrário, usa o subdiretório `banco` sob `BACKUP_DIR`. O preparo do par e a publicação da agenda de laboratório só simplificam a grafia do destino se o sistema de arquivos resolver o caminho original. A seleção do par e a guarda da trava preservam espaços que fazem parte do caminho entre aspas e recusam caminhos de backup com o componente `..`. Se for necessário derivar o destino e `BACKUP_DIR` estiver definido com valor vazio, o executor recusa a configuração em vez de escolher outro diretório.

A configuração recusa backup em modo `url`, sobreposições Compose externas ao checkout e um diretório de backup simbólico. Nomes de arquivos Compose, caminhos de identidade e de cifra, destino remoto e arquivo do `rclone` preservam espaços significativos.

Se `BACKUP_EXIGIR_REMOTO=true`, a configuração exige destino e verificação remota, sem enviar arquivos durante a preparação. O destino precisa nomear um perfil no arquivo privado do `rclone`, sem credenciais ou opções na string do remoto. O preparo não escolhe um `rclone.conf` por padrão e recusa reutilizar um arquivo que diverge do declarado no legado, salvo escolha explícita de `--config-rclone`. Sem destino remoto, o preparo não chama o `rclone`, mas confere a custódia do arquivo se ele for mantido no par. A agenda de laboratório exige que o destino e o arquivo usados pelo par coincidam com os do legado. Se o perfil é `local`, o destino agendado precisa ser absoluto. Barras repetidas e componentes `.` intermediários não contam como divergência quando a grafia original encontra o mesmo arquivo. Espaços continuam significativos, e caminhos com links simbólicos ou com `..` são recusados.

Para agendar o ramo age, declare a lista legada de destinatários. Ela precisa corresponder a `BACKUP_AGE_DESTINATARIOS_SHA256` e ter um único destinatário distinto. Para GPG, o instalador usa `BACKUP_GPG_CHAVE_PUBLICA`, confere a chave primária contra `BACKUP_GPG_FINGERPRINT` e fixa a chave de cifra selecionada no arquivo público. Mantenha o produtor anterior quando o par não puder representar a configuração.

**Build pinado.** A fonte é o módulo `manutencao/` do commit verificado do checkout operacional, extraído com Git nativo para um staging privado e montado como `/src` somente leitura sem alterar o checkout ou atualizar o índice; arquivos ignorados ou não versionados não entram no build. A autoridade do checkout é conferida antes de consultar Git, e os membros e bytes extraídos são vinculados à árvore do commit verificado: atributos locais do repositório que omitam ou alterem membros divergem e são recusados sem trocar `atual`. `--ref <SHA>` é opcional e, quando informado, precisa coincidir com o commit `HEAD` verificado, completo ou por prefixo de pelo menos sete caracteres; outra revisão exige atualizar o checkout antes de repetir. Sem a opção, usa o `HEAD` verificado do checkout, não o commit que identifica a aplicação em execução.

O Docker local usa a imagem Go pinada pelo mesmo digest do estágio `compilacao-agenda` no `Dockerfile`. Se necessário, obtém só a imagem desse digest, sem tag alternativa. O build usa o módulo extraído da revisão montado em `/src` somente leitura, saída isolada em `/saida`, sem rede e sem socket Docker dentro do contêiner. O instalador confere arquitetura ELF, SHA-256 e a revisão devolvida por `versao --json` antes de selecionar o par.

**Publicação atômica do par.** Cada versão fica em `/opt/frequenciapp-executor/versoes/<revisao>-<hash>/` com binário, configuração e manifesto. Por padrão, o estado e a trava do Go ficam em `/var/lib/frequenciapp-manutencao`, fora dos diretórios da conta de serviço. Ao reutilizar um par, o instalador preserva os caminhos publicados de estado e trava, inclusive seus espaços. Confere a custódia, retém a mesma trava por descritor, reconfere a base e não troca o par se houver pendência. Antes de mover `atual`, valida a versão candidata, inclusive uma reutilizada, por `versao`, `validar-config`, `situacao` e `backup --simular`. Não roda um backup nessa validação.

A publicação sincroniza os arquivos e diretórios e troca o seletor `atual` por `rename`. Ela preserva as versões anteriores e o cron. Se houver recusa antes do `rename`, permanece o par anterior. Se o novo seletor já estiver visível mas a sincronização falhar, a durabilidade não foi confirmada. Confira o estado apresentado e repita a mesma publicação para revalidar e sincronizar os nomes, sem regravar um par íntegro.

Com `--somente-config`, o instalador reutiliza o binário do par ativo, valida um novo `manutencao.json` com a mesma revisão e publica outra versão sem recompilar. Sem par ativo, recusa sem criar diretórios do par. A publicação exige `--sim`, inclusive com `--modo-teste`, e root fora do teste. No terminal, sem confirmação, o comando pergunta somente as escolhas ainda não informadas e mostra a prévia e o comando de confirmação. Com `--json`, `--nao-interativo` ou sem terminal não faz perguntas. `--simular` não chama Docker nem adquire a trava. O executor publicado não altera a agenda por conta própria; quando `automacao` muda, o comando emite aviso e a agenda precisa ser reconciliada pelo agendador ou pelo estágio `agendador` de `aplicar`.

Com `--migrar-configuracao`, o comando `executor` aceita, em uma adoção com par ativo, realocar `arquivoEnvCompose` e `arquivoEnvOperacao` para os novos env-files de `diretorioConfig`, além de `arquivoRclone` e `cifra.arquivoChavePublica` quando somente o caminho mudar. A chave pública GPG realocada precisa ter o mesmo conteúdo da chave anterior e o mesmo tipo e destinatário; o arquivo do rclone realocado precisa manter o mesmo conteúdo privado e o mesmo destino remoto. A flag exige `--config` de adoção e recusa qualquer mudança no `manutencao.json` em `arquivosCompose`, `diretorioCompose`, `diretorioEstado`, `caminhoTrava`, `diretorioBackup`, `montagemBackup`, `remoto`, tipo ou destinatário da cifra, `atualizacao`, projeto, serviço, banco ou contas, bem como adicionar ou remover o arquivo do rclone. A prévia mostra a nova configuração sem alterar o host. A publicação preserva o estado e a trava do Go já existentes; o `diretorioEstado` do descritor de adoção continua sendo o diretório de instalação e pode diferir do `diretorioEstado` do `manutencao.json`. Sem a flag, a divergência de env-files continua recusada. Os contêineres em execução precisam já usar os novos env-files antes da confirmação, pois a adoção compara os rótulos de arquivos de ambiente do projeto; recrie os serviços com as imagens e os volumes atuais antes de confirmar o par, sem executar migrações.

#### Adotar a manutenção de uma instalação existente

A adoção não chama `aplicar`, não recria serviços e não usa os registros da instalação padrão. O administrador fornece um arquivo `--config` absoluto, canônico, de root e modo `0600`, sem credenciais. Exemplo de descritor:

```json
{
  "adocaoManutencao": {
    "projeto": "frequencia-escola",
    "diretorioCompose": "/srv/frequencia-escola/checkout",
    "diretorioConfig": "/srv/frequencia-escola/config",
    "diretorioEstado": "/srv/frequencia-escola/estado"
  }
}
```

Use os três diretórios distintos já em uso. `diretorioConfig` contém `app.env`, `ops.env` e `identidade.json`. O ambiente declara `COMPOSE_PROJECT_NAME`, `SERVIDOR_USUARIO` e `SERVIDOR_LOCK_DIR`. Para o backup, `BACKUP_BANCO_DIR` prevalece quando declarado e é o destino efetivo dos conjuntos; com apenas `BACKUP_BANCO_DIR`, a raiz `/var/backups/frequenciapp` não é exigida nem criada. Sem os dois seletores, valem os padrões legados (`/var/backups/frequenciapp` e `/var/backups/frequenciapp/banco`); com apenas `BACKUP_DIR`, o destino é `BACKUP_DIR/banco`. `BACKUP_DIR` vazio explícito quando seria usado para derivar o destino é recusado. Sem `LOG_DIR`, o padrão é `/var/log/frequenciapp`. A conferência de sobreposição do estado e da trava do executor inclui o destino efetivo dos conjuntos, além das demais áreas legadas. Os arquivos Compose efetivos permanecem no checkout. Na publicação, o instalador confere a identidade, os arquivos efetivamente usados, o modelo de `db`, o volume, o banco e o histórico por leitura, sem corrigir divergências recriando serviços.

Para um disco dedicado, declare `montagemBackup` dentro de `adocaoManutencao`, com `diretorio` (ponto de montagem) e `uuid` (UUID daquele filesystem). O destino de backup continua vindo do ambiente. Em cada produção de backup, incluindo atualização e recuperação, o Go confere a montagem e a reserva existente de `BACKUP_ESPACO_MINIMO_MB` no mesmo filesystem antes de gravar no destino. Montagem ausente, divergente ou abaixo da reserva é recusada.

Primeiro, confira e publique somente o par, mantendo atualização e migrações automáticas desligadas:

```bash
sudo ./instalar.sh executor --config /root/frequencia-adocao.json \
  --desabilitar-atualizacoes --nao-permitir-migracoes --simular --json
sudo ./instalar.sh executor --config /root/frequencia-adocao.json \
  --desabilitar-atualizacoes --nao-permitir-migracoes --sim --json
```

O par fica em `/opt/frequenciapp-executor-<projeto>`. Revise a situação do par e preserve os backups existentes. Antes de publicar a agenda final, o checkout existente precisa já estar atualizado para a revisão atual; a adoção não altera o checkout. Desarme também os gatilhos anteriores e aguarde os trabalhos já iniciados ou delegados. A leitura dos crontabs e a aquisição das travas não substituem essa drenagem. A operação não apaga entradas legadas.

```bash
sudo ./instalar.sh agendador --config /root/frequencia-adocao.json --estagio-cron final --simular --json
sudo ./instalar.sh agendador --config /root/frequencia-adocao.json --estagio-cron final --sim --json
```

`agendador` exige o descritor e o estágio `final` explícitos. A prévia não grava a agenda nem a rotação e não atesta a drenagem dos produtores anteriores. A confirmação não executa as rotinas nem liga a atualização. Na adoção, é necessário ter `logrotate` instalado e usar `/etc/logrotate.conf` com a inclusão direta padrão de `/etc/logrotate.d`. Não altere essa configuração durante a conferência e a publicação.

O instalador consulta a configuração efetiva com o `logrotate` nativo em modo de depuração, sem usar o arquivo de estado da rotação. Ele recusa sem publicar se não puder provar a cobertura, inclusive com inclusões adicionais, filtros personalizados, `createolddir` ou padrões não suportados. Regras ignoradas pelo logrotate, como uma cópia regular `.dpkg-dist` no layout padrão, não disputam a cobertura. A ausência de `duplicate log entry` por si só não prova que um log ainda inexistente esteja livre de sobreposição.

Somente a regra legada ativa `/etc/logrotate.d/frequenciapp` que corresponde ao bloco padrão para todo o `LOG_DIR/*.log` é reaproveitada. Um bloco só para `agenda.log` não substitui essa cobertura. Havendo reaproveitamento, `/etc/logrotate.d/frequenciapp-<projeto>` recebe apenas os logs do executor que ainda precisam de regra; sem sobreposição, a regra nova também cobre `LOG_DIR/*.log`. O instalador não modifica a rotação legada nem as regras vizinhas. No layout suportado, confira com `sudo logrotate -d -s /dev/null /etc/logrotate.conf` se a configuração passa e se os padrões esperados estão ativos.

**Recuperação de publicação parcial.** A regra nova é gravada antes do cron. Em caso de erro, não suponha que o cron anterior esteja ativo nem repita a confirmação às cegas. Confira os dois destinos do projeto, `/etc/logrotate.d/frequenciapp-<projeto>` e `/etc/cron.d/frequenciapp-<projeto>`. Compare o conteúdo e a custódia com os artefatos esperados; use também `cron-anterior.txt` no diretório de estado, se existir e corresponder à troca. Mantenha suspensos os gatilhos anteriores.

- **Cron novo ausente:** se a regra nova estiver visível e for a esperada, mantenha a rotação e as agendas alheias intactas. Com os produtores drenados, repita a prévia e a confirmação com o mesmo descritor e ambiente; a confirmação reaproveita a regra idêntica. Na primeira adoção pode não haver agenda anterior nem recibo para restaurar.
- **Cron novo visível:** uma falha de sincronização pode ocorrer depois da publicação. Suspenda os disparos do projeto, inclusive retirando a agenda nova identificada da área lida pelo cron e guardando uma cópia fora dela. Aguarde os trabalhos já iniciados ou delegados antes de reconciliar ou voltar. Só republique depois de conferir o par e a rotação, resolver pendências e repetir a prévia; não presuma quiescência pela disponibilidade das travas.
- **Arquivo alheio no destino ou identidade inconclusiva:** preserve o arquivo e não o sobrescreva nem o remova para liberar o nome. Identifique os responsáveis, resolva a colisão e confirme quais disparos estão ativos antes de tentar de novo. Não suspenda a agenda de outro projeto.

Se abandonar a adoção, com os disparos do projeto suspensos e os trabalhos drenados, remova apenas a regra nova comprovadamente pertencente à tentativa. Preserve a regra legada e as vizinhas. Só rearme uma agenda anterior que realmente existia depois de comprovar que seu executável, configuração, permissões e demais pré-requisitos continuam válidos. Em dúvida, mantenha a agenda do projeto suspensa e preserve os arquivos. Ao concluir, confira que só a agenda esperada está armada. Antes de habilitar a política automática, observe um disparo pelo cron real, verifique o conjunto gerado e restaure esse mesmo conjunto em PostgreSQL descartável.

### Agendador

A etapa `agendador` roda entre `backup-inicial` e `firewall` e agenda somente em cron. Ela gera `/etc/cron.d/frequenciapp` a partir de `infra/servidor/cron/servidor.template` e instala também a rotação de logs em `/etc/logrotate.d/frequenciapp`.

**Estágio `final`.** É o estágio padrão do `aplicar` e do `agendador`; `--estagio-cron final` continua aceito para explicitar a escolha. O arquivo gerado usa o backup do executor e acrescenta a linha `atualizar automatico` como `root`, com `umask 077`, no horário de `ATUALIZAR_HORARIO` (padrão `30 4 * * *`) e log em `/var/log/frequenciapp-atualizar.log`. Quando o modo efetivo do par ativo é `completa`, o agendador acrescenta uma segunda chamada de `atualizar automatico` cerca de 40 minutos depois, com o mesmo log privado, e a remove nos modos `manual` e `preparo`. O deslocamento aceita minuto e hora únicos; virada de dia exige os campos de data `*`, e expressões não representáveis são recusadas com `E_VALIDACAO` antes de gravar, preservando a agenda anterior. O modo efetivo é lido do par ativo, não de variável lida pelo cron. A geração exige um par ativo cujo `versao --json` ofereça o subcomando `atualizar automatico` e os mesmos pré-requisitos de custódia, identidade, Compose e trava; sem isso, recusa antes de gravar. A custódia aceita os env-files e o diretório de backup da conta de serviço sem afrouxar modo, dono, links ou escrita coletiva, e funciona também com a raiz `/`; nessa raiz, `/var/log` com escrita de grupo só é aceito quando o proprietário é a autoridade e o grupo é administrativo comprovado (`root`, `adm` ou `syslog` em `/etc/group`), mantendo a recusa a escrita para outros.

Antes de qualquer etapa mutar o host, o preflight valida o estágio pedido, a política efetiva, o horário de `ATUALIZAR_HORARIO` lido somente de `ops.env`, os horários das rotinas que serão emitidas, os logs de executor e os destinos de log já existentes incompatíveis. Fora da [instalação limpa com cron final](#instalação-limpa-com-cron-final), o preflight exige o par ativo. A instalação limpa publica o par depois da saúde da pilha e exige o par para produzir e revalidar o primeiro backup Go. Quando `ambiente` será executada, os seletores efetivos definem as rotinas emitidas no preflight: uma rotina habilitada tem horário e log conferidos, e uma rotina desligada não impõe essas verificações. A primeira publicação do cron final exige `atualizacao.habilitada` falso no par ativo; uma agenda final já publicada pode ser reconferida e republicada com a política ligada. Na publicação, todos os logs de executor são reconferidos antes de escrever, inclusive o log da atualização. Recusa preserva cron, logrotate e `cron-anterior.txt`.

A etapa `ambiente` grava `MIGRAR_NA_PARTIDA=false` no `app.env`, e a etapa `compose` confere o `MIGRAR_NA_PARTIDA=false` efetivamente renderizado pelo Compose, sem overrides temporários, antes de recriar a aplicação final, inclusive quando `ops.env` sobrescreve `app.env`. O estágio não é persistido no `instalador.json`. `aplicar` e a retomada recusam `--estagio-cron par-ativo`, inclusive se o valor vier do JSON, antes das etapas que alteram a pilha.

**Estágio `par-ativo`.** A geração desse estágio é interna ao laboratório, em raiz sintética privada, sem rede externa nem socket Docker do host. A seleção `par-ativo` não é persistida, e publicar o par não troca a agenda. No laboratório, a linha de backup usa `BACKUP_HORARIO` e passa por `atual/frequenciapp-manutencao backup`, sem `--config`, como `root` interno; o log elimina a escrita por terceiros e é criado com modo `0600`. Agenda, planilhas e renovação de certificado mantêm as escolhas e os horários da massa sintética. Não há linha de atualização automática. O agendador confere custódia, hashes, revisão, alvo e ausência de pendência e exige `backup --simular` bem-sucedido antes de substituir a agenda.

O roteiro `tests/servidor/manutencao/cron-par-laboratorio.sh` consome uma agenda sintética gerada pelo agendador e observa o despacho do cron Debian em namespace descartável. O ensaio integrado `tests/servidor/manutencao/cron-par-instalador.sh` publica o par pelo instalador, gera a agenda `par-ativo` e depois `final`, dispara o cron real pela entrada `atual` e recupera o único conjunto confirmado da cópia rclone local. Esses ensaios usam PostgreSQL real separado, transporte Docker dublado em parte e não são roteiros de adoção na VPS.

Os horários vêm somente de `ops.env` quando presentes (`AGENDA_HORARIO`, `BACKUP_HORARIO`, `BACKUP_PLANILHAS_HORARIO`, `ATUALIZAR_HORARIO` e `CERTBOT_RENOVAR_HORARIO`), não da mistura com `app.env`, e têm os padrões `*/5 * * * *`, `30 2 * * *`, `0 3 * * *`, `30 4 * * *` e `15 2 * * *`; a etapa `ambiente` preserva os horários já gravados em vez de sobrescrevê-los com os padrões. Cada horário é validado campo a campo antes de publicar o arquivo de cron. As chaves `AGENDA_HABILITADA`, `BACKUP_HABILITADO` e `BACKUP_PLANILHAS_HABILITADO` desligam as linhas correspondentes. Para o backup do banco, a ausência de `BACKUP_HABILITADO` mantém o padrão ligado; um valor explícito diferente de `true` ou `false` é recusado.

Quando a execução inclui a etapa `agendador`, o preflight comprova que `setpriv` (`util-linux`) encontra Node.js 22.12 ou superior no `PATH` do cron, sem depender do runtime privado do bootstrap. Uma retomada que pula o agendador, como `--desde-etapa firewall`, não exige essa prova. Antes de publicar, o instalador repete a prova como a conta de serviço, chama o validador literal das rotinas para `app.env` e `ops.env`, sem carregá-los no shell nem mostrar valores, e confirma que os scripts são acessíveis e que os logs podem ser escritos. Os env-files devem ser arquivos regulares, não links simbólicos. `APP_ENV_FILE` e `OPS_ENV_FILE` precisam apontar para o mesmo par validado; `SERVIDOR_USUARIO`, quando definido, deve corresponder à conta agendada. Caminhos de scripts ou logs com caracteres incompatíveis com o cron são recusados. Um `ESTADO_DIR` explícito precisa ser absoluto, não vazio e sem o componente `..`; o marcador de formato inválido ou incompatível é recusado conforme o estágio.

**Cron no host.** A etapa `pacotes` instala o pacote de cron da família (`cron` ou `cronie`) quando ausente e ativa o serviço correspondente (`cron`, `crond` ou `cronie`) logo após instalar, porque toda a agenda roda em cron. O preflight exige o daemon ativo quando já está instalado e a execução inclui `agendador`. No systemd, a prova exige `MainPID` não nulo; ela recusa estados inconclusivos e mais de uma instância. No OpenRC, o serviço precisa constar como iniciado, sem aceitar uma consulta com erro. O Alpine usa o `dcron`, que não lê `/etc/cron.d` no formato com coluna de usuário; por isso o `aplicar` com gerenciador `apk` é recusado já no preflight.

O `diagnosticar` distingue as linhas em `/etc/cron.d/frequenciapp` das linhas do crontab da conta. Quando encontra linhas, registra em `cron.estadoDaemon` se o daemon está `ativo`, `inativo`, `inconclusivo` ou `ambiguo`; sem linhas, a sondagem fica como `nao_consultado`. Isso não comprova um disparo.

**Compatibilidade e retiradas.** A opção `--agendador` foi removida e produz erro de uso. O instalador não compila notificador Go nem exige o SDK Go para agendar. O instalador não para, desabilita, cancela nem remove unidades legadas do systemd; se a execução inclui o agendador e existe um fragmento legado conhecido em `/etc/systemd/system`, recusa antes de alterar a pilha. Uma migração de host antigo é feita fora do instalador. Se o cron gerenciado ainda tiver um gatilho legado, retire essa linha antes da instalação ou reaplicação, aguarde a drenagem das rotinas antigas e não conte com a leitura dos crontabs como prova de drenagem. O cron anterior diferente, quando presente, é copiado para `cron-anterior.txt` antes de ser substituído. O cron novo é publicado com escrita atômica; se a substituição falhar antes do `rename`, o cron anterior continua intacto. A retomada sincroniza novamente o diretório, mesmo quando os bytes já conferem, sem reescrever a agenda nem sua cópia.

O fuso do host é conferido com `timedatectl` e, na ausência dele, com `/etc/timezone` e `date +%Z`. Sem prova do fuso e sem `CRON_TZ`, a etapa recusa. Uma divergência em relação a `--fuso` é recusada, salvo confirmação explícita com `INSTALADOR_PERMITIR_FUSO_DIVERGENTE=1` ou com `CRON_TZ` suportado pela instância ativa e correspondente a uma zona instalada em `/usr/share/zoneinfo`. No systemd, o instalador confere `/proc/<MainPID>/exe`; aliases para o mesmo PID não contam como dois serviços. PIDs distintos ou um executável não comprovado impedem a publicação. Com OpenRC, use o fuso do daemon, pois esta etapa não usa `CRON_TZ` sem identificar a instância em execução.

#### Seleção das rotinas

As flags `--agenda-habilitada`, `--agenda-notificacoes`, `--agenda-planilhas`, `--agenda-indicadores` e `--backup-planilhas-habilitado` exigem o valor literal `true` ou `false`. As chaves JSON correspondentes são `agendaHabilitada`, `agendaNotificacoes`, `agendaPlanilhas`, `agendaIndicadores` e `backupPlanilhasHabilitado`, e aceitam booleanos ou essas duas strings. As escolhas explícitas ficam em `instalador.json` e aparecem em `etapas[].detalhes.rotinas` no plano.

A flag prevalece sobre o JSON. Sem escolha explícita, um `false` em qualquer um dos arquivos `app.env` e `ops.env` prevalece sobre um `true` no outro. O instalador reconcilia os seletores de notificações, planilhas e indicadores nos dois arquivos. A agenda geral e o backup das planilhas são controlados em `ops.env`. São aceitas atribuições literais com `export` opcional e aspas simples ou duplas; valor inválido ou seletor repetido no mesmo arquivo é recusado antes de adquirir a trava ou alterar arquivos. O arquivo indicado por `--arquivo-google` não pode sobrepor esses cinco controles.

Na instalação nova, a agenda geral e seus três seletores mantêm o padrão `true`. O backup de planilhas tem padrão `false`, independentemente de `--destino`, que configura o backup do banco. Em retomada direta, a ausência de `BACKUP_PLANILHAS_HABILITADO=true` não gera a linha, e `false` em qualquer env-file prevalece. Habilitar o backup de planilhas exige escolha separada e a configuração própria descrita em [backup-servidor.md](backup-servidor.md). Desligar a agenda geral impede seu agendamento, mas não revoga a autorização de chamadas manuais das rotas.

Exemplo de instalação sem rotina automática de planilhas:

```bash
sudo ./instalar.sh aplicar --config /root/instalador.json \
  --agenda-planilhas false \
  --backup-planilhas-habilitado false \
  --sim
```

No perfil simples, a retomada com escolhas explícitas precisa incluir a etapa `ambiente`. O `--desde-etapa` posterior ao ambiente não pode descartar silenciosamente essas escolhas. Uma retomada que pule a reconciliação de ambientes conflitantes é recusada.

### Observabilidade

A etapa `ambiente` gera `METRICAS_TOKEN` no `app.env` quando o valor está ausente ou inválido e preserva o token existente nas execuções seguintes. O token aceita de 32 a 200 caracteres entre letras, números, hífen e sublinhado, é segredo e não aparece em JSON, log ou mensagem. Sem o token, `/api/metricas` responde 404.

Em `ops.env`, `OBSERVABILIDADE_HABILITADA` controla a coleta e `PROMETHEUS_PORTA` define a porta do painel. A instalação nova grava `OBSERVABILIDADE_HABILITADA=true`; a instalação existente sem a variável permanece desligada. A flag controla a inclusão de `compose.observabilidade.yml` na lista Compose, e `PROMETHEUS_PORTA` tem padrão `9090`.

Uma instalação existente pode ativar a coleta depois, com decisão explícita, conforme [observabilidade.md](observabilidade.md#instalação-existente). A mudança altera o ambiente e a lista Compose.

Os arquivos versionados de observabilidade montados nos contêineres sem privilégio precisam ser legíveis por outros usuários do host. Configurações e regras usam modo `0644`, entrypoints executáveis usam `0755` e diretórios usam `0755`. O instalador confere essa leitura antes de publicar o executor e antes da etapa `compose`, incluindo os overrides indicados por `PROMETHEUS_CONFIG` e `BLACKBOX_CONFIG_DIR`, e recusa arquivo ausente, link simbólico ou modo sem leitura para outros. Os arquivos do Alertmanager só são exigidos quando `COMPOSE_PROFILES` inclui `alertas` ou `*`, pois o serviço depende do perfil `alertas` e não é montado no caminho padrão; sem o perfil, permissões restritivas nesses arquivos não bloqueiam a prévia nem a subida. A etapa `fonte` mantém a normalização do checkout em instalações criadas pelo instalador. Numa instalação adotada, ajuste somente os arquivos versionados de `infra/observabilidade` necessários, sem usar `chmod -R` no checkout quando houver configuração privada no diretório e sem ampliar permissões de segredos. Não inicie o Prometheus ou o blackbox como root para contornar a verificação.

### situacao

O `situacao` é somente leitura. Ele mostra containers, saúde, versão instalada, canal, tag, commit, imagem, digest, último backup registrado, agenda, espaço em disco e o estado do executor Go quando houver.

O comando retorna 0 quando consegue produzir o relatório, mesmo que a instalação esteja degradada. O campo `ok` indica a saúde. A impossibilidade de consultar o Docker ou o estado produz `E_DOCKER` ou `E_VALIDACAO`.

### diagnosticar

O `diagnosticar` verifica dependências, portas 80 e 443, DNS, TLS, banco, migrações, saúde, backup, permissões, relógio, fuso, firewall, SELinux, AppArmor e agenda. Cada achado traz comando, código, dica e documentação.

O comando não altera o sistema. Avisos mantêm a saída 0. Falha crítica produz o código específico e a saída correspondente. É o comando indicado para suporte e para agentes de IA antes de uma atualização.

### atualizar

O comando `atualizar` do instalador foi retirado. A atualização da aplicação e do banco pertence à CLI `frequenciapp-manutencao` do par ativo, com plano, preparo da imagem, qualificação de migrações, aplicação, modo automático e conciliação. O canal `release` exige uma tag estável `vX.Y.Z`; o canal `main` exige `--permitir-instavel` no plano de instalação e autorização explícita no par. A linha de cron `atualizar automatico` é gerada pelo estágio final e começa desligada na configuração do par.

### backup

O comando `backup` do instalador foi retirado. Na instalação padrão, o backup agendado usa `frequenciapp-manutencao backup` pelo binário do par ativo; as leituras usam `situacao --json` e `verificar --conjunto NOME --json`. Para conjuntos atuais, consulte [backup-servidor.md](backup-servidor.md) e [manutencao/README.md](../manutencao/README.md). Conjuntos históricos do antigo produtor Bash seguem o procedimento manual de [restauracao-legado.md](restauracao-legado.md), sem scripts de execução no repositório.

### restaurar

O comando `restaurar` do instalador foi retirado. A CLI `frequenciapp-manutencao restaurar` restaura apenas em banco scratch novo com papel dedicado, sem alterar o banco vivo; a promoção manual está no [runbook de restauração em produção](../manutencao/README.md#restaurar-em-produção-manual). Para um conjunto histórico, siga [restauracao-legado.md](restauracao-legado.md).

### desinstalar

O `desinstalar` remove containers, redes, units, timers e linhas de cron criadas pelo instalador. Dados são preservados por padrão: volumes do banco, `/var/lib/frequenciapp`, `/var/backups/frequenciapp`, `/etc/frequenciapp` e os backups remotos.

A remoção de dados exige `--remover-dados` e `--sim`. Essa combinação é irreversível: remove os volumes do banco, `/var/lib/frequenciapp`, `/var/backups/frequenciapp` e `/etc/frequenciapp`, mas não remove backups remotos nem apaga a chave privada que estiver fora do servidor. O comando não desinstala Docker nem remove pacotes do sistema, para não afetar outras aplicações. O firewall não é alterado pelo `desinstalar`; as regras abertas pelo instalador devem ser revistas pelo operador.

### canal

O comando `canal` do instalador foi retirado. A escolha de canal faz parte da configuração `instalador.json` e do `manutencao.json` do par ativo, descrita em [Canal release e main](#canal-release-e-main).

### versao

O `versao` mostra a versão do instalador, a versão do projeto, o schema do estado, o canal, a tag, o commit, a imagem e o digest. Com `--json`, a saída segue o contrato JSON com detecção básica de `/etc/os-release` e sem verificações de rede, Docker ou backup.

### esquema

O `esquema` escreve no stdout o JSON Schema da saída do instalador, em draft 2020-12. O schema é estático, tem `additionalProperties: false` e descreve todos os campos deste documento. O comando não altera o host.

## Flags

As flags de domínio são em português. As flags universais têm alias em inglês. `--json`, `--tag`, `--config` e `--ref` permanecem técnicos. `--image` e `--image-digest` permanecem técnicos e são aceitos ao lado de `--imagem` e `--imagem-digest`.

| Grupo           | Flags                                                                                                                                                                                         | Uso                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Ajuda e versão  | `--ajuda`, `-h`, `--versao`                                                                                                                                                                   | Ajuda e versão do instalador                                       |
| Perfil e origem | `--perfil`, `--canal`, `--tag`, `--ref`, `--diretorio-fonte`, `--imagem`, `--imagem-digest`                                                                                                   | Perfil, canal, tag, commit, fonte e imagem                         |
| Proxy e TLS     | `--proxy`, `--proxy-modo`, `--proxy-host-porta`, `--tls`, `--dominio`, `--email-acme`, `--acme-staging`                                                                                       | Caddy ou Nginx, modo de execução e TLS                             |
| Contas e Google | `--email-admin`, `--arquivo-senha-admin`, `--email-coordenacao`, `--arquivo-senha-coordenacao`, `--arquivo-google`, `--pular-contas`, `--seed`                                                | Contas iniciais e credencial do Google                             |
| Backup          | `--criptografia`, `--destinatario-gpg`, `--destinatarios-age`, `--config-rclone`, `--destino`                                                                                                 | Cifra e transporte do backup do banco                              |
| Agendador       | `--fuso`, `--estagio-cron final` ou `--estagio-cron par-ativo`, `--agenda-habilitada`, `--agenda-notificacoes`, `--agenda-planilhas`, `--agenda-indicadores`, `--backup-planilhas-habilitado` | Rotinas, cron e fuso                                               |
| Rede            | `--firewall`, `--porta-ssh`, `--porta-http`, `--porta-https`                                                                                                                                  | Firewall e portas públicas                                         |
| Saída           | `--json`, `--relatorio`, `--arquivo-log`, `--sem-cor`, `--silencioso`, `--verboso`                                                                                                            | Formato, relatório, log e verbosidade                              |
| Execução        | `--nao-interativo`, `--sim`, `--forcar`, `--retomar`, `--desde-etapa`, `--tempo-limite`, `--config`, `--salvar-config [arquivo]`                                                              | Confirmação, retomada, tempo e configuração                        |
| Teste           | `--autoteste`, `--nao-iniciar`, `--pular-saude`, `--modo-teste`                                                                                                                               | Validação isolada e execução sem subir a pilha                     |
| Executor        | `--somente-config`, `--migrar-configuracao`, `--habilitar-atualizacoes`, `--desabilitar-atualizacoes`, `--canal-atualizacao`, `--ref-atualizacao`, `--automacao`, `--nao-permitir-migracoes`  | Par versionado, política e migração de caminhos, sem trocar o cron |
| Canal e risco   | `--permitir-instavel`, `--permitir-migracoes`                                                                                                                                                 | Uso consciente de `main` e migração                                |
| Pacotes         | `--forcar-pacotes`                                                                                                                                                                            | Reinstalação explícita de pacote                                   |
| Desinstalação   | `--remover-dados`                                                                                                                                                                             | Remoção irreversível de dados                                      |
| Compatibilidade | `--planejar`, `--aplicar`, `--simular`, `--sem-firewall`                                                                                                                                      | Subcomando alternativo, simulação e firewall desligado             |

Valores aceitos: `--perfil` aceita somente `simples`; `--canal` aceita `release` ou `main`; `--proxy` aceita `caddy` ou `nginx`; `--proxy-modo` aceita `container` ou `sistema`; `--tls` aceita `acme` ou `interno`; `--automacao` aceita `manual`, `preparo` ou `completa`; `--criptografia` aceita `gpg` ou `age`; `--firewall` aceita `auto`, `sim` ou `nao`, com padrão `nao`. O `--sem-firewall` equivale a `--firewall nao`. O `--dominio` é obrigatório nos dois modos de TLS e o `--email-acme` é obrigatório no modo `acme`. O `--pular-contas` deixa a criação das contas para o operador. O `--seed` cria massa sintética e não deve ser usado em produção. O `--acme-staging` usa a autoridade de teste.

Padrões: perfil `simples`, canal `release`, canal de atualização `release`, proxy `caddy`, TLS `acme`, atualização agendada desabilitada, criptografia `gpg`, firewall `nao`, fuso `America/Fortaleza`, porta SSH 22, portas HTTP e HTTPS 80 e 443. O `--canal-atualizacao main` exige `--permitir-instavel`. `aplicar` e `agendador` usam o estágio `final` por padrão; `par-ativo` continua restrito ao laboratório. O `--somente-config` é aceito pelo comando `executor`. O `--migrar-configuracao` é aceito somente pelo `executor` com `--config` de adoção e par ativo.

### HTTPS público por IPv4

O `--dominio` também aceita o IPv4 público do servidor com `--proxy caddy --tls acme`. Não é necessário criar um domínio DNS para esse caminho. Os demais requisitos de conta, backup e canal continuam obrigatórios; substituir apenas o endereço nos exemplos completos de instalação.

Para IPv4, o instalador seleciona `infra/servidor/Caddyfile.ipv4` e grava essa escolha em `CADDYFILE` no `ops.env`. O arquivo configura um emissor ACME explícito com o perfil `shortlived` e `default_sni` para clientes que se conectam sem enviar SNI. A seleção é refeita a partir da configuração do instalador nas repetições e retomadas, sem editar o checkout manualmente. Domínios DNS continuam usando `infra/servidor/Caddyfile`; TLS interno continua usando `infra/servidor/Caddyfile.interno`.

Uma pilha saudável não dispensa a conferência da configuração em uso. O instalador compara o hash do serviço Compose desejado com o label do proxy existente. Se houver divergência, reconcilia somente o proxy, sem recriar a aplicação ou o banco, e confere o resultado. A retomada também faz essa comparação quando o ambiente já foi persistido e a etapa Compose ficou pendente. Com `--nao-iniciar`, a configuração é validada sem reconciliar os contêineres. O hash cobre os campos do serviço, não o conteúdo de um arquivo editado manualmente no mesmo caminho.

O IPv4 precisa ser público e acessível nas portas 80 e 443, e a autoridade ACME precisa oferecer certificados para IP com o perfil escolhido. O `--acme-staging` mantém o perfil, mas usa a autoridade de teste, cuja cadeia não tem confiança pública. O fluxo IPv4 com Nginx e TLS ACME não é oferecido pelo instalador e é recusado antes das etapas com efeitos, sem trocar silenciosamente para TLS interno.

O Caddy mantém os certificados em seu volume persistente e gerencia a renovação. Conferir o HTTPS pelo endereço público, sem `-k`, e também o atendimento sem SNI. A saúde HTTP interna da aplicação e os testes isolados de configuração não comprovam emissão, confiança externa ou renovação de certificado público. A preparação manual equivalente está em [Auto-hospedagem](auto-hospedagem.md#subir-com-caddy).

### Aliases

| Português          | Inglês              | Observação                                       |
| ------------------ | ------------------- | ------------------------------------------------ |
| `--ajuda`, `-h`    | `--help`            | Ajuda e exemplos                                 |
| `--versao`         | `--version`         | Versão do instalador e do projeto                |
| `--simular`        | `--dry-run`         | Não altera o host; equivale ao plano de execução |
| `--sim`            | `--yes`             | Confirma ações destrutivas                       |
| `--perfil`         | `--profile`         | Perfil de instalação                             |
| `--canal`          | `--channel`         | Canal de atualização                             |
| `--relatorio`      | `--report`          | Relatório legível ou JSON                        |
| `--nao-interativo` | `--non-interactive` | Falha em vez de perguntar                        |
| `--imagem`         | `--image`           | Imagem da aplicação                              |
| `--imagem-digest`  | `--image-digest`    | Digest imutável da imagem                        |

`--json`, `--tag`, `--config`, `--ref` e `--arquivo` são técnicos e não têm alias.

### Regras de precedência

1. Flags de linha de comando prevalecem sobre o arquivo de configuração.
2. O arquivo de configuração prevalece sobre os padrões do perfil.
3. A mesma flag repetida com o mesmo valor é idempotente. Valores diferentes produzem `E_USO`.
4. Flags de segredo aceitam apenas caminho de arquivo ou entrada padrão. Valor de segredo em `argv` é recusado.
5. `--json` desliga cor, barra de progresso e perguntas. Não implica `--sim`.
6. `--nao-interativo` sem `--sim` falha antes de ação destrutiva.
7. `--simular` e `--planejar` nunca executam ação que altere o host.
8. `--forcar` não substitui `--sim` e não ignora estado incerto, política de canal ou hash divergente.

### Arquivo de configuração

O `--config` aponta para um JSON com as chaves longas em camelCase. O padrão é `/etc/frequenciapp/instalador.json`, lido quando existe. O `--salvar-config [arquivo]` grava a configuração efetiva com modo 600, sem segredos, e só sobrescreve com `--forcar`. O diretório pai precisa existir; o `planejar` não cria `/etc/frequenciapp`. O `aplicar` grava uma cópia da configuração efetiva em `/etc/frequenciapp/instalador.json` depois de criar os diretórios de operação.

`--salvar-config`, `--relatorio` e `--arquivo-log` não podem apontar para o mesmo arquivo, para entradas explícitas nem para recursos gerenciados, incluindo o ambiente do backup legado e os caminhos efetivos do par ativo. O instalador valida todos esses destinos antes da operação, novamente antes de gravar qualquer saída, e vincula a gravação ao diretório pai validado. Uma recusa de destino não inicia a operação nem grava saída parcial. `--forcar` não libera colisões com `--config` explícito. `--salvar-config` ainda pode atualizar o arquivo padrão lido implicitamente.

```json
{
  "perfil": "simples",
  "canal": "release",
  "tag": "v1.0.0",
  "dominio": "frequencia.exemplo.br",
  "emailAcme": "administracao@escola.exemplo.br",
  "proxy": "caddy",
  "tls": "acme",
  "criptografia": "gpg"
}
```

Chaves desconhecidas produzem `E_USO`. O arquivo não aceita senha, token, chave privada nem URL com credencial: esses valores ficam nos arquivos indicados pelas flags `--arquivo-senha-*` e `--config-rclone`.

## Contrato JSON

Com `--json`, o stdout contém um único documento JSON, sem texto de progresso. O stderr recebe diagnóstico, avisos e progresso. O `--silencioso` reduz o stderr a erros. O `--relatorio` grava uma cópia legível ou JSON, conforme a extensão, com modo 600.

### Chaves de topo

| Chave         | Tipo             | Uso                                                                    |
| ------------- | ---------------- | ---------------------------------------------------------------------- |
| `schema`      | string           | Identificador do contrato, `frequenciapp.instalador/1`                 |
| `comando`     | string           | Comando executado pelo instalador                                      |
| `ok`          | boolean          | `true` quando não há erro bloqueante                                   |
| `codigo`      | string ou null   | Primeiro código `E_*` que interrompeu a execução                       |
| `dry_run`     | boolean          | `true` em `planejar`, `--simular` ou `--dry-run`; `false` nos demais   |
| `distro`      | string           | `ID` de `/etc/os-release`                                              |
| `versao`      | objeto           | Versão do instalador e do projeto                                      |
| `codename`    | string           | `VERSION_CODENAME` ou vazio                                            |
| `familia`     | string           | `debian`, `rhel`, `fedora`, `arch`, `suse`, `alpine` ou `desconhecida` |
| `tier`        | inteiro          | 1, 2 ou 3                                                              |
| `arquitetura` | string           | `amd64`, `arm64`, `i386` ou o valor detectado                          |
| `gerenciador` | string           | `apt`, `dnf`, `pacman`, `zypper` ou `apk`                              |
| `iniciador`   | string           | `systemd`, `openrc` ou `desconhecido`                                  |
| `firewall`    | string           | `ufw`, `firewalld`, `nft` ou `nenhum`                                  |
| `selinux`     | string           | `enforcing`, `permissive`, `disabled` ou `ausente`                     |
| `apparmor`    | string           | `enforcing`, `complain`, `disabled` ou `ausente`                       |
| `canal`       | string           | `release` ou `main`                                                    |
| `perfil`      | string           | `simples`                                                              |
| `tag`         | string           | Tag estável ou vazio no canal `main`                                   |
| `commit`      | string           | SHA completo do commit implantado                                      |
| `imagem`      | string           | Referência da imagem, sem tag implícita                                |
| `digest`      | string           | `sha256:` com 64 hexadecimais                                          |
| `etapas`      | array            | Etapas executadas ou planejadas                                        |
| `avisos`      | array            | Avisos não bloqueantes                                                 |
| `erros`       | array            | Erros com código, dica e documentação                                  |
| `proximos`    | array de strings | Comandos sugeridos e seguros para o próximo passo                      |
| `relatorio`   | string ou null   | Caminho do relatório gravado                                           |

`versao` tem as chaves `instalador` e `projeto`, ambas strings. `comando` aceita `planejar`, `aplicar`, `situacao`, `diagnosticar`, `desinstalar`, `executor`, `agendador`, `versao` e `esquema`.

### Etapas

Cada item de `etapas` tem as chaves abaixo. A ordem reflete a execução e os identificadores são estáveis.

| Chave      | Tipo           | Uso                                                                      |
| ---------- | -------------- | ------------------------------------------------------------------------ |
| `id`       | string         | Identificador da etapa, como `preflight` ou `migracoes`                  |
| `estado`   | string         | `pendente`, `executando`, `concluida`, `pulada`, `falhou` ou `bloqueada` |
| `inicio`   | string ou null | Início em ISO 8601 UTC                                                   |
| `fim`      | string ou null | Fim em ISO 8601 UTC                                                      |
| `codigo`   | string ou null | Código `E_*` da falha da etapa                                           |
| `acoes`    | array          | Ações previstas ou executadas                                            |
| `avisos`   | array          | Avisos da etapa                                                          |
| `detalhes` | objeto         | Dados estruturados da etapa, sempre redigidos                            |

Cada ação tem `descricao`, `comando` e `altera`. `descricao` é uma frase curta em português. `comando` é uma string ou null com o comando equivalente, já redigido. `altera` é booleano e indica se a ação modifica o host.

O schema fixa `additionalProperties: false` nos objetos do contrato. A exceção é `detalhes`, o único objeto aberto, reservado a dados estruturados da etapa.

### Erros e avisos

Cada erro tem `codigo`, `mensagem`, `dica`, `comando` e `documentacao`. `comando` é uma sugestão segura e pode ser null. `documentacao` é um caminho relativo ou uma âncora deste documento. Nenhum erro expõe stack trace, SQL, caminho interno de biblioteca ou termo técnico sem tradução.

Cada aviso tem `codigo` opcional, `mensagem` e `documentacao`. Códigos `A_*` são informativos e podem ser acrescentados sem quebra de contrato. Códigos `E_*` são estáveis.

### Exemplo

```json
{
  "schema": "frequenciapp.instalador/1",
  "comando": "planejar",
  "ok": true,
  "codigo": null,
  "dry_run": true,
  "distro": "ubuntu",
  "versao": {
    "instalador": "1.0.0",
    "projeto": "1.0.0"
  },
  "codename": "resolute",
  "familia": "debian",
  "tier": 1,
  "arquitetura": "amd64",
  "gerenciador": "apt",
  "iniciador": "systemd",
  "firewall": "ufw",
  "selinux": "ausente",
  "apparmor": "enforcing",
  "canal": "release",
  "perfil": "simples",
  "tag": "v1.0.0",
  "commit": "0000000000000000000000000000000000000000",
  "imagem": "ghcr.io/eemtijca/frequenciapp",
  "digest": "sha256:0000000000000000000000000000000000000000000000000000000000000000",
  "etapas": [
    {
      "id": "preflight",
      "estado": "concluida",
      "inicio": "2026-11-11T12:00:00Z",
      "fim": "2026-11-11T12:00:03Z",
      "codigo": null,
      "acoes": [
        {
          "descricao": "Confere distro, arquitetura e dependências",
          "comando": null,
          "altera": false
        }
      ],
      "avisos": [],
      "detalhes": {}
    }
  ],
  "avisos": [],
  "erros": [],
  "proximos": ["sudo ./instalar.sh aplicar --config /etc/frequenciapp/instalador.json --sim"],
  "relatorio": null
}
```

## Códigos de erro

Os códigos `E_*` são estáveis e aparecem em `codigo`, em `erros` e no relatório. A mensagem pode mudar, mas o código e o significado não.

| Código        | Uso                                                            | Saída padrão |
| ------------- | -------------------------------------------------------------- | ------------ |
| `E_USO`       | Flag ausente, conflito ou valor inválido                       | 2            |
| `E_DISTRO`    | Distro ou arquitetura não suportada                            | 3            |
| `E_PACOTE`    | Falha de pacote ou gerenciador                                 | 8            |
| `E_DOCKER`    | Docker ausente, parado ou sem permissão                        | 8 ou 5       |
| `E_COMPOSE`   | Compose ausente ou abaixo da versão mínima                     | 8            |
| `E_REDE`      | DNS, download, proxy ou porta                                  | 6            |
| `E_VALIDACAO` | Pré-requisito, disco, memória, relógio, estado ou configuração | 4 ou 7       |
| `E_SAUDE`     | Aplicação, migração ou health check                            | 9            |
| `E_BACKUP`    | Backup, recibo ou conferência do primeiro conjunto             | 10           |
| `E_CANAL`     | Canal, tag ou referência incompatível                          | 78           |

A saída 4 é usada quando a falha é um pré-requisito do host detectado no `preflight`. A saída 7 é usada quando a falha é de configuração, estado ou validação. A saída 5 é usada quando `E_DOCKER` ou `E_VALIDACAO` decorre de permissão. A saída 78 é bloqueio de política, como `main` sem `--permitir-instavel`.

## Códigos de saída

| Saída | Significado                                      |
| ----- | ------------------------------------------------ |
| 0     | Sucesso, inclusive segunda execução sem mudanças |
| 1     | Falha interna não classificada                   |
| 2     | Uso incorreto                                    |
| 3     | Distro ou arquitetura não suportada              |
| 4     | Pré-requisito ausente                            |
| 5     | Permissão negada                                 |
| 6     | Rede, DNS, proxy ou porta                        |
| 7     | Validação de configuração ou estado              |
| 8     | Pacotes, Docker ou Compose                       |
| 9     | Aplicação, migração ou saúde                     |
| 10    | Backup ou restauração                            |
| 78    | Bloqueio de política                             |
| 130   | Interrupção por SIGINT                           |
| 143   | Interrupção por SIGTERM                          |

A saída 130 ou 143 preserva o estado da etapa em andamento. A próxima execução com `--retomar` continua do ponto seguro. Um sinal não converte falha de validação em sucesso.

## Canal release e main

O canal `release` é o padrão de produção. Ele usa tag estável no formato `vX.Y.Z`, imagem publicada no GHCR e o canal correspondente no par ativo. O canal `main` é explícito, exige `--permitir-instavel` e é marcado como instável em `situacao` e `diagnosticar`. No canal `release`, `--tag` é obrigatório para aplicar; o planejamento sem tag registra aviso. No canal `main`, `--ref` aponta para branch ou commit, com padrão `main`, e `--tag` fica vazio.

O estado grava `canal`, `tag`, `commit`, `imagem`, `digest`, `migradorSha256`, `instaladoEm` e `atualizadoEm`. O `migradorSha256` permanece no estado como compatibilidade de leitura. O comando `canal` foi retirado do instalador: o canal da instalação vem do plano e de `instalador.json`, e o canal de atualização e a política do executor vivem no `manutencao.json` do par ativo. A troca efetiva de versão usa a CLI `frequenciapp-manutencao`.

## Auditoria de pacotes

O `planejar` usa a detecção e a auditoria de pacotes para montar as etapas `preflight`, `pacotes` e `docker`. O `diagnosticar` verifica, sem alterar:

- `bash`, `curl`, `ca-certificates`, `git`, `jq`, `openssl`, `gpg`, `age`, `rclone`, `tar`, `gzip`, `flock` e `sha256sum`;
- `docker`, `docker info`, `docker compose version`, serviço `docker` e grupo `docker`;
- `systemctl`, `timedatectl` e `journalctl`;
- `ufw`, `firewall-cmd`, `nft`, SELinux e AppArmor;
- portas 80 e 443, DNS, relógio, disco, memória e fuso;
- instalação existente, `instalacao.json`, containers, volumes e `rclone.conf`;
- permissões de `app.env`, `ops.env` e arquivos de conta.

O plano mostra uma tabela estável:

```text
pacote       presente  versao    acao
docker       sim       29.8.2    nenhuma
compose      sim       5.6.0     nenhuma
jq           nao                 instalar
age          nao                 instalar
rclone       sim       1.72.0    nenhuma
```

A verificação usa `command -v`, `dpkg -s`, `rpm -q`, `pacman -Q`, `zypper se -i` e `apk info -e`. O `aplicar` instala apenas o que falta ou está abaixo da versão mínima. Não faz upgrade geral. O `--forcar-pacotes` existe somente para reinstalação explícita e registra a decisão no relatório e no log.

Docker instalado e suficiente não é reinstalado. O Compose precisa ser 2.24 ou superior. Se o pacote da distro for usado como fallback, o instalador exige `docker compose` 2.24 ou superior e valida o comando antes de seguir.

## Estado, idempotência e retomada

### Estado durável

O estado fica em `/var/lib/frequenciapp/instalacao.json`, modo 600, sem segredos. A escrita é atômica: arquivo temporário no mesmo diretório, `fsync`, `rename` e conferência de proprietário e modo.

```json
{
  "schema": "frequenciapp.instalacao/1",
  "instaladoEm": "2026-11-11T12:00:00Z",
  "atualizadoEm": "2026-11-11T12:10:00Z",
  "perfil": "simples",
  "canal": "release",
  "tag": "v1.0.0",
  "commit": "0000000000000000000000000000000000000000",
  "imagem": "ghcr.io/eemtijca/frequenciapp",
  "digest": "sha256:0000000000000000000000000000000000000000000000000000000000000000",
  "migradorSha256": "0000000000000000000000000000000000000000000000000000000000000000",
  "etapas": [],
  "backup": {
    "ultimoRecibo": null,
    "verificadoEm": null
  },
  "origem": {
    "repositorio": "https://github.com/eemtijca/frequenciapp",
    "diretorioFonte": "/opt/frequenciapp"
  }
}
```

O estado não guarda senha, token, chave, URL com credencial nem conteúdo de `app.env` ou `ops.env`. O campo `schema` identifica a versão do formato do próprio estado; a compatibilidade do banco é conferida pelo histórico de migrações e por `migradorSha256`. O campo legado `controlador` é aceito na leitura e descartado, sem ser regravado. O último backup atual do executor é registrado no manifesto local e em `backup-inicial.json`; o ponteiro histórico `/var/lib/frequenciapp/ultimo-backup.json` continua legível para conjuntos antigos.

### Idempotência

A segunda execução do mesmo plano termina com `sem mudanças`, `ok: true` e saída 0. O instalador não reinstala pacote presente, não recria usuário, não sobrescreve arquivo de ambiente igual, não recria container saudável e não reaplica migração concluída.

Se houver divergência, o plano mostra a diferença e o `aplicar` corrige apenas o necessário. O `--forcar-pacotes` é a única exceção para reinstalação de pacote. O `--forcar` por etapa não altera a regra de idempotência das etapas não selecionadas.

### Retomada

O estado registra a etapa em execução, o horário de início, o código da falha e as ações concluídas. As formas de retomada são:

```text
instalar.sh aplicar --retomar
instalar.sh aplicar --desde-etapa migracoes
instalar.sh aplicar --retomar --desde-etapa saude
```

O `--retomar` continua da primeira etapa não concluída. O `--desde-etapa` começa na etapa indicada e revalida as anteriores sem executá-las. O `--forcar` repete a etapa selecionada ou todas as etapas a partir dela.

O estágio do cron padrão é `final` e não exige repetir `--estagio-cron final` no `aplicar` nem na retomada. A flag `--estagio-cron` continua aceita, e `par-ativo` é restrito ao laboratório e recusado no `aplicar` e na retomada. A retomada com `--desde-etapa` começa na etapa indicada e valida as anteriores; uma retomada com estado instalado pode usar `--nao-iniciar` e `--pular-saude` conforme a etapa, mas a instalação limpa final continua recusando essas opções. Quando todas as etapas já constam como concluídas, a reaplicação apenas revalida o que foi pedido.

Estado corrompido, etapa desconhecida ou estado de instalação divergente produzem `E_VALIDACAO`. O `--forcar` não transforma estado incerto em estado válido. A correção exige inspeção manual, restauração do estado a partir do backup ou nova instalação em diretório limpo.

### Trava

A trava dos comandos do instalador usa `flock` exclusivo e fica em `/run/frequenciapp-instalador/instalador.lock`, modo `0600`, em diretório `0700` da conta que executa o instalador. A CLI mantém a trava durante a operação e espera até 30 segundos. O diretório é criado com modo `0700` quando ausente; se existir, precisa ser diretório canônico, privado e da conta esperada, e o arquivo precisa ser regular, exclusivo, com modo `0600`, sem links simbólicos. O instalador recusa metadados incompatíveis sem corrigir posse ou modo de travas existentes. Use a mesma revisão do instalador para todos os comandos e não execute a versão anterior em paralelo com a nova. A troca de caminho não move nem remove o arquivo antigo.

As rotinas legadas continuam usando `SERVIDOR_LOCK_DIR`, da conta de serviço. Na instalação nova, quando `/var/lock` é o alias simbólico usual para `/run/lock`, o valor inicial é `/run/lock/frequenciapp`; sem esse alias, usa `/var/lock/frequenciapp`. Um caminho personalizado em `ops.env` deve estar previamente provisionado com modo `0700` e pertencer à conta das rotinas. O instalador não altera a posse, o modo ou o inode de diretórios e travas legítimas, recusa metadados incompatíveis antes de mutar, e não aceita sobreposição com as árvores de instalação e manutenção, com os caminhos efetivos de ambiente e com o `caminhoTrava` do par ativo, ainda que o pai da trava Go fique fora de `diretorioEstado`. O executor Go tem sua própria trava no diretório de estado persistente. Não há migração automática de nenhuma dessas travas.

A trava é local ao host. Ela serializa as operações de escrita de `aplicar`, `executor` (e seu alias `manutencao`), `agendador` e `desinstalar`. `INSTALADOR_LOCK_DIR` só seleciona a trava em raízes sintéticas de teste, fora das árvores operacionais. Na raiz `/`, o caminho do instalador é fixo. As prévias não adquirem a trava para executar comandos de manutenção.

`planejar --salvar-config` usa a mesma trava na gravação, sob a raiz efetiva de teste quando aplicável. Nos comandos de mutação, os filhos locais herdam o descritor da trava e a conservam até terminar, inclusive se a CLI morrer antes deles. O fim do cliente local não confirma o fim de uma ação já entregue ao Docker ou a outro daemon. Antes de repetir uma operação interrompida, confira o estado observado no destino.

### Retentativas e tempo limite

Rede, gerenciador de pacotes e saúde têm retentativa com espera exponencial. O padrão é de três tentativas para rede e pacotes, com espera de 5, 15 e 45 segundos. A saúde é consultada a cada 5 segundos até o limite da etapa.

Validação, uso incorreto, política, segredo ausente e checksum divergente não são repetidos. Uma retentativa não apaga o estado da tentativa anterior.

O `--tempo-limite` aceita segundos ou sufixos `s`, `m` e `h`. O padrão global é 7200 segundos e cada etapa tem o limite da tabela de `aplicar`. O menor valor entre o limite global e o limite da etapa prevalece. O estouro produz `E_VALIDACAO`, preserva o estado e encerra o grupo de processos da etapa.

### Redação de segredos

O instalador redige antes de gravar ou imprimir:

- valores de `AUTH_SECRET`, `CRON_SECRET`, `POSTGRES_PASSWORD` e variáveis com `SENHA`, `SECRET`, `TOKEN` ou `KEY` no nome;
- usuário e senha embutidos em `DATABASE_URL`, `DIRECT_URL` e `BACKUP_DATABASE_URL`;
- cabeçalhos `Authorization` e `Cookie`;
- conteúdo de `rclone.conf` e chaves GPG e age;
- arquivos de senha de administração e coordenação.

O marcador é `[REDIGIDO]`. Nenhum processo filho recebe segredo em `argv`. A redação cobre stdout, stderr, `--json`, `--relatorio`, `--arquivo-log`, estado e nome de etapa. O log padrão é `/var/log/frequenciapp/instalador.log`, modo 600, para comandos que alteram o sistema. `planejar`, `situacao`, `diagnosticar`, `versao` e `esquema` só gravam log quando `--arquivo-log` é informado.

Informe caminhos distintos para relatório, log e configuração exportada. As saídas auxiliares são recusadas antes da operação se coincidirem com caminhos gerenciados, como cron, par do executor, ambiente, estado, backup ou trava, inclusive por alias no diretório pai. O arquivo de saída existente deve ser regular, sem link simbólico nem hard link. Entre as opções de saída, só `planejar --salvar-config` pode gravar o `instalador.json` padrão; `--forcar` não libera os demais destinos protegidos.

Segredos entram por arquivo 600 ou entrada padrão. `AUTH_SECRET` e a senha do banco são gerados quando ausentes. Senhas administrativas são lidas uma vez do arquivo indicado ou geradas e gravadas em arquivo 600, e não são copiadas para o estado. O arquivo de senha deve ser removido depois da criação das contas.

## Matriz de distribuições e repositórios

### Tiers

| Tier | Distribuições                                                                                                          | Tratamento                           |
| ---- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| 1    | Ubuntu 22.04, 24.04 e 26.04; Debian 12 e 13; RHEL, Rocky e Alma 9 e 10; Fedora atual; Arch; openSUSE Leap e Tumbleweed | Plano e aplicação testados em Docker |
| 2    | Amazon Linux 2023, Oracle Linux 9 e 10, CentOS Stream, Alpine 3.20 ou superior, Raspberry Pi OS 64 bits                | Melhor esforço, com aviso e fallback |
| 3    | 32 bits, sem Bash, WSL, macOS, Windows, sem Docker                                                                     | Recusa com `E_DISTRO`                |

### Famílias, pacotes e repositórios

| Família           | Gerenciador | Docker                                                                                                                  | Base                                                                             | Backup                                      | Agendador                                                                 |
| ----------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------- |
| Debian e Ubuntu   | `apt`       | `docker-ce`, `docker-ce-cli`, `containerd.io`, `docker-buildx-plugin`, `docker-compose-plugin` pelo repositório oficial | `ca-certificates`, `curl`, `gnupg`, `git`, `jq`, `openssl`                       | `age`, `rclone`                             | `cron` instalado pelo instalador                                          |
| RHEL, Rocky, Alma | `dnf`       | `dnf-plugins-core`, repositório `rhel` ou `centos`, os mesmos pacotes Docker                                            | `ca-certificates`, `curl`, `gnupg2`, `git`, `jq`, `openssl`                      | `age`, `rclone`, com EPEL quando necessário | `cronie` instalado pelo instalador                                        |
| Fedora            | `dnf`       | repositório `fedora`, os mesmos pacotes Docker                                                                          | `ca-certificates`, `curl`, `gnupg2`, `git`, `jq`, `openssl`                      | `age`, `rclone`                             | `cronie` instalado pelo instalador                                        |
| Arch              | `pacman`    | `docker` e `docker-compose` pelo repositório da distro                                                                  | `ca-certificates`, `curl`, `gnupg`, `git`, `jq`, `openssl`                       | `age`, `rclone`                             | Cronie, iniciado por `systemd`; exigir sistema atualizado                 |
| openSUSE          | `zypper`    | `docker` e `docker-compose`                                                                                             | `ca-certificates`, `curl`, `gpg2`, `git`, `jq`, `openssl`                        | `age`, `rclone`                             | `cron` instalado pelo instalador                                          |
| Alpine            | `apk`       | `docker` e `docker-cli-compose`; OpenRC                                                                                 | `bash`, `ca-certificates`, `curl`, `gnupg`, `git`, `jq`, `openssl`, `util-linux` | `age`, `rclone`                             | recusado no preflight: o dcron não lê `/etc/cron.d` com coluna de usuário |
| Amazon e Oracle   | `dnf`       | repositório `centos` ou `rhel`, com validação de versão                                                                 | `ca-certificates`, `curl`, `gnupg2`, `git`, `jq`, `openssl`                      | `age`, `rclone`, com EPEL quando necessário | `cronie` instalado pelo instalador                                        |

### Regras de repositório

- Docker oficial em Ubuntu, Debian, RHEL, Rocky, Alma, Fedora, Amazon Linux e Oracle. A chave é instalada em keyring com `signed-by` ou em repositório RPM oficial.
- O codename do Ubuntu 26.04 é `resolute` e o repositório oficial da Docker publica essa release. Se o codename não existir, o instalador tenta o codename LTS anterior apenas com aviso e valida a versão do Compose.
- O `docker.io` da distro não é o caminho padrão. Se o pacote da distro for usado como fallback, o instalador exige `docker compose` 2.24 ou superior.
- O Docker 29 no Ubuntu 26.04 usa cgroup v2 e containerd image store. O instalador não habilita nftables experimental sem decisão explícita.
- O banco do Compose continua na imagem PostgreSQL 17; o cliente do banco é usado dentro do contêiner.
- O `age` e o `rclone` podem exigir EPEL em RHEL, Rocky, Alma e Oracle.
- O `cron` pode não estar instalado no Ubuntu 26.04. Toda a agenda roda em cron, e a etapa `pacotes` instala o pacote de cron da família quando ausente.
- O SELinux em RHEL, Rocky, Alma e Fedora exige labels nos volumes. O instalador usa `:Z` ou uma sobreposição de Compose. Nunca desliga o SELinux.
- O AppArmor em Ubuntu e Debian é preservado.
- O firewall não é alterado sem `--sim`. O Compose publica apenas 80 e 443 pelo proxy.
- O instalador não mistura repositórios da distro com repositórios oficiais para o mesmo pacote. Se o Docker da distro estiver instalado e suficiente, ele é preservado.
- O instalador não usa `get.docker.com` no caminho padrão.

## Exemplos

### Ubuntu 26.04

Pré-requisitos: VPS com Ubuntu 26.04, DNS do domínio apontando para o IP, portas 80 e 443 liberadas no provedor e uma conta com `sudo`.

```bash
sudo apt-get update
sudo apt-get install -y git
sudo git clone https://github.com/eemtijca/frequenciapp.git /opt/frequenciapp
cd /opt/frequenciapp
```

Gravar a senha inicial de administração em um arquivo com modo 600, por exemplo `/root/senha-admin`, sem usar a linha de comando para o valor. O mesmo vale para a coordenação.

```bash
sudo ./instalar.sh planejar \
  --perfil simples \
  --canal release \
  --tag v1.0.0 \
  --dominio frequencia.exemplo.br \
  --email-acme administracao@escola.exemplo.br \
  --email-admin direcao@escola.exemplo.br \
  --proxy caddy \
  --tls acme \
  --arquivo-senha-admin /root/senha-admin \
  --destinatario-gpg 0123456789ABCDEF0123456789ABCDEF01234567 \
  --salvar-config /root/instalador.json \
  --json
```

Conferir o plano, os avisos e os códigos. Aplicar com a configuração gravada:

```bash
sudo ./instalar.sh aplicar \
  --config /root/instalador.json \
  --sim
```

O `aplicar` grava a configuração efetiva em `/etc/frequenciapp/instalador.json`, sem segredos. As execuções seguintes podem usar o caminho padrão.

Conferir a instalação:

```bash
sudo ./instalar.sh situacao --json
sudo ./instalar.sh diagnosticar --json
curl -fsS https://frequencia.exemplo.br/api/saude
```

Publicar o par do executor de manutenção e conferir o backup atual:

```bash
sudo ./instalar.sh executor --somente-config --desabilitar-atualizacoes --nao-permitir-migracoes --sim
sudo ./instalar.sh agendador --estagio-cron final --sim
```

A linha de backup do cron chama o executor Go. A CLI `frequenciapp-manutencao backup`, `verificar`, `restaurar` e `atualizar` fica no par ativo, em `/opt/frequenciapp-executor/atual/`.

A tag `v1.0.0` é ilustrativa. Usar a tag estável publicada no momento da instalação. O `--seed` não entra no caminho de produção, porque cria massa sintética.

### Rocky Linux 9

O fluxo é o mesmo, com as diferenças de gerenciador, SELinux e firewall. O Docker vem do repositório oficial `centos`, o SELinux permanece em `enforcing`, o firewall detectado é o `firewalld` e a alteração só ocorre com consentimento.

```bash
sudo dnf install -y git
sudo git clone https://github.com/eemtijca/frequenciapp.git /opt/frequenciapp
cd /opt/frequenciapp
sudo ./instalar.sh planejar \
  --perfil simples \
  --canal release \
  --tag v1.0.0 \
  --dominio frequencia.exemplo.br \
  --email-acme administracao@escola.exemplo.br \
  --email-admin direcao@escola.exemplo.br \
  --proxy caddy \
  --tls acme \
  --firewall sim \
  --arquivo-senha-admin /root/senha-admin \
  --destinatario-gpg 0123456789ABCDEF0123456789ABCDEF01234567 \
  --salvar-config /root/instalador.json \
  --json
sudo ./instalar.sh aplicar \
  --config /root/instalador.json \
  --sim
```

Se `age` ou `rclone` não estiverem disponíveis, o instalador habilita o EPEL quando necessário e registra a origem do pacote no plano.

### Troca de canal entre release e main

O plano do instalador grava a escolha de canal da instalação, e o par ativo guarda o canal e a referência de atualização. Para uma instalação que nasceu na `main`, reveja o plano com `--canal release --tag vX.Y.Z` e publique o par do executor com `--permitir-migracoes` apenas quando a qualificação do alvo estiver registrada. A CLI `frequenciapp-manutencao atualizar plano` mostra a diferença sem alterar o host. A aplicação de uma versão nova preserva o journal e exige conciliação se a tentativa ficar incerta; um downgrade de imagem não desfaz migração aplicada.

## Para agentes de IA

O instalador é feito para uso não interativo e para leitura por máquina. As regras abaixo evitam decisões destrutivas sem revisão humana.

1. Ler `instalar.sh versao --json` e `instalar.sh esquema` para confirmar a versão do contrato.
2. Executar `planejar --json --nao-interativo` e tratar a saída como única fonte de verdade.
3. Conferir `ok`, `codigo`, `erros`, `avisos` e `etapas`. Não interpretar texto humano.
4. Usar `--simular` para pré-visualizar uma ação mutável sem executá-la.
5. Pedir aprovação humana explícita antes de `aplicar`, `executor`, `agendador`, `desinstalar` e de qualquer mutação da CLI `frequenciapp-manutencao`.
6. Nunca inserir senha, token, chave ou URL com credencial em prompt, argumento, log ou mensagem.
7. Preparar arquivos de segredo com modo 600 fora do agente e passar apenas o caminho.
8. Não usar `--forcar` para contornar bloqueio de política, estado incerto ou downgrade.
9. Após uma falha, executar `diagnosticar --json` e seguir `proximos` e `dica`. Não repetir a mesma ação sem mudança de causa.
10. Confirmar a saída 0 e `ok: true` antes de considerar a operação concluída.

Sequência mínima para um agente em ambiente já preparado:

```bash
sudo ./instalar.sh planejar --config /etc/frequenciapp/instalador.json --json --nao-interativo
sudo ./instalar.sh aplicar --config /etc/frequenciapp/instalador.json --json --nao-interativo --sim
sudo ./instalar.sh diagnosticar --config /etc/frequenciapp/instalador.json --json --nao-interativo
```

O `--json` não confirma nada e não substitui `--sim`. O `--nao-interativo` falha com `E_USO` quando falta confirmação. O `--modo-teste` é restrito a Docker e não deve ser usado em VPS real.

Tabela de reação a códigos:

| Código        | Ação do agente                                                      |
| ------------- | ------------------------------------------------------------------- |
| `E_USO`       | Corrigir flags ou configuração e repetir o plano                    |
| `E_DISTRO`    | Parar e relatar a distro ou arquitetura não suportada               |
| `E_PACOTE`    | Ler o pacote e o repositório no plano; não forçar upgrade geral     |
| `E_DOCKER`    | Conferir serviço, grupo e permissão; não reinstalar sem necessidade |
| `E_COMPOSE`   | Atualizar o Compose para 2.24 ou superior                           |
| `E_REDE`      | Conferir DNS, porta, proxy e conectividade                          |
| `E_VALIDACAO` | Corrigir pré-requisito ou configuração; não usar `--forcar`         |
| `E_SAUDE`     | Executar `diagnosticar`; preservar estado e logs                    |
| `E_BACKUP`    | Corrigir cifra, chave, espaço ou destino; não atualizar sem recibo  |
| `E_CANAL`     | Não forçar downgrade; revisar tag, commit e migrações               |

## Segurança

- O `aplicar`, o `executor`, o `agendador` e o `desinstalar` exigem root ou uma conta com `sudo`. O `planejar` e o `diagnosticar` podem rodar sem root, com avisos sobre verificações que exigem privilégio. A CLI `frequenciapp-manutencao` usa o estado e o par publicados pelo instalador.
- O grupo `docker` é equivalente a root. O instalador não promete isolamento contra quem controla o daemon, o banco ou a conta de root.
- `AUTH_SECRET` tem pelo menos 32 caracteres e é gerado ou lido de arquivo. A senha do banco é gerada. Senhas administrativas vêm de arquivo 600, entrada padrão ou são geradas e gravadas em arquivo 600 fora do estado.
- Nenhum segredo entra em `argv`, log, JSON, relatório, estado ou commit. A redação é aplicada antes de qualquer escrita.
- O Compose publica apenas 80 e 443 pelo proxy. Aplicação e banco ficam internos. `PERMITIR_HTTP=false` é o padrão com TLS.
- O firewall não é alterado sem `--sim`. As portas padrão são 22, 80 e 443. O instalador não abre porta de banco nem de aplicação.
- SELinux é preservado, com labels nos volumes. AppArmor é preservado. O instalador não desliga nenhum dos dois para contornar falha.
- A chave pública GPG ou age pode ficar no servidor. A chave privada fica fora, em cofre ou gerenciador de senhas. A perda da chave privada torna as cópias irrecuperáveis.
- O rclone usa credenciais restritas e arquivo 600; o arquivo do rclone e as chaves privadas ficam fora do Git e do manifesto.
- A imagem é referenciada por tag e digest. A release usa tag imutável. O bootstrap do Node usa o tarball oficial com SHA-256, sem `curl | sh`.
- Nenhum teste usa dados reais, domínio real ou credencial real. As suítes usam prefixos `QA` e `E2E` e massa própria.

## Limites

| Limite                            | Consequência                                                            |
| --------------------------------- | ----------------------------------------------------------------------- |
| Não é ferramenta de hardening     | Não substitui CIS, auditoria de host, antivírus ou gestão de patches    |
| Não é alta disponibilidade        | Um VPS, um banco e um proxy; não há failover automático                 |
| Não faz atualização sem janela    | A atualização reinicia a aplicação e pode haver indisponibilidade curta |
| Não desfaz migração               | Rollback de imagem não reverte SQL aplicado; a recuperação usa backup   |
| Não gerencia DNS                  | Confere registros, mas não cria nem altera zona no provedor             |
| Não configura GitHub              | Não cria projeto, release, variável, workflow ou domínio                |
| Não é gerenciador de segredos     | Lê arquivos 600 e entrada padrão; a custódia fica com a escola          |
| Não instala Kubernetes            | O chart Helm tem caminho próprio em [kubernetes.md](kubernetes.md)      |
| Não suporta Windows, macOS ou WSL | Recusa com `E_DISTRO`; o teste também não roda em WSL                   |
| Não suporta 32 bits               | Recusa com `E_DISTRO`                                                   |
| Tier 2 é melhor esforço           | Pode exigir ajuste manual e não tem a mesma matriz de teste             |
| Não remove dados por padrão       | `desinstalar` preserva volumes, configuração e backups                  |
| Não protege contra root           | Root, DBA e o grupo `docker` podem ignorar as guardas locais            |

O instalador não configura o GitHub sozinho. Ele pode mostrar os comandos `gh variable set` no relatório, mas a execução é do operador. A produção deste contrato fica no VPS.

## Testes em Docker

Nenhum teste do instalador roda no Windows, no WSL ou diretamente no host. A matriz usa Docker, worktree em LF e imagens oficiais. As evidências registram imagem, comando, código de saída e caminho do log. O executor `scripts/dev/executar-container.sh` concentra as chamadas: `instalador-plano` percorre a matriz de `planejar` e `instalador-aplicar` usa o contêiner systemd descartável.

### Matriz de plano

```bash
docker run --rm \
  -v "$PWD:/work:ro" \
  -v "$NODE_DIR:/node:ro" \
  -w /work \
  ubuntu:26.04 \
  bash -lc 'PATH=/node/bin:$PATH bash instalar.sh planejar --json --nao-interativo'
```

O `planejar` exige Node.js 24 no PATH. A suíte prepara o runtime oficial fora do worktree e monta o diretório somente para leitura; o worktree também fica somente para leitura, o que comprova que o plano não escreve nele. O runtime é apontado por `INSTALADOR_NODE` e fica em volume próprio, fora do worktree. Sem Node.js 24, o bootstrap encerra com `E_VALIDACAO` e saída 4, sem instalar pacote. A preparação automática de Node e utilitários ocorre apenas em mutação simples confirmada, inclusive `executor` e `manutencao` com `--sim`, e com `INSTALADOR_PERMITIR_BOOTSTRAP=1`; prévia, ajuda, recusa e cache sem custódia não alteram o host. Imagens mínimas sem `tar` ou `gzip` recebem esses utilitários antes da chamada, sem alterar o worktree.

Imagens Tier 1:

```text
ubuntu:22.04
ubuntu:24.04
ubuntu:26.04
debian:12
debian:13
rockylinux:9
almalinux:9
fedora:latest
archlinux:latest
opensuse/leap:15.6
```

Imagens Tier 2:

```text
amazonlinux:2023
alpine:3.22
```

As imagens ficam fixadas por digest no teste; a tag serve apenas para leitura. As tags móveis `fedora:latest` e `archlinux:latest` têm o conteúdo congelado pelo digest. O comando da matriz é:

```bash
pnpm run test:instalador:matriz
```

No Alpine, o próprio teste instala `bash` e `libstdc++` e prepara o runtime Node antes de chamar o instalador. O `planejar` não altera o sistema do contêiner; a montagem read-only comprova a ausência de escrita no worktree. Quando o Docker não está disponível, o teste é pulado com mensagem explícita, sem transformar a ausência do daemon em falha da matriz.

### Aplicação e disparo do cron

A suíte de `aplicar` cobre a instalação do perfil simples, a publicação do par Go, o primeiro backup, a agenda final e a segunda execução com dublês de serviços. A matriz em contêiner executa apenas `planejar`.

Em um ensaio separado, Cronie real executa a agenda sintética sob a conta e no minuto configurados, com e sem `CRON_TZ`. O laboratório prepara a conta e a posse dos arquivos antes de chamar o agendador: `--modo-teste` não cria a conta nem normaliza a posse. O ensaio `tests/servidor/manutencao/instalador-par.sh` sobe PostgreSQL 17 em Compose, executa o comando `executor` com o build real na imagem Go pinada, confere o par versionado, executa backup local e remoto com restauração da cópia remota em scratch e valida a publicação somente de configuração idempotente. O ensaio `tests/servidor/manutencao/cron-par-instalador.sh` exercita o cron real com a agenda `par-ativo` e a agenda `final`. Ambos rodam no job `instalador` do workflow `manutencao.yml` e não alteram produção.

### Testes unitários

```bash
pnpm run test:instalador:unit
```

Os testes ficam em `tests/instalador/` e cobrem:

- detecção de distro, arquitetura, gerenciador, iniciador, firewall, SELinux e AppArmor;
- auditoria de pacote presente, versão suficiente e versão antiga;
- Docker instalado, parado, sem permissão e com Compose antigo;
- flags, precedência, configuração, códigos de uso e validação do perfil único;
- JSON válido, schema, redação e ausência de segredo;
- estado 600, escrita atômica, trava, migração de estado antigo e segunda leitura;
- geração de `manutencao.json`, build pinado, validação do par, publicação atômica, versões preservadas e estágio `par-ativo`;
- segunda execução sem mudanças, falha no meio do `aplicar` seguida de `--retomar`, porta ocupada, DNS inválido, disco insuficiente, backup falhando e saúde falhando;
- canais `release` e `main`, downgrade recusado e migração incompatível;
- matriz de planejamento em todas as distribuições Tier 1; as provas de `aplicar` com dublês e de disparo em Cronie são separadas.

O workflow `instalador.yml` separa qualidade, unidade em contêiner sem privilégios, administrativo isolado e matriz de plano. As regressões Git em `tests/instalador/administrativo/` usam uma etapa com root apenas dentro do contêiner e capacidades limitadas para criar proprietários distintos e consultar o checkout como serviço. Esses testes usam Git real, cobrem a origem do operador, a seleção de referência e a retomada, e não executam uma implantação real.

Os jobs de unidade e administrativo constroem a receita `tests/instalador/Dockerfile` sobre o Node pinado, a partir de uma allowlist de fontes públicas versionadas. O contexto e a imagem incluem explicitamente `src/infra/schema-postgres.mjs`, usado pelo validador real do banco. O migrador é copiado como dado para hashes e recibos; isso não comprova sua execução nem migrações PostgreSQL.

A preparação da imagem Linux amd64 usa rede apenas no build para instalar Git, OpenSSL, util-linux, passwd, GnuPG, ca-certificates, curl, unzip e logrotate do Debian e obter artefatos com SHA-256 fixado no inventário `scripts/github/ferramentas.json`: jq 1.8.1 e rclone 1.67.0. O rclone compatível fica em `/usr/local/bin/rclone`, junto do Node efetivamente selecionado; `/usr/bin/node` aponta para esse Node para atender aos clientes de teste com shebang absoluto. O build confere as versões e o caminho do rclone, sem autenticação. Os demais pacotes do Debian não têm versão individual congelada.

Os runtimes não usam rede, socket Docker, bind de credenciais ou portas publicadas. A unidade usa UID 1000, nenhuma capacidade e umask 077. As etapas administrativas usam root somente interno, `cap-drop ALL` e apenas CHOWN, FOWNER, SETUID e SETGID, sem DAC_OVERRIDE ou modo privilegiado. Todos usam rootfs somente leitura, IPC privado, NoNewPrivs, 2 CPUs, 2 GiB de memória, 512 PIDs e tmpfs executáveis `/scratch` de 4 GiB e `/tmp` de 256 MiB. HOME, TMPDIR e a trava do instalador ficam em `/scratch`. A etapa Git usa 022 para permitir leitura das origens sintéticas depois da troca de UID, sem ampliar capacidades.

As regressões administrativas exercitam GPG, jq e rclone reais com I/O Docker e de armazenamento sintético. Testes verdes em outra imagem preparada não aprovam automaticamente esta receita de build; a construção exata e os jobs precisam ser conferidos no CI. Essas provas não atestam provedor remoto, daemon Docker ou restauração PostgreSQL reais.

O teste de escopo do primeiro backup fica na suíte sem privilégio e executa os scripts Bash e o executor reais com transportes externos sintéticos. O workflow `testes.yml` confere separadamente o SHA do rótulo OCI da imagem e da resposta de saúde da aplicação, usando a revisão construída e um banco descartável. Essas provas não autorizam acesso a dados de produção nem substituem o ensaio de restauração.

## Referências

- [ADR-076: instalador cross-distro](adr/076-instalador-cross-distro.md)
- [ADR-077: canais de atualização](adr/077-canais-de-atualizacao.md)
- [ADR-100: manutenção mínima em três módulos](adr/100-manutencao-minima-em-tres-modulos.md)
- [ADR-101: proxy do sistema e cron final](adr/101-proxy-do-sistema-e-cron-final.md)
- [ADR-102: retirada do alerta de backup atrasado](adr/102-retirada-do-alerta-de-backup-atrasado.md)
- [Auto-hospedagem](auto-hospedagem.md)
- [Backup do servidor](backup-servidor.md)
- [Restauração histórica](restauracao-legado.md)
- [Manutenção](../manutencao/README.md)
- [Operação](operacao.md)
- [Ambiente](ambiente.md)
- [Testes](testes.md)
- [Deploy](deploy.md)
