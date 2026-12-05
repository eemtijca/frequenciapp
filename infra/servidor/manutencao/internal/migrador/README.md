# Executor Go de migrações protegidas

`migrador.Executar` aplica um lote aprovado de um subconjunto restrito ao PostgreSQL 17. É um pacote interno em Linux, sem CLI de escrita e sem ligação com o entrypoint operacional. Não substitui `docker/app/migrar.mjs`.

## Contrato

- O chamador confiável entrega os SHAs observados de base e alvo, todos os SQLs em ordem canônica e uma aprovação de origem independente. O executor confere nomes, ordem, quantidade e SHA-256 dos bytes de todos os SQLs antes de conectar. A aprovação não pode ser reconstruída dos arquivos que ela deve conferir.
- A regra geral aceita apenas `ALTER TABLE [ONLY] "tabela" ADD COLUMN "coluna" TIPO;` em tabelas persistentes comuns, sem particionamento, herança ou tipo associado. Os tipos aceitos são `BIGINT`, `BOOLEAN`, `INTEGER` e `TEXT`. Cada instrução termina em ponto e vírgula; só comentários de linha e espaço ASCII são aceitos fora das instruções. Nessa regra não há `DEFAULT`, `NOT NULL`, `IF NOT EXISTS`, criação de tabela, DML, mudança de schema nem execução manual ou inicial. O SQL histórico é conferido, não executado pelo executor.
- A aprovação vincula o lote à identidade esperada: identificador de sistema, nome e OID do banco, nome e OID do schema e papel. O PostgreSQL precisa ser primário, UTF-8 e da versão 17. O transporte deste recorte é `psql` confiável por caminho absoluto e socket Unix em diretório privado. Não usa URL, senha, rede, configuração herdada, `psqlrc` nem metacomandos. O cliente e os ancestrais do socket precisam ser protegidos pelo chamador; a identidade do PostgreSQL não distingue por si só todas as cópias físicas do mesmo cluster.
- As impressões de base e alvo pertencem à mesma aprovação do lote. Na regra geral, cada impressão é o SHA-256 do texto UTF-8 da projeção `jsonb` das tabelas tocadas, ordenadas pelo nome com collation `C`. Cada item é `[tabela, colunas]` e cada coluna visível, em ordem de `attnum`, é `[nome, format_type, not_null, identidade, gerada, expressão]`. A expressão de default ou geração usa `pg_get_expr` com `search_path = pg_catalog`, ou `null`. É uma impressão de colunas, não uma prova de equivalência de todo o schema, índices, ACLs, dados ou funções.
- Na mesma transação `READ COMMITTED`, o executor toma as chaves consultivas do Prisma e do migrador legado, trava catálogos, histórico e tabelas tocadas e espera, com prazo, os XIDs anteriores à leitura. Recusa gatilhos de evento habilitados, estrutura de histórico incompatível e histórico que não seja exatamente a base ou exatamente o lote completo. Linhas revertidas, incompletas, inesperadas, fora de ordem ou com tempo não finito não são descartadas da análise.
- Para escrever, exige o arquivo regular `autorizar` na raiz protegida, com exatamente `Aprovacao.Marcador()` e sem link simbólico. A raiz deve ser aberta pelo supervisor confiável e não gravável pela fonte candidata. A revogação bloqueia futuras partidas com a base pendente, mas não cancela transação já em curso. Com histórico e impressão exatos do alvo, retorna `ja_aplicado` sem marcador e sem gravar.
- O DDL e os novos registros Prisma compartilham um único commit, após reconferir o resultado ainda sob as travas. `sem_commit` indica que a tentativa não enviou `COMMIT`; a sessão é fechada para reverter eventual trabalho transacional. Perda da confirmação após iniciar o envio de `COMMIT` retorna `incerto`, sem reaplicar. Cabe ao supervisor preservar o backup e o journal e conciliar o estado real.

## Transição qualificada por conteúdo

A exceção cobre somente a base `39eec61e86f505fc21a894b0f7ddb6006ab2f119` e o alvo `c9ec456829188b4dbc12f15814eeef6ff4b8c5a6`. O executor fixa o inventário ordenado das 53 migrações da base e os nomes e SHA-256 dos quatro SQLs novos, sem alterar seus bytes:

- `20261128140000_fila_trabalhos`
- `20261128160000_local_do_aluno_na_prova`
- `20261128180000_fila_agenda_e_bloqueio_mensal`
- `20261128183000_rota_da_prova`

Mesmo uma aprovação confiável não libera outro par, subconjunto, ordenação ou conteúdo. A exceção não altera a política de classificação automática nem habilita a operação por Compose. O marcador precisa incluir `BackupSHA256`, o SHA-256 do artefato já verificado por autoridade independente, além das impressões de base e alvo. O executor não abre o backup, não verifica sua proveniência e não atesta sua recuperação: só vincula o digest ao marcador. Não introduz um atalho para comprovar recuperação por meio de um hash sozinho.

Neste recorte, as impressões seguem `testemunho-transicao.sql`, com `search_path = pg_catalog` e o nome literal do schema aprovado. Além de colunas, o testemunho cobre a presença ou ausência das relações, a definição e o estado dos seus índices e restrições e os rótulos do enum novo. Não cobre todo o schema, ACLs, todo o conteúdo de tabelas nem as dependências externas aos objetos projetados. A base precisa estar sem as relações e o tipo novos: não é permitido avançar sobre `trabalhos` preexistente, com ou sem duplicatas. As relações que já existem e os catálogos que protegem os nomes das novas permanecem travados até o fim. Esses locks podem impedir outros DDLs do mesmo banco durante a transação; não é promessa de migração sem bloqueio.

## Integração futura

A integração ainda precisa autenticar a origem da aprovação e das impressões, provar primeiro pai e inventário fechado da imagem a partir dos objetos Git, vincular a configuração Compose efetiva e o digest ensaiado, exigir evidência independente e backup recuperável fixado, usar a trava operacional e o journal durável e controlar a publicação e revogação do marcador. Faltam qualificação do transporte operacional Compose, paridade com o restante da política automática e prova do corte. As guardas do Node, os outros modos e todos os seus consumidores permanecem inalterados.

## Ensaio

Os testes padrão `go test ./internal/migrador` conferem recusas sem banco. `bash internal/migrador/ensaiar.sh SDK ROOTFS_POSTGRES SCRATCH_PRIVADO`, a partir da raiz do módulo, compila a variante `migrador_pg17` sem downloads e roda num namespace sem rede, daemon ou configurações do host. Requer os objetos Git das revisões fixadas, Go local, Bubblewrap sem `sudo`, scratch privado do UID 1000 e rootfs PostgreSQL 17 previamente conferido, com `pg_dump`, `pg_restore`, cliente, servidor, loader, dependências, usuário `ensaio` no UID 1000 e o diretório `/runtime`.

O ensaio cria um cluster sintético em tmpfs e verifica seu encerramento. A base é construída com os SQLs históricos de Git; os quatro novos são aplicados pelo executor. Uma restauração em outro banco do mesmo cluster fornece a referência; os SQLs novos rodam diretamente nela. As verificações comparam o schema via `pg_dump`, o histórico Prisma e os dados sintéticos. Isso não comprova backup cifrado, cópia externa, restauração em outro cluster, nem o fluxo de Compose, aplicativo ou produção.
