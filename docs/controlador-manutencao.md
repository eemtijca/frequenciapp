# Controlador de manutenção

O controlador de manutenção é um recurso opt-in para instalações auto-hospedadas em Docker Compose. Ele reúne perfil próprio, snapshot físico, entrada estável, journal durável e pins de backup para tornar a atualização e a recuperação verificáveis. O caminho simples continua sendo o padrão e não depende de nenhum artefato do controlador.

A decisão está na [ADR-065](adr/065-atualizacao-e-recuperacao-verificaveis.md); a identidade e a trava estão na [ADR-067](adr/067-identidade-operacional-e-travas.md). O guia geral da auto-hospedagem é [auto-hospedagem.md](auto-hospedagem.md) e o backup do banco é [backup-servidor.md](backup-servidor.md).

## Por que opt-in

Uma instalação simples usa `atualizar.sh`, `compose.sh` e `instalar-rotinas.sh` diretamente. Ela não tem perfil, snapshot, journal, pins nem entrada estável. O controlador só entra em ação quando o perfil existe ou quando uma variável `SERVIDOR_CONTROLADOR_*` declara uma operação filha. A ausência do perfil mantém o comportamento anterior.

O caminho simples não pode ser bloqueado por artefato do controlador. Um perfil arquivado, um marcador residual ou um journal antigo não podem transformar a instalação simples em refém:

- `atualizar.sh` ignora `atualizacao-em-andamento.json` quando não há perfil ativo.
- `compose.sh` continua genérico quando não há perfil.
- `instalar-rotinas.sh` instala o cron simples quando não há perfil e a opção `--controlador` não foi usada.
- O instalador do controlador não cria perfil automaticamente. A adoção é um comando administrativo explícito.

O único caso de recusa deliberada é `SERVIDOR_CONTROLADOR_PERFIL` definido com arquivo ausente. Nesse caso, a operação falha com código 78 em vez de cair silenciosamente no caminho simples, porque o operador declarou intenção de usar o controlador.

## Perfil, snapshot e entrada estável

### Pré-requisitos

| Requisito     | Detalhe                                                                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Execução      | A instalação e a entrada estável exigem root. O controlador não é setuid.                                                                                                                                    |
| Checkout      | Caminho absoluto e canônico, sem espaços ou metacaracteres, pertencente a root e sem escrita de grupo ou de outras contas. O mesmo vale para os metadados Git.                                               |
| Configuração  | `/etc/frequenciapp` precisa ser privado de root. `app.env`, `ops.env` e `identidade.json` precisam de modo 600. Permissão 640 de grupo é recusada.                                                           |
| Identidade    | A identidade Compose precisa estar adotada com `identidade.sh --adotar --confirmar` e corresponder aos recursos atuais.                                                                                      |
| Operador      | A conta indicada em `--operador` precisa existir, não pode ser root e não pode pertencer a `root`, `docker`, `sudo`, `wheel`, `lxd`, `disk` ou `containerd`. Também não pode ter escrita no socket Docker.   |
| Banco         | O primeiro perfil aceita apenas banco interno do Compose. `DATABASE_URL`, `DIRECT_URL` e `BACKUP_DATABASE_URL` precisam estar ausentes ou vazias, e o modo de backup precisa ser `compose` ou estar ausente. |
| Estado legado | O `ESTADO_DIR` da configuração, por padrão `/var/lib/frequenciapp`, não pode conter marcador de atualização, falha com migrações possivelmente aplicadas ou journal não vazio.                               |
| Host          | Node.js acessível no momento da instalação, Docker e Docker Compose funcionais, Git, `flock`, `jq` e espaço para snapshot, worktree e pins.                                                                  |

A conta de implantação que usa o grupo `docker` não serve como `--operador` do controlador. O perfil exige uma conta sem privilégio administrativo e sem acesso direto ao daemon. A execução das rotinas continua sendo feita pela entrada administrativa e pelo cron de root. O instalador não cria regra de `sudo`, unidade systemd ou usuário.

Uma instalação que seguiu o caminho simples com o checkout ou a configuração pertencentes à conta de implantação precisa revisar proprietário e permissões antes da adoção. O controlador não altera essas permissões.

### Instalação

A instalação é feita com `scripts/servidor/instalar-controlador.sh`. O comando aceita `--plano` ou `--confirmar`, nunca os dois. O plano valida identidade, configuração, estado legado e snapshot sem criar o prefixo.

```bash
sudo scripts/servidor/instalar-controlador.sh \
  --fonte /opt/frequenciapp \
  --app /opt/frequenciapp \
  --config /etc/frequenciapp \
  --prefixo /opt/frequenciapp-controlador \
  --operador conta-de-operacao \
  --plano
```

Substituir `conta-de-operacao` pela conta existente. O campo `--fonte` aponta para a cópia revisada dos scripts que será congelada; `--app` aponta para o checkout usado nas atualizações. Normalmente os dois caminhos são iguais. O prefixo padrão é `/opt/frequenciapp-controlador`.

O plano imprime um JSON com prefixo, aplicação, operador, alvo da identidade, quantidade de arquivos do snapshot e a indicação de que cron e `sudo` não serão instalados. Depois da revisão, repetir o comando com `--confirmar`.

A instalação do perfil não publica cron. A publicação ou troca da agenda em adoção, readoção, troca de perfil ou volta ao simples segue o Procedimento de adoção e troca da agenda antes de qualquer passo mutante.

O instalador pode executar a mesma adoção com `sudo ./instalar.sh aplicar --perfil controlador --operador-controlador conta-de-operacao --sim`. Ele valida a conta, adota o snapshot, confere o hash do migrador e instala as rotinas estáveis em cron. A etapa `agendador` é pulada nesse perfil. Se já houver agenda no mesmo destino, a criação exclusiva recusa a colisão; o procedimento central define a prova, as cópias reversíveis e a retirada. A criação do perfil pode ocorrer antes da recusa ou da falha do cron; nesse caso, reconciliar os resíduos conforme o procedimento central.

Depois de uma troca de canal que mude o `migradorSha256`, a readoção ampla exige revisão administrativa. O instalador recusa essa readoção automática e não move o prefixo, o cron nem a trava ativa. A reconfiguração restrita de seletores descrita abaixo não troca o migrador nem substitui essa revisão.

O instalador grava:

