<!-- Documenta os recortes verificáveis da manutenção em Go. -->

# Manutenção em Go

Este módulo reúne o código da nova manutenção da instalação Docker Compose. O comando de diagnóstico fica em `cmd/frequenciapp-manutencao`; a CLI de laboratório fica no binário separado `cmd/frequenciapp-manutencao-lab`. A leitura dos retratos e do estado de um perfil Compose fica em `internal/diagnostico`. O supervisor one-shot é um binário separado e não autoriza operação na instalação real. As entradas legadas que ainda executam ou autorizam escrita permanecem inalteradas.

O mapa de contextos, a direção das dependências e os fluxos estão em [ARQUITETURA.md](ARQUITETURA.md). Os termos do domínio estão em [GLOSSARIO.md](GLOSSARIO.md). A pesquisa de Go que orientou a reorganização está em [docs/pesquisa-go-refatoracao.md](docs/pesquisa-go-refatoracao.md).

## CLI operacional em laboratório

O binário separado `frequenciapp-manutencao-lab` oferece os comandos
operacionais `situacao`, `backup criar`, `backup listar`, `backup verificar`,
`backup conciliar`, `restaurar` e `versao`. O contrato detalhado, os códigos de saída e o perfil de
laboratório estão em [docs/cli-manutencao.md](docs/cli-manutencao.md).

Os comandos operacionais são inertes fora de um perfil de laboratório
provisionado. Eles não agendam, não instalam, não atualizam, não retêm, não
promovem o motor, não acessam Dropbox real e não restauram produção. Os
comandos de diagnóstico anteriores continuam com o mesmo contrato.

## Diagnóstico local

Compile em Linux com Go 1.26. O job `manutencao-go` no workflow `Servidor` fixa a versão 1.26.11, verifica formatação, executa os testes sem serviços externos, roda `go vet` e compila os dois binários sem dependências externas. O job `manutencao-go-compose` é separado e executa o ensaio da troca em runner descartável. Nenhum dos dois implanta a aplicação.

```bash
cd infra/servidor/manutencao
GOTOOLCHAIN=local go test ./...
GOTOOLCHAIN=local go test -tags=integration ./internal/compose
CGO_ENABLED=0 GOTOOLCHAIN=local go build -trimpath -o frequenciapp-manutencao ./cmd/frequenciapp-manutencao
GOTOOLCHAIN=local go build -o frequenciapp-manutencao-supervisor ./cmd/frequenciapp-manutencao-supervisor
```

Os ensaios de Compose usam `//go:build integration` e rodam no job `manutencao-go-integracao`. O `go test ./...` padrão não compila esse harness. A movimentação física para `tests/integracao/compose` e o agrupamento dos arquivos `engine_*` ficam para R2c.

