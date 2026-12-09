<!-- Registra a entrega inativa do backup Go e os critérios para um corte futuro. -->

# Serviço e timer Go: entrega inativa

O par `frequenciapp-manutencao-go-backup.service` e `.timer` prepara somente o backup agendado do banco. Fica nesta pasta, fora do instalador e do diretório de unidades do sistema. Não substitui o agendador vigente. Nenhum perfil, marcador de ativação, broker, credencial ou configuração de autorização é distribuído.

## Contrato revisado

- O timer tem um disparo por dia às **02:30 em `America/Fortaleza`**, padrão do backup do banco no repositório. Não repõe disparos perdidos nem agenda tentativas adicionais. O horário efetivo de uma instalação pode ser diferente. O timer só acordaria o serviço: a rotina Go decide sob a trava usando o fuso, a janela aprovada e o histórico do journal. Uma futura janela deve conter o disparo e ter margem para atrasos; não há janela autorizada nesta entrega.
- As duas unidades recusam partida manual e exigem a existência de `/etc/frequenciapp/manutencao-go/agendamento-autorizado`. Não têm seção `[Install]` nem vínculos para `timers.target`, e o marcador não é fornecido. A condição de arquivo é só uma intertrava contra ativação acidental, não prova de origem, integridade ou autoridade. Não criar o marcador nem remover as guardas para testar.
- O serviço chamaria `/usr/local/libexec/frequenciapp/frequenciapp-manutencao-supervisor backup agendado`, com ambiente vazio desde o `exec` do supervisor, sem shell, variáveis operacionais, arquivo de ambiente ou entrada interativa. O binário estático, o arquivo da unidade, os ancestrais e eventuais sobreposições têm de ficar sob custódia administrativa, fora do checkout e sem escrita por operador ou candidato. A identidade UID 0 é exigida pelo [supervisor](../internal/lancador/README.md), não uma concessão ao operador. A unidade não tem capacidades adicionais, comandos de pré ou pós-execução, reinício automático nem notificação que desvie ao legado.
- O modelo inativo restringe o sistema de arquivos a leitura fora dos espaços temporários isolados, oculta os diretórios pessoais, separa a rede e bloqueia as chamadas de socket. Não libera as raízes operacionais para escrita, o socket PostgreSQL, Docker, Dropbox nem acesso por grupos suplementares configurados na unidade. Essa é uma configuração de preparação, não o perfil de execução produtivo. O código normal também recusa escrita mesmo com perfil válido: o verificador independente não está ligado. Uma recusa não deve ser transformada em sucesso nem encaminhada a outro executor.

## Par candidato do backup agendado

`frequenciapp-manutencao-backup.service` e `.timer` são o novo par candidato. Não substituem o par inativo `frequenciapp-manutencao-go-backup.*` nem o agendador vigente. O serviço chama apenas `/usr/local/libexec/frequenciapp/frequenciapp-lancador-backup backup agendado`; o lançador lê os descritores herdados antes de limpar o ambiente do executor; o lançador inicia o executor em UID/GID dedicados, sem capacidades e sem escrita no journal ou no catálogo. O candidato recusa qualquer outro pedido. O timer diário às 02:30 em `America/Fortaleza` não repõe disparos e não tem vínculo com `timers.target`. O marcador `agendamento-backup-candidato` é só uma intertrava e não é distribuído. Quando o marcador de formato do backup é `go`, o instalador grava este par em `/etc/systemd/system` no lugar do par legado `frequenciapp-backup-banco.service/.timer` e o cron passa a chamar a entrada candidata. O instalador não habilita o timer candidato, não cria o marcador e não provisiona os binários nem as unidades companheiras; a ativação continua sendo o gate operacional do corte.

O serviço candidato precisa de `CAP_SETUID`, `CAP_SETGID` e `CAP_SETPCAP` apenas no lançador, que também é o escritor restrito de intenção/desfecho. Ele herda os listeners de `frequenciapp-prova.socket` e `frequenciapp-journal.socket` e recebe o listener de `frequenciapp-catalogo.socket` pelo custodiante. O `frequenciapp-prova.socket` aponta para uma unidade de recusa: uma conexão isolada nunca inicia o backup. O lançador valida diretório, nome, modo, dono e prontidão antes de usar cada listener; o cliente autentica o respondente por desafio assinado com chave pinada. `SO_PEERCRED` sozinho não é prova em listener herdado.