| Caminho                                                 | Papel                                                                                                                                                     |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/opt/frequenciapp-controlador/perfil.json`             | Perfil imutável da adoção, com caminhos, hashes e `migradorSha256`.                                                                                       |
| `/opt/frequenciapp-controlador/executar`                | Entrada estável, executável apenas por root.                                                                                                              |
| `/opt/frequenciapp-controlador/snapshot/`               | Cópia física dos scripts de servidor, do migrador, dos arquivos Compose, do overlay de observabilidade e das configurações de observabilidade e do proxy. |
| `/opt/frequenciapp-controlador/snapshot/manifesto.json` | Mapa de nomes e SHA-256 de cada membro do snapshot.                                                                                                       |
| `/opt/frequenciapp-controlador/dados/estado/`           | `estado.json`, `falha.json`, `ultimo-backup.json` e o marcador de atualização, quando presente.                                                           |
| `/opt/frequenciapp-controlador/dados/journal/`          | Intenções, observações e conclusões das operações.                                                                                                        |
| `/opt/frequenciapp-controlador/dados/pins/`             | Cópias físicas de backup, recibo, ponteiro e checksums.                                                                                                   |
| `/opt/frequenciapp-controlador/dados/backups/`          | Backups produzidos pelo perfil.                                                                                                                           |
| `/opt/frequenciapp-controlador/dados/logs/`             | Logs das rotinas estáveis.                                                                                                                                |
| `/opt/frequenciapp-controlador/dados/locks/`            | Raiz própria de travas quando não existe raiz anterior.                                                                                                   |

Com o perfil ativo, as raízes `ESTADO_DIR` e `BACKUP_DIR` já existentes são conservadas no perfil, desde que canônicas, privadas de root e sem links. `ultimo-backup.json`, os recibos no catálogo e os artefatos continuam nos mesmos caminhos e com os mesmos bytes; a adoção não copia, apaga nem recria o primeiro conjunto. Sem raiz anterior, o controlador usa o diretório correspondente sob `dados`. `LOG_DIR` continua sob o prefixo. Um `BACKUP_BANCO_DIR` independente da raiz de backups exige revisão administrativa, em vez de ocultar conjuntos em outro armazenamento.

Quando a raiz de travas anterior já existe, a adoção conserva o caminho informado em `SERVIDOR_LOCK_DIR`, cujo padrão é `/var/lock/frequenciapp`. Essa raiz precisa ser privada de root, canônica e sem links; propriedade de outra conta é recusada antes da criação do prefixo. O perfil passa a referenciá-la sem copiar, remover, renomear ou recriar o arquivo `operacoes-<alvo>.lock`. O inode em uso pelo produtor anterior continua sendo disputado pela entrada estável. Sem raiz anterior, permanece a raiz própria `dados/locks`.

A continuidade do armazenamento e da trava é exercitada com produtor Bash, GPG, jq e consumidor de recibos reais, antes e depois da adoção e pela entrada estável. O I/O Docker e Dropbox desses testes é sintético: a prova não demonstra dump PostgreSQL válido, recuperação de banco, autenticação ou transporte remoto reais. A autoridade nativa continua recusando caminho, inode e pasta divergentes e impede nova escrita quando sua trava está ocupada.

Na derivação inicial pelo instalador, o alias usual `/var/lock` para `/run/lock` produz o caminho canônico `/run/lock/frequenciapp` antes do primeiro produtor. O literal já configurado em `ops.env` não é remapeado. Adoção legada por caminho simbólico continua recusada e exige revisão administrativa; a mudança não migra autoridades nem permite links arbitrários.

O caminho simples pela entrada Bash direta (`instalar-rotinas.sh`) pode executar `chown -R` e ajustar modos de `ESTADO_DIR`, `BACKUP_DIR` e `LOG_DIR`, além de `chmod +x` nos scripts do checkout, antes de publicar a agenda. Antes de uma volta ao simples, registrar os metadados originais afetados (dono, grupo e modo das raízes, de seu conteúdo existente e dos scripts alcançados) e o plano de recomposição, conforme o Procedimento de adoção e troca da agenda. A restauração reaplica somente os metadados preservados, entrada por entrada, sem `chown -R` genérico e sem substituir uma trava em uso.

O perfil guarda `versao`, `tipo` `compose-host`, caminhos absolutos, o caminho absoluto do Node usado na entrada, a lista de arquivos Compose, o `migradorSha256`, o SHA-256 do manifesto, o SHA-256 de `app.env`, de `ops.env` e de `identidade.json`, e o estado legado conferido. O `migradorSha256` é o hash de `docker/app/migrar.mjs` no momento da adoção.

A lista de arquivos Compose é resolvida pela mesma função `listar_compose_em` de `scripts/servidor/comum.sh` usada pelas rotinas simples. Caminhos relativos são normalizados para absolutos, duplicatas por caminho relativo, absoluto ou link simbólico são removidas por `readlink -f` e o overlay só entra na lista efetiva quando está citado em `COMPOSE_ARQUIVOS` ou quando a lista é implícita e a flag correspondente está ligada. `OBSERVABILIDADE_HABILITADA=true` inclui `compose.observabilidade.yml`; `FILA_HABILITADA=true` inclui `compose.fila.yml`. Com lista explícita e a flag ligada, a ausência do overlay é recusada antes de qualquer mutação. Com a flag desligada, citar o overlay na lista explícita é uma escolha respeitada e documentada.

O snapshot copia a lista efetiva para `compose/<i>.yml`, o overlay canônico para `compose.observabilidade.yml` quando existe, todo `infra/observabilidade/**` presente e o que o Compose de proxy referencia. Para o Caddy, entra o arquivo indicado por `CADDYFILE`, que precisa ser relativo ao checkout. Para o Nginx, entra o diretório `infra/servidor/nginx`, exceto `certificados`. Cada membro recebe SHA-256 no manifesto. `CERTBOT_CERTS_DIR` permanece no checkout e precisa ser absoluto, porque os certificados renovam fora do snapshot.

A entrada estável usa o snapshot como diretório do projeto Compose. O ambiente da entrada estável define `COMPOSE_DIR` com o snapshot e `COMPOSE_ARQUIVOS` contém somente caminhos do snapshot. A aplicação da pilha e as consultas não leem o overlay, `infra/observabilidade` ou o Caddyfile do checkout mutável; a construção de imagens da atualização usa uma worktree temporária do commit alvo.

A entrada estável é fixa e não carrega o ambiente do chamador:

```text
exec /usr/bin/env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  <node> /opt/frequenciapp-controlador/snapshot/scripts/servidor/controlador/cli.mjs \
  executar /opt/frequenciapp-controlador/perfil.json "$@"
```

O prefixo é imutável do ponto de vista operacional, não por atributo do sistema de arquivos. O instalador recusa prefixo existente, grava cada arquivo com criação exclusiva e o perfil verifica o manifesto e os hashes em cada leitura. Uma instalação interrompida pode deixar um prefixo parcial; ele não deve ser reaproveitado. A nova tentativa usa outro prefixo, depois de revisar e arquivar o anterior. Não editar `perfil.json`, `manifesto.json`, o snapshot, o journal ou os pins à mão.

### Rotinas estáveis

O instalador do controlador não instala cron nem `sudo`. A publicação, a troca e a reconfiguração restrita da agenda seguem o Procedimento de adoção e troca da agenda; a prévia e a guarda abaixo não substituem esse procedimento. As rotinas são instaladas em etapa separada:

```bash
sudo scripts/servidor/instalar-rotinas.sh \
  --controlador \
  --perfil /opt/frequenciapp-controlador/perfil.json \
  --plano
```

O plano (`--plano`) apenas renderiza a prévia das linhas de cron, sem validar dependências externas nem alterar os artefatos da agenda; outros artefatos auxiliares do wrapper não são prometidos por essa leitura. A prévia nunca autoriza retirada da agenda vigente. Depois da revisão, repetir com `--confirmar`; antes de confirmar em qualquer dos caminhos, seguir o Procedimento de adoção e troca da agenda. O modo controlador grava `/etc/cron.d/frequenciapp` e `/etc/logrotate.d/frequenciapp` com criação exclusiva: se os arquivos já existirem, inclusive os do caminho simples, a instalação recusa em vez de sobrescrever. A guarda de `--confirmar` roda antes de criar diretórios e arquivos: confere a compatibilidade do cron com o formato vigente e, havendo linha `go`, o cliente systemd efetivo, as unidades carregadas, o fragmento e o executável do notificador e os timers concorrentes; não executa nem comprova a presença ou a saúde do produtor de backup, cuja prova é independente. Nem a prévia nem essa guarda substituem a prova independente dos demais pré-requisitos do destino. Se a guarda recusar, nada é publicado; se a gravação falhar depois de parte dos arquivos ser criada, conferir os resíduos e seguir o procedimento central. O `--destino` só redireciona os arquivos de cron e logrotate e não é prévia: com `--confirmar`, o recibo `dados/rotinas.json` ainda é gravado no perfil. Sem a prova independente dos pré-requisitos, manter a agenda vigente e não iniciar a troca.

A entrada Bash direta (`instalar-rotinas.sh` sem `--controlador` nem `--perfil`) não tem modo `--plano`: cria diretórios, ajusta donos, grupos e modos de raízes compartilhadas, ajusta a execução dos scripts do checkout, grava cron e logrotate e recarrega o cron. Ela não é o cron de transição gerado pelo passo `agendador` do instalador e não serve como prévia de troca de perfil.

O cron do controlador usa a entrada `executar` e as ações estáveis `agenda`, `backup-banco`, `backup-planilhas`, `atualizar` e `renovar-certificado`. Os padrões são:

| Rotina               | Ação                                                                                             | Padrão                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Agenda               | `agenda`                                                                                         | `*/5 * * * *`, habilitada por `AGENDA_HABILITADA=true`.         |
| Backup do banco      | `backup-banco` no formato legado; entrada candidata via `systemctl start --wait` no formato `go` | `30 2 * * *`, habilitado por `BACKUP_HABILITADO=true`.          |
| Backup das planilhas | `backup-planilhas`                                                                               | `0 3 * * *`, habilitado por `BACKUP_PLANILHAS_HABILITADO=true`. |
| Atualização          | `atualizar`                                                                                      | `30 4 * * *`, desabilitada por `ATUALIZAR_HABILITADO=false`.    |
| Certificado          | `renovar-certificado`                                                                            | Nginx com ACME, horário de `CERTBOT_RENOVAR_HORARIO`.           |

Com `formato-backup.json` em `go`, a rotina de backup do banco não chama a entrada estável: o cron gerado tem uma única linha, no horário de `BACKUP_HORARIO`, executando como root `/usr/bin/systemctl start --wait frequenciapp-manutencao-backup-entrada.service`, com log em `backup.log` do perfil. Nenhuma linha chama `backup-banco` nem `backup-banco.sh` nesse formato. O plano (`--plano`) continua somente leitura. Os artefatos desse ramo (executável, unidades companheiras, serviço de entrada e notificador) saíram do checkout com o módulo Go antigo e não são provisionados nem adotados por esta revisão; a compatibilidade remanescente só verifica os pré-requisitos externos já provisionados antes da publicação, e a prévia `--plano` não executa essa guarda. A guarda de `--confirmar` roda antes de criar diretórios ou arquivos e confere o cliente systemd efetivo, as unidades carregadas, o fragmento e o executável do notificador e os timers concorrentes parados ou desabilitados; ela não executa nem comprova a saúde ou a presença do executável de backup. A prova desses componentes externos, inclusive do produtor de backup, é independente e obrigatória antes de qualquer troca; sem a prova do produtor, a troca não pode ser iniciada mesmo que a guarda aceite as unidades. Sem os artefatos externos que a guarda verifica, a confirmação recusa antes de criar diretórios ou arquivos; em instalação sem colisão, nada é publicado, e numa troca no mesmo destino a agenda anterior já pode ter sido retirada conforme o procedimento central, que orienta reconciliar resíduos e restaurar. O ensaio agendado, a matriz de consumidores e a janela do corte permanecem no gate operacional.

O instalador exige confirmação do fuso. `CRON_FUSO_SISTEMA` precisa ser igual a `TZ_APP`, ou `CRON_TZ` precisa ser aceito com `CRON_SUPORTA_TZ=true`. O cron do controlador não recarrega serviço nenhum; o daemon lê `/etc/cron.d`. O logrotate também não é recarregado.

Nos perfis com controlador, a etapa `ambiente` do instalador persiste em `CRON_FUSO_SISTEMA` somente o fuso observado por `timedatectl show --property=Timezone`. Ausência de prova deixa o campo vazio; divergência não é substituída pelo fuso escolhido. O cron recusa ambos, salvo a confirmação explícita de suporte a `CRON_TZ`. A retomada anterior à adoção pode repetir a etapa `ambiente`; um perfil já adotado não recebe alteração silenciosa dos ambientes hasheados. Essa observação não é uma atestação contínua do relógio do host.

### Reconfiguração dos seletores

Com controlador adotado, o `aplicar` usa um caminho restrito antes das etapas de ambiente, Compose ou banco. Ele altera apenas os cinco seletores documentados em [instalador.md](instalador.md#seleção-das-rotinas), o cron correspondente e os metadados necessários. Não instala pacotes, recria o aplicativo, executa migração ou faz backup nessa operação. Os demais valores do JSON existente são preservados, não reaplicados; flags de outras mudanças são recusadas. Os seletores são persistidos em `instalador.json` na mesma transição recuperável. A confirmação compara os hashes de `app.env`, `ops.env` e `instalador.json` lidos pelo instalador antes da trava; se outro comando alterar esses arquivos no intervalo, a confirmação é recusada e a prévia deve ser repetida, preservando a escolha concorrente.

```bash
sudo ./instalar.sh aplicar --perfil controlador \
  --agenda-planilhas false --backup-planilhas-habilitado false \
  --simular --json