- `estado --alvo HASH [--prefixo DIRETORIO]`: lê o perfil `compose-host` v1 ou v2, o journal, os pins e os marcadores no estado efetivo e no estado legado. O padrão é `/opt/frequenciapp-controlador`. O hash esperado vem do registro confiável da adoção, não do perfil examinado. Use um binário estático revisado, provisionado fora do checkout. O comando não chama o controlador antigo, não usa Docker, não adquire a trava e não valida a autorização para escrever. Veja o [procedimento de diagnóstico](../../../docs/controlador-manutencao.md#estado-incerto).
- `status --diretorio DIRETORIO --alvo HASH`: confere o retrato exportado de `perfil.json`, `dados/journal`, `dados/pins` e, quando copiados, marcadores em `dados/estado` ou `estado-legado`. Não segue caminhos do perfil para o ambiente ativo. A prova de exclusão mútua, autoridade administrativa e consistência da exportação pertence ao produtor do retrato. Nos dois comandos, conclusões com aprovação automática de migração e encerramentos especiais são sinalizadas como não verificadas.
- `status-go --diretorio JOURNAL_EXPORTADO --alvo HASH [--ancora-sha256 HASH]`: lê a exportação privada e estável do journal do motor Go. Confere vínculos entre intenção e desfecho, e a cadeia de qualificação quando houver âncora. Obtenha o hash da âncora de configuração confiável, não da exportação. O comando não adquire trava, não reconcilia pendências e não verifica a continuidade do histórico fora do retrato.
- `comparar-compose --base ARQUIVO --alvo ARQUIVO`: compara dois modelos JSON resolvidos. A imagem do `app` é comparada separadamente; valores vazios de `FILA_TIPOS_HABILITADOS`, `NOMINATIM_URL` e `OSRM_URL` equivalem à ausência no ambiente do app. Não resolve Compose, não inspeciona containers e não atesta imagens nem segurança de implantação.
- `planejar-atualizacao --compose-base ARQUIVO --compose-alvo ARQUIVO --inventario ARQUIVO`: acrescenta o diagnóstico de migrações. O inventário JSON contém `base`, `alvo` e `historico`. Cada revisão contém `revisao`, `primeiroPai` quando conhecido e `entradas` com `caminho`, `modo` e os bytes UTF-8 sem normalização em `conteudo` para os arquivos. O histórico traz `nome`, `sha256` e `completa` pela ordem efetiva de início. `null` significa que a observação é desconhecida. A CLI não obtém ou autentica esses retratos, e não aplica SQL.
- `verificar-backup --diretorio DIRETORIO --recibo NOME --sha256 HASH --alvo HASH --banco BANCO --schema SCHEMA`: confere a integridade dos artefatos locais e vincula o recibo a um hash trazido pelo catálogo confiável, não calculado do próprio recibo suspeito. Não consulta o destino externo, verifica a chave de recuperação, nem comprova restauração. Não use a saída como autorização de expurgo ou migração.

Os comandos escrevem um diagnóstico JSON versionado. Código `0` significa que a verificação indicada passou dentro do recorte; `2` indica entrada inválida; `3` indica diferença, falha de integridade ou estado que o recorte não verificou. Nunca há autorização de mutação.

## Notificador de falhas do systemd

O executável `cmd/frequenciapp-notificar-falha` registra a unidade e o motivo no journal pelo stderr, com prioridade de erro. Com `NOTIFICAR_URL` definido, envia JSON com `status`, `unidade`, `mensagem` e `host`; sem URL, registra apenas localmente. Quando a variável está vazia, o executável lê a primeira atribuição literal dessa chave no `OPS_ENV_FILE` (padrão `/etc/frequenciapp/ops.env`), sem executar o arquivo. A [etapa do agendador](../../../docs/instalador.md#agendador) compila e instala o notificador antes de gravar a unidade. O teste Go usa somente HTTP em loopback. Para confirmar também o provisionamento e o executável referenciado pela unidade, sem subir serviços, use a partir da raiz do repositório:

```bash
FA_TESTE_NOTIFICADOR_GO_REAL=1 node --test tests/instalador/agendador.test.mjs
```

## Ensaio de recuperação

`internal/copia` gera um dump custom cifrado com GPG ou age e recibo de integridade. Os ensaios reais em PostgreSQL 17 geram chaves sintéticas, cifram com os destinatários públicos, enviam ao espelho local pelo rclone, baixam para estágio privado e restauram em outro cluster vazio, comparando ao retrato da origem. As operações compartilham a trava física e são registradas no journal. O alvo não pode ser a origem nem conter dados anteriores. A receita opt-in está em [Cópia cifrada do banco](internal/copia/README.md); o teste de unidade normal não cria PostgreSQL.

A [restauração local](internal/rotina/README.md#restauração-local-explícita) exige um recibo escolhido explicitamente e conferido por autoridade independente. Os ensaios confirmaram dados, restrições, sequência e histórico em outro PostgreSQL 17, com GPG e age no formato Go e age no formato legado de origem comprovada. Um destino ocupado ou do mesmo cluster é recusado; se o efeito não puder ser confirmado, a intenção permanece pendente. O [lançador](internal/lancador/README.md#despacho-protegido) despacha os dois formatos, mas o binário normal não fornece a autoridade de escrita.

Os ensaios não restauram em produção, não substituem a identidade Compose do backup existente e não usam chaves operacionais. O [ensaio Dropbox](internal/espelho/DROPBOX.md) publicou, conferiu e baixou um conjunto GPG por TLS sintético. Depois de retirar o conjunto local do caminho de recuperação, restaurou a cópia baixada em outro PostgreSQL 17 e comparou o banco ao retrato anterior. Não houve acesso ao Dropbox real.

A [retenção local opcional](internal/rotina/README.md#retenção-local-opcional) só parte após um backup novo confirmado. A rotina readquire a mesma trava, reconfere a autoridade e, se houver candidato elegível, registra outra intenção. O ensaio preservou o backup novo, o mínimo e os pins e deixou a operação pendente após uma interrupção parcial. O lançador recebe a política e o catálogo de um provedor independente, ausente no binário normal. O expurgo remoto não é abrangido. A retenção de um conjunto plano legado sob autorização conjunta existe como primitiva interna, sem CLI ou agendador no binário normal.

O [motor de cópia](internal/copia/README.md) inclui, quando expressamente solicitado, um arquivo de ambiente cifrado. Os ensaios com GPG e age conferiram os cinco membros do conjunto baixado. A [rotina agendada](internal/rotina/README.md) também foi ensaiada com os cinco membros e espelho TLS sintético. A recuperação verifica a cifra do ambiente, mas não a decifra nem aplica a configuração. A opção ainda não é lida pelo lançador estável. A recuperação compatível com o recibo plano do Compose legado foi ensaiada com age, sem executar o lançador Compose legado.

## Qualificação de atualizações

A [decisão one-shot](internal/atualizacao/README.md) confere janela, autoridade, topologia e histórico antes de encaminhar a troca sem migrações. Dois ciclos e a recusa de reutilização de sequência passaram com transporte sintético. Uma migração exigida não aciona outro caminho por fallback.

O motor da troca exclusiva do app usa a mesma trava e o mesmo journal das outras ações. A prova administrativa vincula o modelo selado à configuração observada no Docker. O recibo de qualificação, assinado com outra chave, consome uma sequência no próprio registro durável da intenção. Uma falha ou conciliação sem efeito não devolve essa sequência. O executor Linux vincula o cliente e plugin pinados ao socket conferido, dentro do Bubblewrap. O emissor de referência verifica os artefatos OCI e mede a configuração em outro Engine, sem usar o próprio alvo como fonte. Emissão e consumo foram exercitados em testes offline. O roteiro com dois Engines independentes está no repositório, mas precisa ser executado no runner hospedado para comprovar a troca real.

O [migrador Go](internal/migrador/README.md) aplicou em PostgreSQL descartável o lote fechado de quatro migrações e conferiu o schema, o histórico e a preservação da massa sintética. A transição composta liga o backup `age` recuperado, o lote, a qualificação e a troca do app à mesma intenção. O [conciliador](internal/compose/TRANSICAO.md) só registra a conclusão se houver prova independente de encerramento dos executores e confirmação do estado final do banco e do app. O ensaio com PostgreSQL 17 real e Compose sintético manteve o commit sem partida pendente e, após uma partida sem resposta conclusiva, registrou um único desfecho sem repetir o efeito.

O backup vinculado é relido no [cofre independente](internal/custodia/README.md), montado somente para leitura. O motor revalida a autoridade depois da releitura e mantém a trava do cofre até sincronizar o desfecho no journal. Em PostgreSQL 17 descartável, um backup de cinco membros restaurou o banco de referência mesmo sem a origem. Uma alteração após o último DDL provocou `ROLLBACK`, preservou a pendência e impediu a partida. O ensaio usou Compose sintético: não comprova emissão e consumo da qualificação composta com Engines reais nem ligação ao entrypoint ativo.

O [supervisor one-shot](internal/lancador/README.md) lê a configuração administrativa. A [rotina](internal/rotina/README.md) aplica a janela de Fortaleza sob a trava e consulta o journal antes de decidir. A fixture gerou um backup cifrado real e recusou o segundo disparo sem iniciar outra tentativa. A compilação normal recusa escrita sem prova independente da revogação do legado e da continuidade do journal. Os [modelos inativos de serviço e timer](servico/README.md) foram validados em raiz descartável, sem instalar, iniciar ou substituir o agendamento legado.

O [ensaio do corte](internal/adocao/README.md) revogou o escritor legado sintético, inclusive em uma conexão aberta por um filho. Uma autoridade em outro processo admitiu o backup one-shot em PostgreSQL 17 descartável e rejeitou um prefixo antigo válido do journal, mesmo no inode original e ainda legível pelo diagnóstico. O binário estável continuou recusando escrita. O ensaio não qualifica a revogação de acesso direto a Docker ou PostgreSQL na instalação real.

A [sonda de gerações](internal/geracoes/README.md) executa binários assinados no Bubblewrap. O ensaio interrompeu a primeira geração após uma intenção e um efeito sintético. A segunda conferiu uma testemunha independente e registrou a conclusão sem reaplicar a intenção; a primeira voltou a ler o mesmo journal. Isso não atualiza o serviço instalado nem comprova a revogação dos escritores legados.

O [coordenador de ciclo](internal/ciclo/README.md) releu a seleção em dois disparos e, com duas gerações assinadas e autorização independente, realizou dois backups GPG em PostgreSQL 17 descartável. O diagnóstico da geração não tem acesso ao banco e não escolhe a operação. Um disparo foi agendado, o outro manual; eles não formam dois ciclos autônomos de atualização do app. O coordenador ainda não está ligado ao lançador estável.