O journal é `0750 root:frequenciapp-custodia`, com intenção/desfecho `0640`; o executor entra no grupo para ler, mas não tem escrita. O lançador publica exatamente os bytes canônicos depois de validar alvo, tentativa e desfecho. A dependência de custódia fica em `/var/lib/frequenciapp/custodia`, `0750 root:frequenciapp-custodia`, com registro `0640`; o lançador grava a intenção e a dependência antes de confirmar a partida, e a autorização de publicação fica em registro separado. A publicação do catálogo usa chamada separada e o custodiante só publica depois de consultar o guardião da trava.

O guardião precisa da unidade fixada em `unidade` no seu JSON e da política D-Bus `org.frequenciapp.guardiao.conf` para consultar `DumpFileDescriptorStore` no próprio store. O método é negado ao UID não-root pela política padrão; a política específica precisa ser instalada com a unidade. O guardião não usa a política para ampliar acesso a outras unidades.

## Guardião e custodiante

`frequenciapp-guardiao-trava.service` roda em processo e UID dedicados, herda `frequenciapp-guardiao.socket`, adquire o `flock` do inode pinado e envia uma cópia ao FileDescriptorStore (`FileDescriptorStoreMax=1`, `FileDescriptorStorePreserve=yes`, `Type=notify`). Só ele e o gerenciador retêm o descritor; executor e custodiante não recebem cópia. No reinício ele valida o descritor herdado contra o pino e nunca reabre a trava para simular continuidade. Se a última referência for perdida, grava estado durável de continuidade perdida, bloqueia escrita do candidato e preserva a pendência.

`frequenciapp-custodiar-catalogo.service` é a unidade companion inativa, com UID dedicado, sem `[Install]` e sem capacidades. Ela lê `/etc/frequenciapp/custodia/custodiante.json` (`0600`, dono do UID dedicado), que fixa listener, catálogo, journal, guardião, UIDs/GIDs, pinos de dispositivo/inode e chave pública do guardião. O custodiante autentica o executor por `SO_PEERCRED`, autentica o guardião por desafio assinado e publica o catálogo por temporário + link exclusivo. O executor entra no grupo `frequenciapp-custodia` para ler o socket e o journal, mas o catálogo permanece somente leitura para ele. O custodiante não escreve no journal nem avança piso.

## Matriz de identidades e grupos

| Papel       | UID/GID                                 | Lê                                    | Escreve                                     |
| ----------- | --------------------------------------- | ------------------------------------- | ------------------------------------------- |
| lançador    | root, caps SETUID/SETGID/SETPCAP        | journal, prova, catálogo (socket)     | journal, prova, `/run/frequenciapp/journal` |
| executor    | dedicado, sem caps                      | journal, sockets, banco, cópia, token | cópia e destino Dropbox                     |
| guardião    | dedicado, grupo `frequenciapp-trava`    | inode da trava e estado próprio       | estado de continuidade perdida              |
| custodiante | dedicado, grupo `frequenciapp-custodia` | journal, catálogo, socket             | catálogo                                    |
| helper      | dedicado                                | artefato e fixtures da prova          | temporário da prova                         |

As chaves privadas de serviço ficam fora do alcance do executor. Diretórios ancestrais exigem apenas travessia; onde não há escrita de grupo, o modo não concede escrita. O `frequenciapp-trava` deve ter travessia e leitura do arquivo `0640` pelo guardião.

## Validação sem instalar nem iniciar serviços

Na raiz do módulo `infra/servidor/manutencao`, em Linux de ensaio com Go 1.26, Python 3, `readelf`, dados IANA e `systemd-analyze` com suporte a `verify --root`, use ferramentas já disponíveis e um scratch privado fora do repositório. Não é necessário rodar como root.