```

Depois de conferir o plano, substituir `--simular` por `--sim`. A reconfiguração exige perfil, ambientes, identidade efetiva, snapshot, journal e pins íntegros. O inode e o caminho da trava original são mantidos; as verificações são repetidas após adquirir a trava. O comando não aceita uma readoção ampla pendente.

A instalação das rotinas grava `dados/rotinas.json`, com alvo, destino e hashes de cron e logrotate. Arquivo que diverge do recibo é recusado, mesmo com `--adotar-cron-sha256`. No legado sem recibo, o administrador precisa revisar o arquivo exato e informar seu SHA-256 com `--adotar-cron-sha256 <hash>`, em 64 caracteres hexadecimais minúsculos, tanto no plano quanto na confirmação. O logrotate legado também precisa corresponder ao modelo reconhecido. Igualdade de texto, sozinha, não autoriza assumir a propriedade do cron.

Se o snapshot anterior conserva `atualizar.sh`/`backup-banco.sh` sem o par do produtor, a reconfiguração recusa a nova geração antes de publicar a entrada estável, inclusive já no `--plano`, somente leitura e sem montar nenhuma geração física em `geracoes/`; atualize a instalação a partir da fonte nova (readoção com novo snapshot) antes de reconfigurar. Na geração compatível sem marcador de formato, a primeira atualização pela entrada recém-publicada semeia o marcador legado durável antes da intenção e fixa no pin exatamente o ID/hash do conjunto produzido por essa tentativa. A primeira transição cria uma geração física em `geracoes/<uuid>/` e um perfil versão 2. Perfis versão 1 continuam aceitos como origem. A entrada estável aponta para a geração nova, e uma chamada da geração anterior é recusada depois da trava. O snapshot anterior, o journal e os pins permanecem no mesmo prefixo. A agenda transmite os seletores atuais por `compose exec -e`, sem depender de recriar o aplicativo.

Antes de publicar qualquer arquivo ativo, uma intenção versão 1 registra em diretório privado os bytes e hashes anteriores e desejados. Cada publicação é atômica por arquivo e sincronizada; o conjunto não é uma troca atômica única. Uma interrupção bloqueia a entrada normal. A retomada repete o `aplicar --retomar` com as mesmas escolhas e só aceita arquivos que ainda correspondam exatamente ao estado antigo ou novo comprovado. Um terceiro valor, identidade divergente ou operação incerta alheia exige revisão, sem rollback nem limpeza automática. Os bytes da configuração na intenção são sensíveis e não devem entrar em logs públicos ou issues.

Sob a trava, a retomada confere a linha de backup do banco no cron congelado da intenção. Se ela não corresponder ao formato vigente de backup, a retomada recusa antes de publicar qualquer arquivo e preserva a intenção para reconciliação administrativa. Se a linha Go for compatível, a retomada repete as verificações do systemd da confirmação inicial, mesmo se o ambiente atual não habilitar o backup. Uma intenção sem linha de backup do banco não exige essa sonda.

### Política de migrações automáticas

Depois de adotar o snapshot que implementa a política, o administrador pode planejar a alteração a partir da fonte administrativa confiável:

```bash
printf '%s\n' '{"habilitada":true}' | sudo node scripts/servidor/controlador/cli.mjs \
  politica-migracoes-auto /opt/frequenciapp-controlador/perfil.json --plano
