<!-- Documenta os ensaios do socket e do DDL entre o ator e o PostgreSQL do Compose. -->

# Preparo do socket para a transição com DDL

`TestPostgresDoComposeParaAtorDDL` é um ensaio isolado do pré-requisito do DDL. Inicia apenas o serviço `db` no Engine privativo do lançador hospedado, com imagem fixada, volume em tmpfs, `network_mode: none` e sem listener TCP. O teste não aciona a troca de aplicativo, o migrador, o journal, o backup ou a emissão de assinaturas.

1. O supervisor confere a montagem por ID do contêiner e lê `.State.Pid` no Engine privado. O inode Unix do volume só é aceito se `SO_PEERCRED`, obtido conectando pelo descritor `O_PATH`, identificar esse PID com UID 1000. Isso distingue o postmaster final do temporário do `initdb`. Os controles divergem em PID, UID, dispositivo ou inode sem trocar a identidade SQL esperada.
2. O retrato SQL independente vem de `docker exec` por ID no mesmo contêiner: identificador de cluster, OIDs de banco e schema, partida, porta e diretório de dados. Nenhuma credencial do bootstrap é passada ao ator.
3. O ator recebe só o subdiretório do socket por bind somente leitura, as ferramentas de leitura e o pin por stdin. Confere namespaces de rede, montagem e PID distintos, UID/GID 1000, ausência de grupos suplementares, `NoNewPrivs=1`, capacidades zeradas e recusa de escrita com `EROFS`. Não recebe o daemon, o restante do volume ou o diretório de configuração. O login `ensaio` usa `peer` em sessão de leitura; a tentativa administrativa sem credencial é recusada. O teste reconfere o pin e o hash do ambiente depois da sessão e compara a identidade SQL do ator com o retrato independente, sem montar a origem de backup.

O `/tmp` do ator é um tmpfs privado de 8 MiB com modo `01777`, para que o UID 1000 possa criar a raiz vazia `0700` exigida pela guarda e o alias temporário usado pelo migrador. Apenas os diretórios que dão acesso ao `psql`, às suas bibliotecas e ao marcador recebem modo `0755`, para permitir a travessia sem conceder escrita ao ator. O socket e o marcador de DDL, quando presente, continuam em montagens somente leitura separadas. A sonda distingue falha na partida do cliente, conexão, autenticação, consulta e divergência de identidade, sem imprimir a saída bruta do processo.

## Seleção no runner hospedado

O workflow `Servidor` seleciona este caso com `bash tests/servidor/manutencao-go/ensaiar.sh --preparo-ddl` em uma VM hospedada separada da matriz `troca`. O lançador fixa o filtro `^TestPostgresDoComposeParaAtorDDL$`, valida os pré-requisitos e conserva as pinagens. Não execute diretamente com `FA_QA_ENGINE=1` fora do lançador nem altere seus critérios de admissão. Exija `PASS` tanto do ator quanto do teste externo, incluindo limpeza por ID e volume e silêncio do socket padrão sentinela. O bootstrap usa outro socket interno porque o entrypoint da imagem limpa `PGHOST` durante a inicialização; esse socket não entra na projeção do ator.

## Controle offline

`TestSocketPostgres17SemEngine` usa um rootfs PostgreSQL 17 previamente verificado e projetado em Bubblewrap, sem daemon. Compile o pacote com `go test -tags=integration -c ./internal/compose` no módulo Go. No sandbox comprovado do PostgreSQL 17, monte o binário estático para leitura, use `/tmp` em tmpfs, `/proc` do namespace descartável, `psql` em `/usr/lib/postgresql/17/bin/psql` e identidade Unix `ensaio` com UID/GID 1000. Informe `FA_QA_SOCKET_OFFLINE=1` e `FA_QA_REDE_SUPERVISOR` coletado com `readlink /proc/self/ns/net` antes de entrar no sandbox. Selecione `-test.run='^TestSocketPostgres17SemEngine$' -test.v -test.timeout=40s`. Só há escrita na massa sintética em tmpfs. O resultado comprova PID/inode, autenticação, identidade SQL, recusa de divergências e a guarda composta no PostgreSQL real, sem demonstrar o bind entre os namespaces hospedados nem a associação com um contêiner real.

## Ensaio descartável da transição com DDL

O workflow `Servidor` seleciona `TestTransicaoDDLDoCompose` com `bash tests/servidor/manutencao-go/ensaiar.sh --transicao-ddl`. A matriz reserva uma VM hospedada separada para esse caso. O lançador reutiliza o mesmo perímetro e sobe só o serviço `db`.