```bash
scratch=$(mktemp -d "${TMPDIR:?Definir scratch fora do checkout}/fa-go-unidades.XXXXXXXX")
GOTOOLCHAIN=local GOENV=off GOWORK=off GOPROXY=off GOSUMDB=off CGO_ENABLED=0 \
  go build -trimpath -o "$scratch/supervisor" ./cmd/frequenciapp-manutencao-supervisor
python3 servico/validar-inativo.py "$scratch/supervisor" "$scratch"

GOTOOLCHAIN=local GOENV=off GOWORK=off GOPROXY=off GOSUMDB=off CGO_ENABLED=0 \
  go build -trimpath -o "$scratch/candidato" ./cmd/frequenciapp-manutencao-backup
GOTOOLCHAIN=local GOENV=off GOWORK=off GOPROXY=off GOSUMDB=off CGO_ENABLED=0 \
  go build -trimpath -o "$scratch/helper" ./cmd/frequenciapp-provar-geracao
GOTOOLCHAIN=local GOENV=off GOWORK=off GOPROXY=off GOSUMDB=off CGO_ENABLED=0 \
  go build -trimpath -o "$scratch/lancador" ./cmd/frequenciapp-lancador-backup
GOTOOLCHAIN=local GOENV=off GOWORK=off GOPROXY=off GOSUMDB=off CGO_ENABLED=0 \
  go build -trimpath -o "$scratch/custodia" ./cmd/frequenciapp-custodiar-catalogo
GOTOOLCHAIN=local GOENV=off GOWORK=off GOPROXY=off GOSUMDB=off CGO_ENABLED=0 \
  go build -trimpath -o "$scratch/guardiao" ./cmd/frequenciapp-guardiao-trava
python3 servico/validar-candidato.py "$scratch/candidato" "$scratch/lancador" "$scratch/helper" "$scratch/custodia" "$scratch/guardiao" "$scratch"
```

O validador copia os arquivos e executáveis para uma raiz temporária, confere o vínculo timer/serviço, as guardas e a invocação fixa, verifica as unidades com o analisador do systemd e calcula dois disparos civis em UTC. As únicas dependências de unidade na raiz são alvos padrão sintéticos. Nenhum dos executáveis projetados é iniciado e nenhum gerenciador do host é acionado. Isso verifica o artefato inativo; não comprova sandbox em funcionamento, entrega no horário, acesso ao banco, cópia recuperável, continuidade do journal nem autoridade de operação.

## Inventário de corte a confirmar no alvo

- **Cron simples** (`scripts/servidor/instalar-rotinas.sh`): `/etc/cron.d/frequenciapp` pode chamar `backup-banco.sh` pela conta de implantação com acesso a Docker. Com formato `go`, o próprio script gera uma única linha para a entrada candidata desta pasta, depois de conferir o `/usr/bin/systemctl` efetivo acessível, as unidades provisionadas e carregadas, o executável do notificador e os timers concorrentes parados e desabilitados; sem isso, recusa preservando o cron vigente. A custódia das áreas protegidas segue o formato: em `go`, a preparação do script não altera dono nem modo, esteja o backup habilitado ou não.
- **Cron do controlador** (`scripts/servidor/controlador/cron.mjs`): o mesmo cron pode chamar `executar backup-banco` como root, normalmente em `/opt/frequenciapp-controlador/executar`. Registrar o prefixo adotado e o recibo de rotinas; uma reconfiguração pode recriar a entrada. Com formato `go`, a geração troca essa entrada pela única linha da entrada candidata via `systemctl start --wait`.
- **Systemd do instalador** (`scripts/instalador/passos/agendador.mjs`): `frequenciapp-backup-banco.timer` e `.service`, inclusive links, sobreposições e `frequenciapp-falha@.service`. Conferir os IDs efetivos, o último disparo e os trabalhos já enfileirados. Com formato `go`, o instalador remove esse par legado e grava o par candidato `frequenciapp-manutencao-backup.service/.timer`, sem habilitá-lo.
- **Outros chamadores do backup**: `atualizar.sh`, `restaurar.sh`, `dropbox-autoridade.mjs` e as etapas do instalador de backup inicial, canal e operação podem chamar `backup-banco.sh`. Conferir comandos manuais do controlador, permissões efetivas e consumidores de `ultimo-backup.json`, catálogo, recibos e pins. Os formatos e a disponibilidade desses conjuntos não são substituídos pela nova agenda.
- **Entradas fora do repositório**: inventariar crontabs de root e da conta de implantação, timers, automações externas, processos filhos, acessos diretos ao Docker e PostgreSQL e regras de elevação que possam disparar ou recriar um escritor. Não presumir a ausência desses caminhos.

A agenda da aplicação, o backup de planilhas, a renovação de certificado e os alvos Kubernetes não migram para este timer. Atualização e restauração também não migram; se dependerem do backup legado, são bloqueios do corte até a compatibilidade e a separação de autoridades serem provadas. Não retirar o arquivo de cron inteiro nem desativar serviços compartilhados para migrar apenas o backup do banco.