```

Depois de revisar o plano, repetir com `--confirmar`. Usar `{"habilitada":false}` para desabilitar; a opção ausente equivale a desabilitada. O comando não é oferecido pela entrada delegada `executar`, nem pelo `aplicar` de rotinas. Sob a mesma trava da atualização, ele altera somente a política no `ops.env` e os metadados da geração. Não edite o `ops.env` adotado diretamente; isso invalida seu hash. Nenhum cron é ligado ou alterado. Uma publicação interrompida exige repetir `--confirmar` com o mesmo valor. Desabilitar não interrompe uma migração em curso nem libera um journal incerto.

### Registro de recuperação para migrações automáticas

O backup não cria nem atualiza `recuperacao-migracoes-auto.json`. Para o modo
opt-in de migrações agendadas com controlador adotado, um administrador
registra o resultado somente depois de uma verificação independente. Esse
registro não é o recibo da cópia nova feita imediatamente antes da atualização;
a cópia nova é outro conjunto e recebe confirmação local e remota e pin da
própria operação.

1. Identifique um conjunto cifrado confirmado deste alvo, retido localmente e
   no destino remoto adotado. Confira se o recibo em `banco/` da raiz
   `backups` do perfil tem o mesmo SHA-256 do recibo do catálogo protegido,
   em `recibos/` da raiz `estado`. Confira tamanhos e hashes dos artefatos
   locais e dos obtidos do destino remoto contra esse mesmo recibo, não só
   o nome ou o ponteiro mais recente. Registre o identificador do cluster
   PostgreSQL da origem pela conexão efetiva do backup e o retrato
   independente a comparar com o resultado. O identificador não vem do banco
   restaurado.
2. Com a chave privada mantida fora do servidor, decifre o dump cifrado
   conferido no passo anterior em estação isolada. Restaure-o em PostgreSQL
   descartável conforme o [guia de restauração](restauracao-legado.md).
   Compare o resultado com o retrato da origem, incluindo dados, constraints e
   histórico de migrações. A listagem com `pg_restore -l`, a verificação de
   checksums e o ensaio sintético do CI não substituem esse procedimento.
3. Só após o sucesso, publique `recuperacao-migracoes-auto.json` diretamente
   na raiz de configuração do perfil adotado (campo `config` do perfil). Use
   diretório protegido e arquivo regular privado de `root`, sem links; grave um
   temporário privado e publique por renomeação atômica como parte da
   administração do alvo. Não inclua chaves, URLs de conexão, credenciais, SQL
   ou dados da escola. Não coloque o registro no checkout, num artefato do CI
   ou no destino de backup.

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

Mantenha localmente o conjunto ensaiado durante a validade do registro. Se ele
for expurgado, se a evidência vencer, ou se o alvo, a cifra, o destinatário ou o
destino mudar, refaça o ensaio para liberar novas atualizações automáticas. O
backup imediatamente anterior à mudança é outro conjunto: exige confirmação
local e remota e o pin da própria operação, com a mesma autoridade de backup.
Isso estende a confiança no procedimento ensaiado ao novo backup verificado;
não afirma que o novo dump, individualmente, já passou por restauração. O campo
`recuperacaoExercitada` dos recibos continua `false`.

Após o build e antes da aprovação para a troca, o atualizador relê pelo rclone o
recibo e todos os objetos do backup novo no destino adotado. Confere tipo,
tamanho e SHA-256 contra o conjunto fixado, sem confiar só na confirmação
gravada no recibo. A releitura não publica nem remove objetos, não grava os
artefatos em disco e usa `BACKUP_TIMEOUT_DUMP_SEGUNDOS` como prazo total. Se
qualquer objeto estiver ausente, indisponível ou divergente, o atualizador
bloqueia a troca.

### Observabilidade

O perfil adotado guarda hashes de `app.env`, de `ops.env` e da lista Compose. `METRICAS_TOKEN`, `OBSERVABILIDADE_HABILITADA`, `PROMETHEUS_PORTA`, `FILA_HABILITADA`, `REDIS_PASSWORD` e `compose.fila.yml` não são seletores de rotina. Acrescentar o token, a flag, o overlay, o Redis ou o worker altera essa configuração e invalida o perfil.

O snapshot da adoção com observabilidade inclui `compose.observabilidade.yml`, `infra/observabilidade/**` e o Caddyfile ou o diretório do Nginx. A entrada estável monta o Compose com `COMPOSE_DIR` no snapshot, e `COMPOSE_ARQUIVOS` aponta somente para os arquivos copiados. A lista explícita é autoritativa: se `OBSERVABILIDADE_HABILITADA=true` e o overlay não estiver nela, a adoção e a leitura são recusadas antes de qualquer mutação. Se a flag estiver desligada, o overlay citado na lista explícita continua sendo respeitado, o que preserva a topologia escolhida.

O `aplicar` com controlador adotado executa apenas a reconfiguração restrita das rotinas (`reconfigurar-rotinas`) e recusa a configuração alterada com `Configuração mudou; adoção explícita necessária`. Para receber as variáveis, o overlay e as novas configurações, a instalação precisa de readoção revisada, com novo snapshot e conferência de identidade. A atualização comum não aplica as variáveis nem altera a topologia adotada. Na reconfiguração restrita, a nova geração atualiza os módulos do controlador junto com o validador de ambiente que eles importam. Os outros arquivos continuam fixados pelo snapshot anterior, inclusive o Compose, o migrador e o script de atualização. A reconfiguração não habilita migrações automáticas nem substitui a adoção do snapshot que oferece esse suporte.

O caminho de ativação está em [observabilidade.md](observabilidade.md#instalação-existente) e a readoção em [Readoção](#readoção).

## Journal

Cada operação do controlador, exceto leitura, `estado` e instalação de rotinas, recebe um identificador UUID e uma pasta em `dados/journal/<uuid>/`:

```text
dados/journal/<uuid>/
  intencao.json
  observado-antes.json
  observado-depois.json
  concluida.json
  incerta.json
```

- `intencao.json` é gravado antes do processo filho e registra versão, operação, alvo, ação, hash do snapshot e horário.
- `observado-antes.json` registra os containers Compose observados antes da ação.
- `observado-depois.json` registra os containers depois que o filho termina.
- `concluida.json` registra o status 0 e o `intencaoSha256`. A conclusão precisa corresponder à intenção original.
- `incerta.json` é gravado quando a conclusão não pode ser comprovada. Ele registra status, sinal, observação disponível e o motivo de o estado ser incerto.

As gravações usam criação exclusiva, `fsync` do arquivo e do diretório. O `verificarJournal` relê e sincroniza as conclusões e exige que toda entrada tenha intenção válida e conclusão íntegra. Qualquer `incerta.json`, entrada sem `concluida.json` ou divergência de hash bloqueia novas mutações.

A leitura de `--simular` e `--ajuda` também passa pela autorização, mas não cria intenção, observação, conclusão ou pin. `estado` imprime o alvo e as operações do journal sem gravar. `instalar-rotinas` é autorizado sob a trava, mas não cria entrada de journal. `--registrar` cria uma intenção da ação `registrar-atualizacao` e uma conclusão, sem pin.

Em `backup-banco`, `--ajuda` e `-h` alcançados pelo parser são leituras locais, sem consultar rclone, executar dump ou criar intenção. A opção `--verificar` anterior à ajuda é aceita; uma opção desconhecida anterior não se transforma em ajuda. Perfil, geração e autorização continuam obrigatórios. Backup normal e `--verificar` sem ajuda conservam a guarda de transporte.

Uma atualização só conclui com pin verificado e com o serviço da aplicação executando e saudável. As demais ações concluem depois que o filho termina com status 0 e a observação posterior é gravada. A conclusão prova que o filho terminou e que o estado observável foi registrado, não que o banco ou as migrações estejam semanticamente corretos.

## Pins

Antes de aplicar uma atualização, o controlador fixa o backup confirmado. O comando `fixar` exige que `ultimo-backup.json` aponte para um recibo confirmado versão 1, que o recibo corresponda ao alvo, ao banco, ao schema e ao destino adotados, e que os artefatos e checksums confiram. Quando há destino remoto, a verificação remota precisa estar confirmada. Sem destino remoto, `ATUALIZAR_PERMITIR_BACKUP_LOCAL=true` precisa declarar a decisão explícita.

O pin fica em `dados/pins/<uuid>/` e contém cópias dos artefatos do backup, do recibo, de `ponteiro.json` e de `pin.json`. O `pin.json` lista nome e SHA-256 de cada membro. O pin usa o mesmo UUID da operação no journal, o que permite correlacionar a atualização, o backup e a conclusão.

A retenção local do backup não remove pins. A ação `retencao` executa apenas o plano local de retenção tipada, valida os nomes dos membros e remove arquivos `frequenciapp-*` do diretório de backup conforme `BACKUP_RETER_DIAS` e `BACKUP_RETER_MINIMO`. Os pins permanecem até uma decisão administrativa. Não apagar o pin de uma atualização enquanto o backup correspondente ainda for necessário para recuperação. A restauração a partir de um pin usa `restaurar.sh` com o arquivo e o checksum do pin; o pin não substitui o ensaio de restauração.

## Trava, identidade e marcador

A identidade do alvo é a chave `trava` de 64 caracteres hexadecimais gravada em `identidade.json` na adoção. O perfil guarda essa chave e o hash do arquivo de identidade. A leitura do perfil compara o hash; a autorização exige que `SERVIDOR_ALVO_CHAVE` seja igual ao alvo, e a entrada que monta o Compose recalcula a identidade efetiva antes de usar a trava.

A trava usa a raiz registrada em `perfil.json`, conservando a raiz anterior quando existente, ou `dados/locks/operacoes-<alvo>.lock` na ausência dela, com modo 600 e proprietário root. O `trancar.sh` monta o Compose, confere a identidade e chama `travar`. A função abre o descritor 9, aplica `flock` sem espera e exporta `SERVIDOR_LOCK_HERDADO`. O controlador passa o descritor 9 para o processo filho.

O `autorizar` compara o inode e o dispositivo do descritor 9 com o arquivo de trava do perfil. O filho que chama `travar` com `SERVIDOR_LOCK_HERDADO` confere o mesmo descritor e não reabre o arquivo. Descritor ausente, trava de outro alvo ou identidade divergente encerram a operação. Não há fallback para uma trava global nem para o caminho simples quando o perfil está ativo.

O marcador `atualizacao-em-andamento.json` é um aviso grosso do fluxo de atualização. Com perfil ativo, ele é conferido no diretório de estado efetivo sob a trava e no estado legado durante a leitura do perfil; a existência bloqueia mutações. A adoção também recusa um marcador no estado legado. Sem perfil, o marcador é ignorado, para que um resíduo de uma adoção removida não bloqueie o caminho simples para sempre.

O marcador não substitui o journal. O journal registra a operação, a intenção e a conclusão; o marcador apenas sinaliza que uma atualização anterior pode estar em andamento ou incerta. Não remover o marcador enquanto o journal ou os containers não tiverem sido reconciliados.

## Filho, sinais e conclusão

O controlador inicia o filho com `/bin/bash` e o script correspondente no snapshot. O filho herda a saída padrão, a saída de erro e o descritor 9. O controlador espera o evento de encerramento e observa os containers antes de concluir.

Os sinais `SIGINT`, `SIGTERM` e `SIGHUP` recebidos pelo controlador apenas marcam a operação como interrompida. O controlador não mata o filho, não para containers e não inicia rollback. Mesmo que o filho termine com status 0, a presença de sinal impede a conclusão e gera estado incerto. Um sinal não prova que o Docker ou o banco estejam quiescentes.

Se o controlador for morto com `SIGKILL` ou o host perder energia, a intenção pode ficar sem conclusão. O filho pode continuar executando e manter a trava pelo descritor 9. Nesse caso, uma nova operação falha na trava ou no journal. O operador precisa identificar o processo remanescente, avaliar o estado dos containers e do banco e só então reconciliar.

O código interno 10 do atualizador só é aceito como no-op quando a operação está em preparação e nenhuma intenção foi criada. Ele não transforma uma falha iniciada em sucesso e não fabrica um pin.

Em qualquer falha posterior à intenção, o controlador tenta gravar `incerta.json` com o status, o sinal e a observação disponível. Se a gravação falhar, tenta um marcador mínimo `{"bloqueado":true}`. Se nem isso for possível, a intenção sem conclusão continua bloqueando. A mensagem informa que nenhum rollback ou parada automática foi autorizado. O código de saída é o do filho quando positivo; caso contrário, é 1. Erros de uso, autorização, perfil ou estado inseguro usam 78.

## Atualização

O `atualizar.sh` tem dois comportamentos:

| Situação   | Comportamento                                                                                                                                                                                        |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sem perfil | Mantém o caminho simples: backup obrigatório, validação do Compose, build ou download da imagem, aplicação e rollback de imagem e commit em falha. O marcador é ignorado.                            |
| Com perfil | Delega à entrada estável. O controlador registra journal, fixa o backup, valida o guard de migração na fonte e na imagem, aplica e exige saúde e pin antes da conclusão. Não há rollback automático. |

No modo controlador, `--simular` e `--ajuda` são leituras e não criam journal. A simulação continua sem executar `git fetch` e usa as referências locais. A entrada estável também pode ser chamada diretamente:

```bash
sudo /opt/frequenciapp-controlador/executar atualizar --simular
```

`--registrar` grava o estado atual com journal, sem pin. Uma atualização normal usa a preparação, executa o backup, fixa o pin, valida o commit e a imagem, aplica o Compose e confere a saúde.

`--permitir-migracoes` libera migrações novas. Com `MIGRAR_NA_PARTIDA=false`, a atualização também exige `ATUALIZAR_MIGRACAO_EXTERNA=true` para confirmar que a migração foi aplicada fora do entrypoint. Migrações aplicadas não são revertidas por rollback. O modo controlador registra `migracoesPossivelmenteAplicadas` como verdadeiro mesmo quando não há diff de migração, porque a imagem pode aplicar migrações pendentes.

Os modos de atualização são `auto`, `release` e `main`. `release` usa a tag estável mais recente; `main` usa `ATUALIZAR_REF`, por padrão `origin/main`. `auto` escolhe release quando a tag é compatível com o estado atual e main nos demais casos. A atualização simples grava `estado.json` com modo, referência, commit, imagem, imagem de backup e horário. Em falha, grava `falha.json` com a possibilidade de migrações aplicadas.

Quando o controlador está ativo e a atualização falha, a imagem e o commit anteriores não são iniciados automaticamente. O estado anterior continua registrado, o backup e o pin permanecem, e a recuperação é uma decisão administrativa. Usar o backup e o procedimento de restauração de [restauracao-legado.md](restauracao-legado.md); não tratar a falha como sucesso nem apagar o journal.

Para fixar a revisão de uma atualização agendada, a entrada estável aceita `atualizar --agendado --modo main --ref <SHA>` somente com 40 caracteres hexadecimais minúsculos e se o SHA for a `main` local do remoto configurado. Referências simbólicas e o uso manual de `--ref` por essa entrada são recusados. A fixação da referência não concede aprovação para migrar.

O controlador escreve a conclusão automática apenas depois de conferir a imagem saudável e persistir `concluida.json` com o SHA-256 de `migracoes-auto.json`. A leitura do journal volta a conferir esses bytes e o pin. Uma recusa registrada pelo atualizador antes da aprovação e da troca pode terminar como `abortada.json`, com código 20 e sem mensagem de sucesso, se os recursos observados permanecerem iguais. Uma falha sem essa prova ou após a aprovação continua incerta e bloqueia novas mutações.

## compose.sh e instalar-rotinas.sh

### compose.sh

| Situação   | Comportamento                                                                                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sem perfil | Executa o Compose genérico, com as opções e os arquivos do chamador.                                                                                                                                          |
| Com perfil | Aceita apenas `config`, `ps`, `images`, `version` e `logs`. Qualquer mutação, como `up`, `down`, `build`, `pull` ou `exec`, é recusada com código 78. As leituras conferem identidade e usam a trava do alvo. |

A restrição impede que uma mutação arbitrária contorne o journal, a trava e a identidade. O wrapper do checkout despacha as consultas para o `compose.sh` do snapshot ativo, com ambiente reconstruído do perfil e autorização repetida sob a trava; não executa o contrato de uma geração antiga nem abre intenção de mutação. A saída de `config` e de `logs` pode conter configuração resolvida ou dados operacionais; evitar colar essa saída em issue ou relatório.

### instalar-rotinas.sh

| Situação                                             | Comportamento                                                                                                                        |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Sem perfil e sem opções                              | Instala o cron simples, grava `/etc/cron.d/frequenciapp` e `/etc/logrotate.d/frequenciapp`, ajusta proprietários e recarrega o cron. |
| Perfil existe no caminho padrão, sem `--controlador` | Recusa a instalação simples e orienta o uso de `--controlador`.                                                                      |
| `--controlador` ou `--perfil`                        | Exige o perfil, delega à entrada estável e usa `--plano` ou `--confirmar`. Não sobrescreve cron existente e não recarrega serviço.   |
| Perfil indicado, mas ausente                         | Recusa com código 78.                                                                                                                |

A transição entre os modos exige atenção ao cron. O caminho simples grava os arquivos diretamente; o controlador usa criação exclusiva. A instalação sem colisão e a troca no mesmo destino seguem o Procedimento de adoção e troca da agenda abaixo. O perfil precisa estar fora do caminho padrão para o instalador simples aceitar a operação.

#### Procedimento de adoção e troca da agenda

Este procedimento vale para adoção, readoção e volta ao caminho simples. A reconfiguração restrita de um controlador já adotado é outro caminho: altera apenas os cinco seletores e o cron correspondente, conforme a seção de reconfiguração, sem mover prefixo, retirar agenda ou trocar perfil.

**Admissão e provas.** O `--plano` renderiza a prévia e não valida as dependências externas; a prévia sozinha nunca autoriza retirar a agenda em uso. Quando há linha `go`, a guarda de `--confirmar` roda antes de criar diretórios ou arquivos e verifica o cliente systemd efetivo, as unidades carregadas, o fragmento e o executável do notificador e os timers concorrentes parados ou desabilitados; ela não executa nem comprova a presença ou a saúde do produtor de backup. A prova do produtor de backup é independente e obrigatória: sem ela, não iniciar a troca para esse ramo. Antes de publicar, conferir o estado de `/etc/cron.d/frequenciapp`, `/etc/logrotate.d/frequenciapp` e do recibo de rotinas do perfil de destino (`dados/rotinas.json`), além de `--destino` quando informado; esse parâmetro só redireciona cron e logrotate e não é prévia, pois `--confirmar` ainda grava o recibo no perfil. A entrada Bash direta (`instalar-rotinas.sh` sem `--controlador` nem `--perfil`) não tem `--plano` e executa efeitos próprios: ajusta diretórios, donos, grupos e modos, aplica `chmod +x` nos scripts do checkout, grava cron e logrotate e recarrega o cron. Ela não é o cron de transição gerado pelo passo `agendador` do instalador e não serve como prévia de troca de perfil; só pode ser usada depois de cumprir este procedimento.

**Caminhos:**

1. **Instalação sem colisão:** o destino ainda não tem `/etc/cron.d/frequenciapp`, `/etc/logrotate.d/frequenciapp` nem o recibo de rotinas do perfil de destino. Revisar a prévia, provar os pré-requisitos externos aplicáveis e executar `--confirmar` ou o instalador do destino. A criação é exclusiva e não há agenda anterior para retirar.
2. **Troca no mesmo destino:** quando já existe agenda simples ou do controlador no destino, `--confirmar` recusa a criação exclusiva enquanto os arquivos atuais estiverem lá e não substitui a agenda. Antes de qualquer mutação, revisar `--plano` apenas como prévia, provar de forma independente os pré-requisitos externos do destino, preservar as cópias reversíveis e manter o prefixo atual recuperável. A prova independente inclui o executável e a saúde do backup quando o formato for `go`, o cliente systemd efetivo, as unidades e o notificador provisionados, os timers concorrentes parados e desabilitados, o fuso, a conta do cron, a possibilidade de usar, pelo caminho ativado, os destinos de estado, backup e log e a trava existente (logs graváveis pela conta, sem substituir a trava em uso) e a ausência de operação em curso. Sem essa prova, não iniciar a troca e manter a agenda vigente.
3. **Reconfiguração restrita:** em controlador já adotado, só os cinco seletores e o cron correspondente mudam pelo caminho restrito, sem troca de perfil e sem retirar a agenda para outra publicação.

**Preparo e drenagem da troca no mesmo destino.** Antes da primeira mutação, preservar em diretório protegido fora de `/etc/cron.d` e `/etc/logrotate.d` cópias reversíveis com bytes e hashes conferidos de `/etc/cron.d/frequenciapp`, `/etc/logrotate.d/frequenciapp`, do recibo de rotinas quando existente e dos arquivos de ambiente que definem a delegação e os cinco seletores, inclusive `/etc/frequenciapp/ops.env` (modo 600) e o arquivo que contiver `SERVIDOR_CONTROLADOR_PERFIL` ou os seletores; registrar também os valores efetivos de delegação e dos seletores. Registrar os metadados originais de dono, grupo e modo das raízes compartilhadas (`ESTADO_DIR`, `BACKUP_DIR`, `LOG_DIR`), de seu conteúdo existente e dos scripts alcançados pelo `chmod +x` que o instalador do destino possa alterar, com um plano de recomposição que reaplique somente os metadados preservados, entrada por entrada, sem `chown -R` genérico e sem substituir a trava em uso. Preservar o prefixo atual recuperável, anotando o caminho exato de arquivamento quando ele for movido e conferindo que a restauração permanece possível. Só depois das cópias e da prova, suspender novos disparos retirando os arquivos da agenda ativa do destino e aguardar a conclusão dos disparos já iniciados, incluindo processos filhos, trabalhos delegados ao Docker, operações do controlador, journal e travas; uma verificação pontual com `pgrep` não basta. Só então mover o prefixo, alterar o ambiente ou a delegação e executar a confirmação ou o instalador do destino.

**Recusa, falha parcial e sucesso.** A guarda de `--confirmar` (compatibilidade do cron com o formato vigente e, havendo linha `go`, cliente systemd, unidades, notificador e timers) roda antes de criar diretórios e arquivos. A criação exclusiva do controlador é por arquivo, na ordem `/etc/cron.d/frequenciapp`, `/etc/logrotate.d/frequenciapp` e `dados/rotinas.json`. O `instalar.sh aplicar --perfil controlador` pode já ter criado o perfil antes de recusar o cron.

Em caso de recusa ou falha, não repetir às cegas. Conferir quais arquivos, perfil e recibo foram escritos. Se um cron candidato já foi publicado no destino ativo, mesmo em instalação sem agenda anterior, suspender os disparos da agenda candidata retirando esse cron do destino e aguardar a conclusão das execuções já iniciadas antes de reconciliar os resíduos. Se nada foi publicado e a agenda anterior continua intacta, preservá-la. Se a agenda anterior já tiver sido retirada, manter os disparos suspensos durante a recuperação. Reconciliar os resíduos sem descartar o recibo anterior, quando houver.

Se a troca afetou o caminho anterior, recompor o prefixo, a delegação e os metadados preservados antes de reativar a agenda. Quando a agenda anterior era do controlador, validar `executar estado` antes de recolocar o cron. Se a recuperação estiver comprovada, restaurar as cópias da agenda que foi retirada e conferir que ela voltou a ser a efetiva. Se o resultado for incerto, manter o bloqueio.

No sucesso, conferir a agenda efetiva, as rotinas e seletores esperados, uma única fonte de agendamento ativa (sem cron antigo nem timer concorrente) e o recibo aplicável antes de descartar as cópias reversíveis.

## Readoção

A readoção é necessária quando o perfil deixou de corresponder ao ambiente. Os gatilhos são:

| Mudança                                                   | Efeito                                                                                                     | Ação                                                                 |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `docker/app/migrar.mjs`                                   | O `migradorSha256` diverge. A atualização recusa a fonte e a imagem antes de alterar o checkout principal. | Revisar a mudança, criar novo prefixo e instalar novo perfil.        |
| `app.env` ou `ops.env`                                    | O hash de configuração diverge. O perfil recusa a leitura.                                                 | Revisar a configuração, criar novo prefixo e instalar novo perfil.   |
| `COMPOSE_ARQUIVOS`, overlay ou configuração de proxy      | A lista efetiva, o snapshot ou os hashes mudam.                                                            | Revisar a topologia, criar novo prefixo e instalar novo perfil.      |
| `identidade.json`                                         | O hash ou a identidade efetiva diverge. O perfil recusa a leitura.                                         | Reconciliar a identidade, criar novo prefixo e instalar novo perfil. |
| Conta de operação ou grupos                               | O perfil recusa a leitura quando a conta deixa de ser não privilegiada.                                    | Corrigir a conta ou criar novo perfil.                               |
| Snapshot, scripts ou arquivos Compose                     | O manifesto ou o hash do arquivo diverge. O perfil recusa a leitura.                                       | Arquivar o prefixo antigo e instalar novo snapshot.                  |
| Journal incerto                                           | Toda mutação é bloqueada.                                                                                  | Reconciliar o journal antes de qualquer readoção.                    |
| Perfil ausente com `SERVIDOR_CONTROLADOR_PERFIL` definido | A operação falha com 78.                                                                                   | Restaurar o perfil ou remover a variável para voltar ao simples.     |
| Perfil presente e entrada ausente                         | A delegação falha.                                                                                         | Não recriar a entrada à mão; reinstalar ou readotar.                 |

Na atualização, as mensagens `Migrador alvo diverge do guard aprovado; adoção administrativa necessária` e `Imagem não contém o guard de migração aprovado` indicam que a readoção é necessária. A falta de readoção também aparece como `Configuração mudou; adoção explícita necessária`, `Snapshot operacional alterado`, `Identidade adotada mudou` ou `Perfil do controlador não existe`. Nenhuma dessas mensagens autoriza editar o perfil; a saída é uma nova adoção ou a volta ao caminho simples.

O prefixo existente não é sobrescrito. A readoção usa um novo prefixo, por exemplo com sufixo de data, e um novo snapshot. Antes de qualquer passo mutante, cumprir o Procedimento de adoção e troca da agenda para a troca de perfil: provar os pré-requisitos do destino, preservar as cópias reversíveis e os metadados e manter o prefixo antigo recuperável. Só então criar o novo prefixo e concluir a troca da agenda. O procedimento é:

1. Preservar o prefixo antigo e o journal, sem apagar pins ou backups.
2. Conferir que o journal antigo está conclusivo ou reconciliado.
3. Cumprir a preparação do Procedimento de adoção e troca da agenda: provar os pré-requisitos, preservar as cópias reversíveis e os metadados e manter o prefixo antigo recuperável.
4. Instalar o novo prefixo com `--plano` e `--confirmar`.
5. Executar `estado` na nova entrada e conferir a identidade.
6. Concluir a troca da agenda conforme o Procedimento de adoção e troca da agenda: suspender novos disparos retirando a agenda antiga, aguardar a drenagem, publicar a agenda do novo perfil e conferir a agenda efetiva, as rotinas, os seletores e o recibo aplicável.
7. Executar uma simulação de atualização e uma leitura de `compose.sh`.
8. Manter o prefixo antigo arquivado até a nova instalação passar por uma atualização real e por uma restauração ensaiada.

Na transição para a agenda em Go, o comando usado pelos snapshots não muda. A imagem nova mantém a entrada histórica apenas para delegar ao executável Go; não é necessário readotar o controlador só para trocar essa imagem. A troca de imagem e a reconfiguração de seletores não alteram os bytes dos wrappers já fixados. A retirada posterior da entrada depende da verificação dos snapshots ativos e elegíveis para retorno, conforme a [ADR-071](adr/071-agendas-independentes-e-timeout.md#transição-da-imagem).

Não copiar `perfil.json` entre prefixos. Não editar `migradorSha256` para forçar a atualização. O guard de migração existe para impedir que uma imagem ou um fonte diferente do adotado seja aplicada.

## Estado incerto

Um estado incerto aparece quando existe `incerta.json`, uma intenção sem `concluida.json`, uma conclusão com hash divergente, um pin ausente ou inválido, ou uma falha de observação. A mensagem `Operação incerta bloqueia mutações. Revisão administrativa obrigatória` confirma o bloqueio. A partir daí, o controlador recusa atualização, backup, restauração, retenção, instalação de rotinas e até a leitura de `estado`, porque a autorização valida o journal antes de qualquer ação.

O diagnóstico independente pelo binário Go foi retirado com o módulo antigo. Até a nova CLI de manutenção ser publicada, a inspeção de um estado incerto é feita diretamente nos arquivos do prefixo, sem executar mutações e sem editar o journal.

Se em qualquer passo a recuperação exigir retirar o perfil, a variável de delegação ou a agenda, cumprir o Procedimento de adoção e troca da agenda antes de qualquer mutação. O procedimento de diagnóstico é:

1. Não iniciar outra atualização e não apagar o journal.
2. Listar as intenções e conclusões em `dados/journal/*/` e localizar os registros sinalizados.
3. Conferir `dados/estado/estado.json`, `falha.json`, `ultimo-backup.json` e o marcador.
4. Conferir o estado dos containers e do banco. A leitura por `compose.sh` também passa pela autorização e pode estar bloqueada pelo journal; nesse caso, a inspeção direta com Docker é diagnóstico fora da garantia do controlador.
5. Identificar se há processo filho remanescente e se a trava continua presa.
6. Se a operação terminou e os dados estão consistentes, arquivar a entrada incerta em uma pasta de revisão fora de `journal/`, com registro do que foi conferido. Não editar `concluida.json` para simular sucesso.
7. Se os dados não estão consistentes, preservar o prefixo e restaurar a partir do pin ou de um backup confirmado. Como o controlador bloqueia a restauração enquanto o journal estiver incerto, a recuperação pode exigir a retirada temporária do perfil e de `SERVIDOR_CONTROLADOR_PERFIL` para usar o caminho simples; antes de retirar perfil ou variável, cumprir o Procedimento de adoção e troca da agenda, seguido de nova adoção ou da volta definitiva ao simples.
8. Depois da reconciliação, validar `estado`, `compose.sh ps`, a saúde e uma simulação de atualização.

A remoção de uma entrada incerta é uma decisão administrativa. O controlador não tem comando de aprovação, de rollback ou de limpeza automática. O journal preserva a evidência; apagá-lo elimina a possibilidade de auditoria.

## Volta ao caminho simples

A volta ao caminho simples desativa a delegação e restaura o comportamento anterior. Antes do primeiro passo mutante, seguir o Procedimento de adoção e troca da agenda: provar de forma independente os pré-requisitos do caminho simples, preservar as cópias reversíveis, registrar os metadados originais afetados e manter o prefixo recuperável. A troca no mesmo destino só pode começar com essa prova concluída e com as cópias conferidas; se a volta não puder ser preparada, manter a agenda vigente e não iniciar a volta.

A prova independente do destino inclui a conta de serviço existente e pertencente ao grupo `docker`, o Node.js 22.12 ou superior no `PATH` do cron, o daemon de cron ativo, os scripts operacionais presentes e executáveis pela conta, os ambientes válidos, o fuso coerente, o estado íntegro, a possibilidade de usar, pelo caminho simples, os destinos de estado, backup e log e a trava existente (logs graváveis pela conta, sem substituir a trava em uso), e a ausência de operação em curso. O prefixo do controlador também precisa permanecer recuperável em seu caminho de arquivamento.

Antes da primeira mutação, preservar em diretório protegido fora de `/etc/cron.d` e `/etc/logrotate.d` cópias reversíveis com bytes e hashes conferidos de `/etc/cron.d/frequenciapp`, `/etc/logrotate.d/frequenciapp`, do recibo de rotinas do perfil quando existente (`dados/rotinas.json`) e dos arquivos de ambiente que definem a delegação e os cinco seletores, inclusive `/etc/frequenciapp/ops.env` e o arquivo que contiver `SERVIDOR_CONTROLADOR_PERFIL` ou os seletores, mantendo modo 600 nos arquivos de ambiente. Registrar os valores efetivos de `SERVIDOR_CONTROLADOR_PERFIL` e dos cinco seletores de rotina e os metadados originais de dono, grupo e modo de `ESTADO_DIR`, `BACKUP_DIR`, `LOG_DIR`, de seu conteúdo existente e dos scripts alcançados pelo `chmod +x`, sem substituir a trava em uso. A entrada Bash direta do instalador simples pode executar `chown -R` e `chmod` nessas raízes antes de publicar; a recomposição em falha deve reaplicar somente os metadados preservados, entrada por entrada, sem `chown -R` genérico e sem substituir uma trava em uso.

```bash
# 0. Antes de qualquer mutação: seguir o Procedimento de adoção e troca da agenda,
# provar os pré-requisitos do caminho simples, preservar em diretório protegido
# as cópias reversíveis de cron, logrotate, recibo, ops.env e seletores, registrar
# os metadados originais das raízes compartilhadas e da trava, e anotar o caminho
# de arquivamento recuperável do prefixo.