O supervisor confere os 57 SQLs do intervalo `39eec61` a `c9ec456`, prepara as 53 migrações históricas e uma linha sintética em `qa_socket`. Em outro banco descartável da mesma instância, deriva a impressão esperada aplicando os quatro SQLs com `psql`. No alvo, só `migrador.Executar`, no ator UID 1000 e com papel PostgreSQL sem superusuário, aplica o lote novo. O ator recusa inode divergente e raiz sem marcador, com a base intacta. O marcador local do migrador é projetado somente para leitura e retirado ao sair do ator.

Antes e depois, o supervisor lê o banco por `docker exec` no ID fixado. Exige histórico ordenado com nomes e checksums exatos, de 53 a 57 registros, criação de `trabalhos`, criação do índice `trabalhos_mensal_aberto_uk`, adição de `latitude` e `rota_ordem` e preservação da linha testemunha. A instância, o socket e a montagem devem permanecer os mesmos.

Um leitor confiável, em processo distinto do aplicador e do supervisor, mede `sem_commit` antes do DDL e `ja_aplicado` após a retirada do marcador. A chamada direta no supervisor deve ser recusada pelo UID divergente. No leitor, dispositivo e inode permanecem os do socket fixado; o caminho muda apenas para a projeção. O processo opera sob UID 1000, sem chave, Engine, instalação adotada ou marcador, com namespaces de rede, montagem e PID próprios. A entrada limitada não transporta SQL: o leitor relê os 57 blobs fixados somente para validar o inventário e usa as consultas fixas de `migrador.ObservarTransicao`. O supervisor só aceita os dois estados previstos após saída zero do processo e reconferência do pin.

O SHA-256 exigido pelo migrador vem de um dump real em memória. O dump não é exportado nem restaurado; o banco de referência vem de `CREATE DATABASE ... TEMPLATE`. Não há troca de app, journal, custódia ou emissão de prova administrativa. O ensaio não autoriza produção.

O controle `TestTransicaoDDLSemEngine` usa o mesmo leitor, a aplicação e a medição em PostgreSQL 17 real, sem Engine. Além da projeção descrita acima, execute `bash tests/servidor/manutencao-go/projetar-sql.sh DIRETORIO_PRIVADO` e monte o conteúdo resultante em `/runtime` somente para leitura, junto ao binário. Selecione `-test.run='^TestTransicaoDDLSemEngine$' -test.v -test.timeout=60s`. No controle offline o leitor é um processo filho sob o UID do socket, no mesmo perímetro descartável do supervisor; não demonstra a troca de UID e o bind entre namespaces da execução hospedada.

## Ensaio combinado: troca do app e DDL

O workflow `Servidor` reserva outra VM descartável para `TestTrocaComDDLDoCompose`, selecionado por `bash tests/servidor/manutencao-go/ensaiar.sh --troca-ddl`. Essa opção prepara os mesmos SQLs pinados.

1. Só nesse modo, o PostgreSQL 17 escuta também em um IP fixo na rede interna do Engine privado, sem portas publicadas. Antes de gerar a credencial do app, o supervisor confere o contêiner, início, PID, volume, socket, identidade SQL e associação do IP com o banco. O ator continua no socket Unix, sem rede. A autenticação SCRAM por TCP é restrita ao papel `qa_app`, ao banco `qa_socket` e à sub-rede descartável.
2. O app executa o `psql` da imagem fixada com o mesmo UID e na mesma rede do servidor HTTP. A saúde consulta `DATABASE_URL` por IP, sem usar `DIRECT_URL`, em transação somente leitura. O supervisor compara a revisão compilada, os IPs dos dois contêineres, o usuário SQL, o OID do banco, o início do postmaster, o ID da linha testemunha e a contagem de migrações. Na base são 53. Revogar o `SELECT` do app exige HTTP 503 sem prova SQL no mesmo contêiner; restaurar a permissão exige nova leitura bem-sucedida.
3. O ator aplica quatro migrações via `migrador.Executar` e termina. O supervisor mede nomes e checksums das 57 migrações, tabela, índice e as duas colunas esperados e exige a retirada do marcador SQL. Ainda antes da troca, o app de base deve ler 57 no mesmo PostgreSQL e devolver a mesma testemunha.
4. `troca.Plano.ComandoReferencia` entrega a partida selada ao `ExecutorLinux` com o socket fixado. Só o app muda de ID, imagem e revisão servida. A nova revisão deve voltar a ler a mesma testemunha e as 57 migrações. O supervisor relê o catálogo e o histórico pelo socket e remove os recursos identificados da rodada. Os tempos do ator com controles e da partida com verificação não são medidas de indisponibilidade.

O ensaio comprova leitura SQL do app sintético, não o cliente Prisma do app de produção. Não exercita `ImplantarComMigracao`, journal composto, backup recuperável, custódia ou emissão de prova administrativa. O modo `--troca` não muda: o app desse caso só responde por HTTP.