## Condições para uma adoção futura

1. Aprovar separadamente o alvo, a janela, os destinos e a política de uma tentativa por dia. Fixar a revisão, os bytes e a custódia do supervisor e das unidades efetivas. Qualificar a identidade real do banco, o socket privado compatível com os pinos e uma cópia recuperável nos destinos exigidos. O supervisor atual só oferece o backup local pelo caminho GPG; não satisfaz por si só uma política que exija Dropbox.
2. Registrar como base o dispositivo/inode da trava existente e os caminhos e hashes do estado, backups, recibos e pins. Não recriar a trava nem reconstruir o catálogo para simular continuidade. Definir a autoridade que preserva o piso do journal fora da escrita dos executores e verifica sob o mesmo `flock` identidade, ausência de pendência, revogação persistente e drenagem do legado, incluindo requisições delegadas. A desativação do agendador e a trava livre não provam nenhuma dessas duas últimas condições.
3. Qualificar em ensaio uma unidade operacional separadamente revisada, com acesso somente aos recursos pinados. O perfil terá de permitir apenas o socket do banco e as áreas necessárias de trava, journal, cópia e cifra, sem acesso direto ao Docker ou às credenciais do legado. Provar o comportamento do verificador real, as guardas da janela, as recusas sem efeito e o corte sem dois escritores. Preparar a reversão preservando journals, pinos e backups.
4. Somente em uma janela autorizada, parar a admissão de novos efeitos legados, drenar e comprovar a revogação. Com a autoridade verificada, publicar a política ativa explicitamente e verificar a execução e o backup pelo desfecho e pelos artefatos, não só pela lista de timers. Ante resultado incerto, suspender novas admissões e reconciliar sem repetir o efeito. Não reativar automaticamente o legado: a reversão requer revogar e drenar o novo executor, conferir a continuidade e reconciliar as pendências primeiro.

## Entrada do cron

`frequenciapp-manutencao-backup-entrada.service` é uma unidade `Type=oneshot` sem comando de backup: ela tem `Requires=` e `After=` da unidade principal e executa apenas `/usr/bin/true` depois que a principal terminar. O cron usa `systemctl start --wait` dessa entrada. Com formato `go`, tanto o cron simples do instalador quanto o cron do controlador geram exatamente essa linha, uma única vez, e nenhuma linha do produtor legado. A unidade principal continua sendo a única com o `ExecStart` do backup e com `RefuseManualStart=yes`. O ensaio precisa confirmar que a falha da principal chega ao cron; se o `systemctl` não propagar o resultado de forma confiável, um adaptador mínimo consulta `Result`/`ActiveState` da principal e devolve código não-zero, sem duplicar o comando. A evidência do ensaio precisa estar vinculada ao disparo atual: instante de início registrado antes do disparo, conjunto novo com instante posterior a esse início e resultado da invocação da unidade principal correspondente ao mesmo disparo; saída zero da entrada isolada ou um `Result` de invocação anterior não comprovam backup novo. O serviço principal declara `OnFailure=frequenciapp-falha@%n` para o alerta de falha pelo notificador instalado.

## Ativação e notificações

As unidades usam `ExecStart` direto, sem `env -i`. O `env -i` apagaria `LISTEN_FDS`, `LISTEN_PID`, `LISTEN_FDNAMES` e `NOTIFY_SOCKET` antes da leitura. Cada serviço captura o endereço de notificação e valida os descritores herdados antes de qualquer limpeza; o executor continua recebendo apenas o ambiente construído pelo lançador.

`FDSTORE=1` é enviado como campo da mensagem `sd_notify`, não lido do ambiente. O guardião envia o descritor pelo notificador capturado e prova a retenção pelo D-Bus.

## Candidato inativo

O binário normal do candidato não consegue escrever: a entrada do lançador recusa antes da composição e do executor, e os servidores do journal e do catálogo recusam intenção, desfecho e publicação antes de qualquer byte. O caminho positivo existe apenas em testes internos; não há configuração, marcador ou variável de ambiente que o habilite. O assinador, as duas decisões e a guarda final são requisitos da ativação.

O guardião usa autorização inicial, preparação durável e sessão. Perda de continuidade não emite `READY=1`, preserva a pendência e sai com código 78; a unidade usa `RestartPreventExitStatus=78`.