# 1. Conferir o journal e o estado antes de mexer no perfil.
sudo /opt/frequenciapp-controlador/executar estado

# 2. Suspender novos disparos retirando do destino ativo o cron e o logrotate
# do controlador, já preservados na cópia reversível.
sudo rm -f /etc/cron.d/frequenciapp /etc/logrotate.d/frequenciapp

# 3. Aguardar e comprovar a conclusão dos disparos já iniciados, incluindo
# processos filhos, trabalhos delegados ao Docker, operações do controlador,
# journal e travas. Repetir a verificação até a quiescência; uma consulta pontual
# com pgrep é apenas complementar e não basta como prova.
pgrep -af 'frequenciapp-controlador' || true

# 4. Arquivar o prefixo inteiro em diretório recuperável, sem apagar dados.
# Anotar o caminho exato do arquivamento para a restauração.
sudo mv /opt/frequenciapp-controlador \
  "/var/backups/frequenciapp-controlador-$(date -u +%Y%m%dT%H%M%SZ)"

# 5. Remover a variável do ambiente de operação da cópia ativa, preservando a cópia reversível.
sudo sed -i '/^SERVIDOR_CONTROLADOR_PERFIL=/d' /etc/frequenciapp/ops.env

# 6. Instalar o cron simples somente depois dos pré-requisitos provados e da drenagem.
sudo scripts/servidor/instalar-rotinas.sh
```

O `sed` altera `ops.env`; revisar o arquivo antes e depois, mantendo modo 600. Se a variável estiver definida no shell, em um script ou em outro arquivo de ambiente, removê-la também. O `atualizar.sh` relê a configuração depois de carregar o ambiente e voltaria a delegar se `SERVIDOR_CONTROLADOR_PERFIL` permanecesse.

Se a instalação simples recusar ou falhar, inclusive depois de gravar apenas um dos arquivos ou alterar metadados das raízes, seguir o tratamento de falha do [procedimento central](#procedimento-de-adoção-e-troca-da-agenda) antes de repetir o instalador. Se o cron simples chegou ao destino ativo, suspender seus disparos e aguardar as execuções iniciadas antes de reconciliar os resíduos. Conferir quais arquivos, perfil, recibo e metadados foram alterados, sem descartar o recibo anterior preservado. Restaurar primeiro o prefixo arquivado para `/opt/frequenciapp-controlador` e a configuração de delegação, reaplicando somente os metadados originais preservados, entrada por entrada, sem `chown -R` genérico e sem substituir a trava em uso. Validar `executar estado` com o controlador anterior restaurado antes de reativar seu cron; se o resultado for incerto, manter o bloqueio. Só então restaurar as cópias de `/etc/cron.d/frequenciapp` e `/etc/logrotate.d/frequenciapp` e conferir que a agenda anterior voltou a funcionar.

O que retirar, na ordem do [procedimento central](#procedimento-de-adoção-e-troca-da-agenda):

- Os arquivos `/etc/cron.d/frequenciapp` e `/etc/logrotate.d/frequenciapp` do controlador, que são substituídos pelo instalador simples.
- O perfil do caminho padrão, por arquivamento recuperável do prefixo ou remoção de `perfil.json`.
- O marcador `atualizacao-em-andamento.json` somente depois de reconciliar a operação. O caminho simples o ignora, mas uma adoção futura o recusaria.

O que preservar:

- As cópias reversíveis de `/etc/cron.d/frequenciapp`, `/etc/logrotate.d/frequenciapp`, do recibo de rotinas quando existente e dos arquivos de ambiente que definem a delegação e os seletores, mantidas até a validação da volta.
- Os metadados originais de dono, grupo e modo das raízes compartilhadas, de seu conteúdo existente, dos scripts alcançados e da trava em uso, até a validação da volta.
- `/etc/frequenciapp`, incluindo `app.env`, `ops.env` e `identidade.json`.
- O estado simples em `/var/lib/frequenciapp`, quando existir.
- O estado do controlador dentro do prefixo arquivado, incluindo `estado`, `journal`, `pins`, `backups`, `logs` e `dados/rotinas.json`.
- Os backups em `/var/backups/frequenciapp`, os recibos, o catálogo e o último backup confirmado.
- O prefixo antigo, pelo menos até a nova instalação e uma restauração ensaiada.

A validação depois da volta:

```bash
sudo env -u SERVIDOR_CONTROLADOR_PERFIL scripts/servidor/atualizar.sh --simular
sudo scripts/servidor/compose.sh ps
curl -fsS https://exemplo.invalid/api/saude
```

Substituir `https://exemplo.invalid/api/saude` pelo endereço real de saúde da instalação. Conferir também se `/etc/cron.d/frequenciapp` aponta para os scripts do checkout, e não para a entrada arquivada, se as rotinas e os seletores esperados estão presentes, se há uma única fonte de agendamento ativa, sem o cron do controlador nem timer concorrente, e se o recibo do controlador permanece preservado no prefixo arquivado antes de descartar as cópias reversíveis. A ausência da conta de serviço é um pré-requisito que precisa ser corrigido antes de iniciar a troca; depois de uma falha, seguir a restauração descrita acima em vez de repetir o instalador simples.

## Limites

O controlador é proteção cooperativa. Ele organiza e registra operações, mas não impede um ator com privilégio equivalente de contorná-lo:

- Root pode ler e alterar o perfil, o snapshot, o journal, os pins, o cron e os binários; pode executar Docker e trocar a imagem em uso.
- O administrador do banco pode aplicar migrações, alterar dados, trocar roles ou apagar tabelas fora do controlador. O journal só registra o que passou pela entrada estável.
- O grupo `docker` equivale a root no host. Quem pertence ao grupo pode criar containers privilegiados, montar o sistema de arquivos, alterar volumes, falsificar labels e substituir imagens.
- O acesso direto a `/var/run/docker.sock`, a um `DOCKER_HOST` externo ou a outro daemon contorna a identidade, a trava e o journal. O controlador remove `DOCKER_HOST` e `DOCKER_CONTEXT` do ambiente dos filhos, mas não impede o acesso fora dele.
- Os pins e o journal são locais. Um ator com root pode alterar ambos. O backup remoto com GPG ou age protege a cópia em repouso e o transporte, não o estado do controlador.
- A validação do operador, dos caminhos e do socket na adoção e nas leituras do perfil é preventiva. Ela não substitui sudoers, SSH, firewall, SELinux, AppArmor, auditd, política de containers ou controle de acesso ao daemon.

O controlador também não é um sistema de alta disponibilidade. A trava é local ao host, não coordena réplicas e não transforma uma falha de energia em operação concluída. O ensaio de restauração e a cópia remota continuam necessários.

## Checklists

### Adoção

- [ ] O [procedimento de adoção e troca da agenda](#procedimento-de-adoção-e-troca-da-agenda) foi seguido antes de qualquer mutação: o caminho aplicável foi identificado, os pré-requisitos foram provados de forma independente e as cópias e os metadados foram preservados. Na troca no mesmo destino, os novos disparos foram suspensos, as execuções já iniciadas foram drenadas e só então o prefixo ou o ambiente mudou, quando necessário.
- [ ] A identidade Compose foi adotada e confere com os recursos atuais.
- [ ] O checkout, os metadados Git e a configuração pertencem a root e não têm escrita de grupo ou de outras contas.
- [ ] `app.env`, `ops.env` e `identidade.json` estão em modo 600.
- [ ] A conta de operação não é root e não tem grupos administrativos nem escrita no socket Docker.
- [ ] O banco é interno ao Compose e as três variáveis de URL estão ausentes.
- [ ] A lista Compose e o overlay respeitam a política da flag de observabilidade.
- [ ] O snapshot contém o overlay, `infra/observabilidade/**` e as configurações do proxy quando aplicáveis.
- [ ] O estado legado não tem marcador, falha indeterminada ou journal não vazio.
- [ ] Há Node.js, Docker, Git, `flock`, `jq` e espaço para snapshot, worktree e pins.
- [ ] O plano do `instalar-controlador.sh` foi revisado e o prefixo ainda não existe.
- [ ] A entrada `executar estado` responde.
- [ ] A confirmação do destino foi aplicada ou, em caso de falha, os resíduos foram reconciliados e a agenda anterior restaurada quando existente, com validação de `executar estado`; a agenda efetiva, as rotinas e seletores esperados, a fonte ativa única e o recibo aplicável foram conferidos.
- [ ] Uma simulação de atualização e uma leitura de `compose.sh` funcionam.

### Operação

- [ ] O backup confirmado existe e o destino remoto está verificado, ou a decisão de backup local está explícita.
- [ ] O journal está conclusivo e `estado` responde antes da atualização.
- [ ] A simulação foi revisada; migrações novas exigem `--permitir-migracoes` e revisão.
- [ ] A atualização não foi interrompida por sinal, e o filho terminou com status 0.
- [ ] A aplicação está saudável e o pin da operação foi verificado.
- [ ] `estado.json`, `falha.json` e `ultimo-backup.json` foram conferidos depois da operação.
- [ ] O cron aponta para a entrada estável e os logs estão no diretório do perfil.
- [ ] A retenção local não removeu pins e o backup mais recente continua íntegro.

### Diagnóstico

- [ ] Antes de retirar perfil, variável de delegação ou agenda, o Procedimento de adoção e troca da agenda foi seguido.
- [ ] O journal e os arquivos de estado foram conferidos diretamente, sem executar mutação.
- [ ] As entradas de `dados/journal/*/` foram listadas, com `intencao.json`, `concluida.json` e `incerta.json`.
- [ ] O marcador `atualizacao-em-andamento.json` foi localizado no estado efetivo e no estado legado.
- [ ] `compose.sh ps`, a saúde, os logs e o estado do banco foram conferidos.
- [ ] Processos remanescentes e a trava foram verificados.
- [ ] O `migradorSha256` foi comparado entre a fonte, a imagem e o perfil.
- [ ] A configuração, a identidade e o snapshot foram comparados com os hashes do perfil.
- [ ] A recuperação por pin ou backup foi considerada antes de remover qualquer evidência.

### Reversão

- [ ] O Procedimento de adoção e troca da agenda foi seguido antes da primeira mutação: pré-requisitos do caminho simples provados, cópias reversíveis de cron, logrotate, recibo, ambiente e seletores conferidas, metadados originais das raízes compartilhadas, do conteúdo existente, dos scripts alcançados e da trava registrados, e novos disparos suspensos com drenagem comprovada.
- [ ] O journal foi lido e não há operação em curso.
- [ ] O prefixo inteiro foi arquivado, sem apagar journal, pins ou backups.
- [ ] Em falha, os resíduos foram reconciliados, o prefixo, a delegação, os metadados e a agenda anterior foram restaurados, e `executar estado` foi validado antes de reativar o cron.
- [ ] `SERVIDOR_CONTROLADOR_PERFIL` foi removido de `ops.env`, do shell e dos scripts.
- [ ] O cron do controlador foi substituído pelo cron simples seguindo o Procedimento de adoção e troca da agenda, com cópia reversível da agenda anterior conferida antes da retirada.
- [ ] O marcador foi reconciliado ou preservado para revisão.
- [ ] `atualizar.sh --simular`, `compose.sh ps` e a saúde pública funcionam sem o perfil.
- [ ] O prefixo arquivado continua disponível para auditoria e restauração.

## Testes em Docker

Os testes do controlador são separados da suíte padrão do servidor:

```bash
pnpm run test:servidor:controlador
```

O comando executa `node --test tests/servidor/controlador/*.test.mjs` e `bash tests/servidor/perfis.sh`. O smoke de `operacional-minimo.test.mjs` instala o controlador, consulta o estado, simula uma atualização delegada, gera o plano de cron e volta ao caminho simples. `reconfigurar-rotinas.test.mjs` e `instalador.test.mjs` verificam a reconfiguração administrativa e a integração pública do instalador, incluindo persistência, retomada e recusas. Esses testes exigem root interno isolado e ausência de `/var/run/docker.sock`; não pertencem a `test:instalador:unit`. O smoke antigo continua pulado fora de root, mas a fixture administrativa recusa esse ambiente em vez de produzir aprovação parcial.

`tests/servidor/perfis.sh` verifica que o controlador é opt-in, que o marcador não bloqueia o caminho simples sem perfil, que o Compose simples continua funcionando, que a delegação usa a entrada estável, que o instalador simples recusa um perfil existente e que a volta ao simples funciona. O ensaio também pode ser executado isoladamente:

```bash
bash tests/servidor/perfis.sh
```

As receitas canônicas de contexto, build e execução ficam nos jobs `unidade` e `controlador` de [instalador.yml](../.github/workflows/instalador.yml) e em [Dockerfile](../tests/servidor/controlador/Dockerfile). O `git archive` seleciona somente fontes públicas versionadas, incluindo `src/infra/schema-postgres.mjs`, exigido pelo `COPY` e pelo validador do banco. A receita testa a revisão commitada, não alterações locais pendentes; não copiar indiscriminadamente o checkout, `.git`, ambientes ou autenticação.

A imagem prepara Node 26, Git, Bash, `flock`, OpenSSL, GnuPG, jq e os rclones compatível e legado. A preparação pode baixar pacotes e artefatos conferidos por hash; o runtime não tem rede, socket Docker, binds ou portas publicadas. As etapas administrativas usam root apenas interno, `cap-drop ALL` e somente CHOWN, FOWNER, SETUID e SETGID, sem DAC_OVERRIDE ou modo privilegiado. A unidade usa UID 1000 sem capacidades. Todos usam rootfs somente leitura, IPC privado, NoNewPrivs, 2 CPUs, 2 GiB de memória, 512 PIDs e tmpfs executáveis `/scratch` de 4 GiB e `/tmp` de 256 MiB. A umask é 077 no controlador e 022 no Git administrativo.

Os testes usam ferramentas e guardas reais, mas I/O Docker e Dropbox sintético. O resultado não comprova serviços, DNS, OAuth, transporte remoto ou recuperação PostgreSQL reais. Uma imagem de ferramentas preparada separadamente não comprova o build exato da receita Debian com apt e downloads; esse gate precisa de evidência própria.

A validação de servidor cobre sintaxe, ShellCheck dos scripts e do controlador, configuração Compose, Caddy e Nginx:

```bash
pnpm run servidor:validar
```

Essa validação precisa de Docker CLI e do socket montado no contêiner de ferramentas. Ela não faz parte de `test:servidor:controlador`. A suíte padrão `pnpm run test:servidor` continua sem os testes do controlador.

Para a documentação, executar `pnpm run format:check` e o teste editorial:

```bash
pnpm exec vitest run tests/unidade/interface/texto-editorial.test.ts
```

Registrar, para cada ensaio, a imagem, o comando, o código de saída e o caminho do log. Nenhum ensaio usa dados reais, domínio real ou credencial de produção.

## Referências

- [ADR-065](adr/065-atualizacao-e-recuperacao-verificaveis.md)
- [ADR-067](adr/067-identidade-operacional-e-travas.md)
- [Auto-hospedagem](auto-hospedagem.md)
- [Backup do servidor](backup-servidor.md)
- [Restauração do backup legado](restauracao-legado.md)
- [Operação](operacao.md)
- [Testes](testes.md)
