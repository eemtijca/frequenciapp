# Banco

PostgreSQL 17 com Prisma ORM 7, gerador `prisma-client` e adaptador `pg`. O schema em `prisma/schema.prisma` é a fonte de verdade para o cliente. As migrations em `prisma/migrations/` são o histórico aplicado e `prisma.config.ts` configura o CLI.

## Esquema

| Tabela                        | Papel                                                                                                                  |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `usuarios`                    | Contas: login único (e-mail ou identificador do diretor), hash da senha, nome, papel e situação.                       |
| `sessoes`                     | Sessões opacas: hash SHA-256 do token, dono e expiração.                                                               |
| `assinaturas_push`            | Preferência voluntária por dispositivo, conta, sessão e chaves de transporte.                                          |
| `entregas_push`               | Reserva e confirmação do aviso diário por assinatura, com retenção de 30 dias.                                         |
| `series`                      | Séries escolares, por exemplo 1º ano, com ordem de exibição.                                                           |
| `turmas`                      | Turmas por série, com rótulo composto e unicidade dentro da série.                                                     |
| `alunos`                      | Nome do aluno, turma atual, turma de origem, ordem, atividade e data de desistência.                                   |
| `horarios`                    | Aulas da turma com ordem, janela `HH:MM`, dias da semana, disciplinas, situação e vigência.                            |
| `frequencias`                 | Uma frequência por turma e dia: revisão, autoria e atualização.                                                        |
| `frequencias_parciais`        | Presença personalizada por aluno e dia, turma histórica, revisão e confirmação manual da Seduc.                        |
| `alunos_chamada`              | Lista de cada chamada: quem estava nela, presente ou ausente.                                                          |
| `ordens_almoco`               | Ordem das turmas no almoço por dia da semana: posição e horário opcional.                                              |
| `provas_bimestrais`           | Horário temporário das provas bimestrais: turma, data, início, fim e disciplina.                                       |
| `provas_especificas`          | Provas como Enem e vestibulares: nome, local opcional, coordenadas opcionais, data e rota opcional.                    |
| `participantes_prova`         | Alunos inscritos em cada prova específica, com presente, ausente ou sem registro, e local próprio opcional.            |
| `aulas_chamada`               | Retrato congelado das aulas previstas no dia de cada chamada.                                                          |
| `faltas`                      | Ausências por frequência, aluno e aula, com justificativa e observação opcionais.                                      |
| `saidas_antecipadas`          | Saídas antes do fim do dia: aluno, momento, horário, justificativa, responsável, turma e aulas históricas e autoria.   |
| `planejamentos_semanais`      | Rascunho compartilhado com revisão e referência da última publicação.                                                  |
| `configuracoes`               | Linha única com os recursos ligados, a origem na Chamada e os limites de infrequência do Painel.                       |
| `configuracoes_origem_series` | Séries completas selecionadas para exibir a origem na Chamada.                                                         |
| `configuracoes_origem_turmas` | Turmas específicas selecionadas para exibir a origem na Chamada.                                                       |
| `justificativas`              | Catálogo de justificativas: código estável, rótulo e situação, editável na Gestão.                                     |
| `liberadores`                 | Catálogo de quem libera a saída: código estável, rótulo e situação, editável na Gestão.                                |
| `beneficios_frequencia`       | Regra de frequência mínima de cada benefício: nome, percentual, carga diária opcional, faltas justificadas e situação. |
| `integracoes_planilha`        | Uma linha por finalidade (`FREQUENCIA`, `SAIDAS` e `PARCIAL`) com token, esquema e modo.                               |
| `sincronizacoes_planilha`     | Histórico de envios por finalidade e turma de origem, com contagens e resultado.                                       |
| `fila_planilha`               | Fila FIFO dos envios automáticos às planilhas: ordem, estado, tentativas e reserva (ADR-039).                          |
| `trabalhos`                   | Fila genérica de trabalhos: tipo, idempotência, estado, reserva e resultado (ADR-085).                                 |
| `trabalho_eventos`            | Transições e tentativas de cada trabalho genérico, sem payload sensível.                                               |
| `auditoria`                   | Trilha de ações administrativas: quem, o quê e quando.                                                                 |
| `confirmacoes_historicas`     | Confirmação explícita de chamada retroativa: tipo, dia, turma, autor, motivo e lista usada.                            |
| `vinculos_diretor`            | Turmas de origem de cada diretor, com início e fim; o fim fica no histórico.                                           |
| `credenciais_diretor`         | Ciclo de vida da palavra-chave do diretor: emissão, validade, primeiro uso e revogação.                                |
| `parametros_acesso`           | Linha única com validade, sessão do diretor, limites de entrada, categorias e risco.                                   |
| `tentativas_entrada`          | Contador de tentativas por chave, compartilhado entre instâncias.                                                      |
| `feriados`                    | Calendário anual da escola: data, nome e origem manual ou importada.                                                   |
| `periodos_letivos`            | Primeiro e último dia letivo de cada ano (ADR-108).                                                                    |

Restrições de integridade relevantes:

- `assinaturas_push` tem endpoint único e exclusão em cascata com a conta; a remoção natural da sessão anula a referência, preservando a preferência. A saída explícita remove as assinaturas dessa sessão antes de encerrá-la.
- `entregas_push` tem unicidade de assinatura e dia e exclusão em cascata com a assinatura. As duas tabelas ficam fora da cópia JSON e não guardam conteúdo de estudantes.

- `frequencias` tem unicidade de (turma, dia): uma frequência por turma e dia, compartilhada pela coordenação.
- `alunos.desistente_em` é uma data opcional: a partir dela o aluno continua na lista da chamada, sem novas marcas. `situacao_atualizada_em` permite incluir a mudança no próximo envio incremental à planilha. A turma de origem não muda quando a turma atual é alterada.
- `alunos_chamada` tem chave composta (`frequencia_id`, `aluno_id`) e exclusão em cascata com a frequência e com o aluno. A migração `lista_da_chamada` preenche as chamadas já salvas com quem tem falta nelas e com os alunos ativos que estão na turma da chamada.
- `recupera_lista_chamadas_antigas` complementa somente registros não alterados desde a criação da lista, pela turma de origem e pelo cadastro anterior ao salvamento ou à importação. Preserva listas posteriores, faltas e confirmações, exclui cadastros posteriores, desistências, feriados, domingos e participações já atribuídas a outra turma no dia. Incrementa a revisão, atualiza a data e audita somente chamadas recuperadas, sem repetir a operação ([ADR-022](adr/022-lista-da-chamada-e-turma-reorganizada.md)).
- `ordens_almoco` tem chave composta (`dia_semana`, `turma_id`), unicidade de (`dia_semana`, `posicao`), restrições de dia entre 1 e 6, posição a partir de 1 e horário em `HH:MM`, e exclusão em cascata com a turma.
- `provas_bimestrais` tem uma linha por turma e data, índices por data e por (`turma_id`, `dia`) e exclusão em cascata com a turma. A sobreposição de horário da mesma turma no dia é conferida na aplicação, dentro da transação serializável, e as linhas de datas passadas são apagadas no cadastro seguinte ([ADR-080](adr/080-horario-de-provas-bimestrais.md)).
- `provas_especificas` guarda nome, local opcional, latitude e longitude opcionais em dupla precisão e data, com índice por data. A restrição `provas_especificas_coordenadas_ck` exige as duas coordenadas ou nenhuma, dentro de -90 a 90 e -180 a 180, com `IS NOT NULL` explícito porque um `CHECK` com resultado nulo é aprovado ([ADR-086](adr/086-mapa-openstreetmap-para-locais-de-prova.md)). `participantes_prova` tem uma linha por (`prova_id`, `aluno_id`), única, com `presente` nulo, verdadeiro ou falso e exclusão em cascata com a prova e com o aluno. `local`, `latitude` e `longitude` são opcionais: nulos herdam o local da prova, e a restrição `participantes_prova_coordenadas_ck` repete a regra das coordenadas. A migração só adiciona colunas anuláveis. A regra de aluno ativo e sem desistência é conferida na aplicação, dentro da transação serializável ([ADR-085](adr/085-provas-especificas.md), [ADR-089](adr/089-local-por-aluno-na-prova.md)). A rota acrescenta `origem_rota`, `origem_latitude`, `origem_longitude`, `rota_criterio`, `rota_voltar` e `rota_ordem`, todos anuláveis. A origem exige as duas coordenadas ou nenhuma. `rota_criterio` é nulo, `tempo` ou `distancia`. A migração não preenche município nem ordem ([ADR-090](adr/090-rota-da-prova.md)).
- `aulas_chamada` tem chave composta (`frequencia_id`, `horario_id`) e exclusão em cascata com a frequência; a aula é protegida por `ON DELETE RESTRICT`. A migração `aulas_da_chamada` preenche as chamadas já salvas com as aulas que têm falta registrada e com as aulas ativas do dia da semana criadas até a chamada, incluindo a regra do sábado letivo. O retrato fica congelado no primeiro salvamento, para a grade atual não reclassificar o histórico ([ADR-044](adr/044-retratos-da-chamada.md)). A migração `l05_protege_aulas_chamada` troca a cascata da FK de horário por `RESTRICT`; excluir a aula exige desativá-la quando há faltas ou retrato de chamada.
- `confirmacoes_historicas` guarda a confirmação de uma chamada retroativa sem composição comprovada. A linha tem tipo `CHAMADA_RETROATIVA`, dia, turma, autor anulável, nome do autor, motivo de até 200 caracteres e a lista de alunos em JSON. A unicidade de (`frequencia_id`, `tipo`) impede auditoria duplicada, e a exclusão em cascata com a frequência acompanha a remoção do registro original. A decisão está na [ADR-066](adr/066-politica-retroativa.md).
- `faltas` tem chave composta (`frequencia_id`, `aluno_id`, `horario_id`) e exclusão em cascata com a frequência e com o aluno; a aula é protegida por `ON DELETE RESTRICT`.
- `saidas_antecipadas` tem unicidade de (aluno, dia) e exclusão em cascata com o aluno; o responsável e a autoria usam `ON DELETE SET NULL`. A linha exige código de justificativa ou texto livre, e `liberado_por_codigo`, quando preenchido, aponta para o catálogo `liberadores`, validado na aplicação.
- `saidas_antecipadas` guarda `turma_historica_id`, `turma_historica_nome`, `aulas_referencia` (JSON versionado com identificador, ordem e horários) e `origem_referencia` (`MATRICULA_VIGENTE`, `CHAMADA_HISTORICA` ou `DESCONHECIDA`). A migração `l06_referencia_historica_saidas` acrescenta as colunas e preserva as saídas antigas como referência desconhecida ([ADR-069](adr/069-referencia-historica-saidas.md)).
- `configuracoes` é uma linha única (`principal`) criada na migração, com autoria anulável. A migração `infrequencia_configuravel` acrescenta `infrequencia_atencao_percentual` e `infrequencia_critica_percentual`, inteiros com padrão 10 e 20, restrição de 0 a 100 e ordem atenção menor que crítica. A migração `barra_inferior_configuravel` acrescenta `barra_inferior` (`JSONB`, anulável), com a lista ordenada de até 4 botões por classe da equipe (`ADMIN`, `COORDENACAO` e `SECRETARIA`); quando nulo, valem os padrões de fábrica ([ADR-107](adr/107-barra-inferior-configuravel.md)).
- As seleções de origem têm chave composta e referências para a configuração e para a série ou turma. Excluir uma série ou turma retira somente a respectiva seleção em cascata. Desativar o recurso não remove seleções. A migração `origem_chamada_configuravel` seleciona apenas as séries existentes com ordinal 3 para compatibilidade; em base vazia, o recurso permanece desligado e sem seleção ([ADR-026](adr/026-origem-configuravel-na-chamada.md)).
- `justificativas` tem unicidade funcional em `lower(codigo)` e é o catálogo usado na validação da chamada e da saída.
- `beneficios_frequencia` tem unicidade funcional em `lower(nome)`, restrição de percentual entre 1 e 100 e uma linha inicial inserida pela migração, editável pela administração.
- `liberadores` tem unicidade funcional em `lower(codigo)` e é o catálogo de quem libera a saída, cadastrado pela administração e sem nomes de pessoas na migração.
- `horarios` tem unicidade de (`turma_id`, `ordem`, `vigente_desde`), exclusão em cascata com a turma e checks de formato de hora, intervalo e dias da semana.
- `series`, `turmas` e `alunos` se protegem por `ON DELETE RESTRICT`.
- `frequencias.criado_por_id` e `frequencias.atualizado_por_id` usam `ON DELETE SET NULL`: excluir uma conta preserva o histórico da escola.
- Unicidade de e-mail, nome de série e nome de turma por série é feita por índices funcionais em `lower()`, mantidos no SQL das migrations.
- Checks de positividade em `frequencias.revisao`, `alunos.ordem`, `series.ordem` e `horarios.ordem` independem da aplicação.
- `fila_planilha` guarda só identificadores e o dia de cada envio automático, sem nome de aluno nem dado de planilha; a coluna `sequencia` define a ordem de saída, e `estado`, `proxima_tentativa_em`, `reservado_ate` e `reservado_por` controlam retentativas, heartbeat e o consumidor único. Itens concluídos saem depois de sete dias; falhos e descartados, depois de trinta.
- `trabalhos` tem índice único parcial em (`tipo`, `chave_idempotencia`) para estados abertos, índice de reserva por estado e disponibilidade e `reserva_id` para fencing. O payload é JSON mínimo, sem nome, matrícula ou conteúdo de planilha. `trabalho_eventos` registra as transições e sai em cascata com o trabalho. Concluídos são expurgados em sete dias; falhos e cancelados, em trinta; conferências ficam até a resolução.
- `integracoes_planilha` e `sincronizacoes_planilha` separam frequência, saídas e chamadas parciais pela coluna `finalidade`; cada finalidade tem a própria linha de token, esquema e modo completo.
- `vinculos_diretor` tem índice único parcial em (`usuario_id`, `turma_id`) com `fim` nulo, check de fim maior ou igual ao início, exclusão em cascata com a conta e `ON DELETE RESTRICT` na turma.
- `credenciais_diretor` tem um registro por conta, com check de validade posterior à emissão.
- `parametros_acesso` é linha única com checks de faixa e de categorias (subconjunto fechado, sempre com `faltas`), criada na migração.

A decisão de guardar apenas as faltas, com presença implícita, está em [ADR-003](adr/003-faltas-normalizadas.md) e detalhada em [modelo-de-dados.md](modelo-de-dados.md). A frequência única com saídas por aula está em [ADR-010](adr/010-frequencia-unica-com-aulas.md); a chamada diária com justificativas, saídas e recursos opcionais está na [ADR-012](adr/012-chamada-diaria-com-saidas.md); a grade por período e a cópia JSON estão na [ADR-013](adr/013-grade-por-periodo-e-copia-json.md). A decisão de transações serializáveis está em [ADR-007](adr/007-transacoes-acid.md).

## Trava do calendário

Quem grava feriados lê as chamadas da data, e quem salva chamada lê o feriado. Esse par escapou da detecção de conflitos do SERIALIZABLE em corridas no CI, com feriado e chamada aceitos na mesma data. Por isso, as transações envolvidas abrem com `LOCK TABLE feriados`, antes de qualquer consulta (o snapshot só nasce na primeira consulta):

- `SHARE` em `salvarFrequencia` e `salvarFrequenciaParcial`, por meio de `exigirDiaLetivo`. Chamadas não esperam umas pelas outras.
- `SHARE ROW EXCLUSIVE` em `criarFeriado`, `removerFeriado`, na sincronização de feriados, na gravação do período letivo e na restauração da cópia JSON. Essas transações esperam as chamadas em andamento, e as chamadas esperam por elas; quem espera lê depois o que o outro gravou.

A trava de `feriados` vem sempre antes de qualquer outra, o que evita impasse. O auxiliar é `travarCalendario`, em `src/application/calendario-letivo.ts`.

## Migração inicial reescrita

Enquanto o aplicativo não tinha o primeiro deploy de produção, a migração inicial foi reescrita para o schema da coordenação, sem acúmulo de migrações intermediárias e sem backfill. Ambientes locais criados antes dessa revisão precisam ser recriados:

```bash
pnpm exec prisma migrate reset --force
# ou
docker compose down -v && docker compose up --build
```

Depois do primeiro deploy de produção, a regra passa a ser aplicada sem exceção: nunca editar uma migração aplicada; qualquer ajuste entra como migração nova.

## Planejamento e vigência

A migração `20261226233356_gerador_horarios` cria `planejamentos_semanais` e `configuracoes.gerador_para_coordenacao`, desligado por padrão. A linha `principal` do planejamento contém o plano semanal em JSON, a revisão otimista e a última revisão publicada com sua data de início. Os identificadores de turma são validados no salvamento e na publicação.

A migração `20261227161425_formulario_horarios` acrescenta a coluna opcional `integracoes_planilha.formulario_horarios`. O JSON guarda identificadores e nomes do arquivo e da aba na integração principal. O e-mail opcional de cada professor fica no plano e acompanha a cópia JSON. O vínculo Google e as linhas originais da coleta ficam fora dessa cópia.

A vigência de `horarios` inclui `vigente_desde` e exclui `vigente_ate`. A grade anterior à migração recebe `0001-01-01` como limite inicial, omitido na API. Uma data final nula deixa a grade em aberto. Ao publicar, a transação encerra a versão anterior e cria as novas aulas com outros identificadores. A edição manual atua na versão atual. A cópia JSON preserva as datas e o rascunho sem sobrescrever planos existentes ou conceder acesso à coordenação. Ver [ADR-110](adr/110-gerador-de-horarios.md).

## Disciplinas semanais

`horarios.disciplinas` guarda um objeto JSON com nomes por dia ISO, de `"1"` (segunda-feira) a `"7"` (domingo), apenas nos dias selecionados da aula. Os nomes têm até 80 caracteres; não há campos de professores. A migração `20261010164000_disciplinas_semanais` adiciona a coluna `JSONB` obrigatória com padrão `{}`, sem recriar aulas ou alterar faltas.

A API normaliza aulas antigas para `disciplinas: {}`. Edições parciais preservam os dias omitidos, texto vazio limpa o nome daquele dia e retirar um dia da aula remove sua disciplina. A cópia JSON inclui o mapa e continua aceitando cópias antigas sem o campo: aulas novas recebem `{}` e aulas existentes preservam as disciplinas. Mapas divergentes informados na cópia contam como conflito sem sobrescrita.

## Entradas atrasadas

A migração `20260930015940_formulario_entradas` acrescenta momento e código/nome do responsável pelo registro como colunas anuláveis. Nenhuma entrada antiga é reescrita. Novos registros exigem momento válido e responsável ativo do catálogo; o nome escolhido é guardado separadamente da autoria autenticada. Cópias JSON antigas continuam aceitas com esses campos ausentes.

A migração `20260930005502_entradas_atrasadas` cria apenas a tabela `entradas_atrasadas`, seus índices e referências. Não altera saídas nem frequências existentes. A chave (aluno, dia) impede repetição; horário e motivo são validados pela aplicação. O registro guarda turma e rótulo de quem registrou, preservados depois de transferência de aluno ou exclusão de conta. A turma é protegida por referência; a autoria é anulável. A cópia JSON inclui entradas e importa por mesclagem, sem sobrescrever. Cópias antigas sem esse campo continuam aceitas.

## Chamada Parcial

`frequencias_parciais` tem unicidade de (aluno, dia), independente de `frequencias` e `faltas`. O aluno usa exclusão em cascata; a turma histórica usa `ON DELETE RESTRICT`. Nome do aluno e rótulo da turma são guardados no registro e não mudam depois de transferência ou renomeação. Autoria e responsável pela confirmação usam `ON DELETE SET NULL`, preservando nomes históricos.

`tipo` aceita `DIA_INTEIRO`, `TURNO` ou `AULAS`. Dia inteiro exige turno nulo e lista de aulas vazia; um turno exige `MANHA` ou `TARDE` e lista de aulas vazia; aulas específicas exigem turno nulo e inteiros distintos entre 1 e 30, em ordem crescente. Observações têm até 300 caracteres. A aplicação valida calendário e data futura; revisão positiva protege salvamento, confirmação e exclusão concorrentes. Corrigir conteúdo incrementa a revisão e limpa a confirmação da Seduc. Confirmar ou reabrir também incrementa a revisão.

A migração acrescenta somente o modelo e a finalidade `PARCIAL`, sem reescrever chamadas normais. A cópia JSON versão 1 inclui o campo opcional `frequenciasParciais`: preserva identidade, nomes históricos, revisão, datas e confirmação. Cópias anteriores continuam válidas. Na importação, qualquer identidade ou par (aluno, dia) já existente impede sobrescrita; divergências e referências ausentes entram na contagem de conflitos. Contas históricas inexistentes ficam nulas e seus nomes são preservados. Conexões OAuth continuam fora da cópia.

A migração `20261005202238_presenca_dia_inteiro` acrescenta somente `DIA_INTEIRO` ao enum existente, sem copiar dados nem remover confirmações. A consulta da Chamada Parcial combina `frequencias`, `alunos_chamada` e `frequencias_parciais`: a personalização prevalece por aluno e dia. A base diária continua nas tabelas originais e não ganha uma linha parcial. Remover a personalização limpa as confirmações do aluno no dia em `alunos_chamada`, exigindo reconferência sem alterar faltas ou revisão da chamada. A cópia JSON versão 1 aceita o novo tipo e continua aceitando arquivos anteriores.

Detalhes na [ADR-034](adr/034-chamada-parcial-e-confirmacao-seduc.md) e no [adendo da ADR-035](adr/035-seduc-na-chamada-normal.md#adendo-2026-10-05).

## Conexões

O runtime da API usa `DATABASE_URL`. O Prisma CLI, o migrador e os scripts administrativos usam `DIRECT_URL` quando essa variável está disponível.

No Supabase, `DATABASE_URL` deve apontar para a Transaction pooler na porta 6543, com `pgbouncer=true` e `sslmode=require`. `DIRECT_URL` deve apontar para a Session pooler na porta 5432, com `sslmode=require`.

O `prisma.config.ts` prioriza `DIRECT_URL`, com fallback para `DATABASE_URL` e uma URL local para permitir `prisma generate` durante o build. O migrador Docker usa a mesma preferência.

O schema é escolhido por `DATABASE_SCHEMA`, que vence, ou pelo parâmetro `schema` das URLs, com padrão `public` quando os dois estão ausentes. O runtime passa o schema explicitamente ao `PrismaPg` e qualifica tabelas nas consultas SQL diretas, sem depender do estado de sessão da Transaction pooler. O migrador Docker e os scripts administrativos configuram `search_path` apenas para o schema selecionado e recusam um schema inexistente; não recorrem a `public` quando um destino explícito está ausente.

O nome escolhido, pela variável ou pela URL, é recusado quando está vazio ou repetido, contém caracteres de controle ou aspas duplas, tem o valor especial `$user` ou ultrapassa 63 bytes.

Produção e Preview podem usar schemas distintos no mesmo database. Cada schema mantém tabelas, contas e histórico `_prisma_migrations` próprios. As credenciais PostgreSQL são independentes do nome do schema e precisam das permissões adequadas. O preparo do Preview está em [deploy.md](deploy.md#preview-em-schema-do-mesmo-banco).

## Revisões das configurações

O rascunho único compara a versão de cada seção antes de gravar. `Configuracao`, `ConfiguracaoNotificacoes`, `ParametrosAcesso`, `OrdemAlmoco`, `BeneficioFrequencia` e `Feriado` já tinham `atualizado_em`. A migração `20261024123045_revisoes_catalogos` acrescenta a coluna a `justificativas`, `liberadores` e `chaves_bi`, com preenchimento inicial por `now()`. A migração `20261024151020_revisoes_catalogos_padrao` mantém o padrão `now()` nas três tabelas, para que inserções diretas e testes de contrato continuem válidos; o Prisma atualiza o valor nas gravações da aplicação.

A revisão de `chaves_bi` considera identificador, rótulo, escopo, validade e revogação, sem os contadores de uso. Consultar o BI atualiza `ultimo_uso_em` e `usos`; esses campos não podem invalidar um rascunho aberto. O lote roda em uma transação serializável e reutiliza o mesmo cliente Prisma via `AsyncLocalStorage`, para que os casos de uso de cada catálogo participem da transação sem abrir outra conexão. Qualquer revisão divergente interrompe o lote inteiro com 409.

## Migrações

Dia a dia em desenvolvimento:

```bash
pnpm exec prisma migrate dev --name ajuste
```

Aplicação em produção e ambientes limpos:

```bash
pnpm exec prisma migrate deploy
```

O contêiner da aplicação aplica as migrations na partida com um migrador próprio que registra cada arquivo em `_prisma_migrations`, usa trava consultiva para dois contêineres não aplicarem a mesma migração em paralelo e confere o checksum das migrações já aplicadas. O código está em `docker/app/migrar.mjs`.

## Regeneração do cliente

```bash
pnpm exec prisma generate
```

O `postinstall` executa a regeneração. O código gerado fica em `generated/`, fora do controle de versão, e o runtime o importa de `src/infra/banco.ts` junto com o adaptador `pg`.

## Fuso e datas civis

As datas civis trafegam como texto `YYYY-MM-DD` e são gravadas como `date` a partir do meio-dia UTC, imunes a deslocamentos de fuso na gravação. O dia corrente é resolvido com `TZ_APP` ([ambiente.md](ambiente.md)).

## Retrato das aulas

Cada chamada grava em `aulas_chamada` as aulas previstas no dia, e o retrato fica congelado: a derivação das marcas usa o retrato da chamada, não a grade atual ([ADR-044](adr/044-retratos-da-chamada.md)). A migração `20261013035746_aulas_da_chamada` reconstrói o retrato das chamadas existentes com as aulas que já têm falta registrada mais as aulas ativas do dia da semana criadas até a chamada, incluindo a regra do sábado letivo; aulas criadas depois não entram. Para auditar um banco com histórico, a consulta abaixo compara as aulas ativas do dia com a maior cobertura de marcação de cada chamada:

```sql
select t.nome as turma, f.dia,
       (select count(*) from horarios h
         where h.turma_id = f.turma_id and h.ativo
           and h.vigente_desde <= f.dia
           and (h.vigente_ate is null or f.dia < h.vigente_ate)
           and extract(isodow from f.dia) = any(h.dias_semana)) as aulas_do_dia,
       (select max(m.c) from (
          select count(*) c from faltas fa
           where fa.frequencia_id = f.id group by fa.aluno_id) m) as maior_marcacao
  from frequencias f
  join turmas t on t.id = f.turma_id
 where f.dia >= date '2026-09-28'
 order by f.dia desc, t.nome;
```

Em dias com chamada, `maior_marcacao` menor que `aulas_do_dia` indica grade maior que as marcações registradas; a Chamada mostra a mesma informação no rótulo "falta em X de Y aulas". Depois da correção, o retrato da chamada é a referência do cálculo e a consulta serve para conferir o histórico recuperado.

## Manutenção

Nas consultas SQL manuais, selecione explicitamente o schema do ambiente ou qualifique o nome das tabelas. O parâmetro `schema` das URLs do Prisma não configura clientes como `psql`.

Sessões vencidas acumulam poucas linhas por conta:

```sql
delete from sessoes where expira_em < now();
```

O contador de tentativas se expurga sozinho de tempos em tempos; para limpar de uma vez:

```sql
delete from tentativas_entrada where janela_inicio < now() - interval '1 day';
```

A trilha de auditoria cresce com o uso administrativo. Quando não houver obrigação legal de retenção, a purga pode seguir política própria:

```sql
delete from auditoria where criado_em < now() - interval '1 year';
```

Não há rotina de limpeza automática embutida. Ambientes com poucas contas podem purgar esporadicamente, conforme [operacao.md](operacao.md).

## Backup e restauração

O volume de dados é pequeno e textual. O backup direto por `pg_dump` cobre tudo. Use `DIRECT_URL` com a Session pooler ou uma conexão direta, nunca a Transaction pooler:

```bash
pg_dump "$DIRECT_URL" -F c -f frequenciapp.dump
pg_restore --clean --if-exists -d "$DIRECT_URL" frequenciapp.dump
```

O teste de restauração recomendado é restaurar em um banco vazio e conferir contagens de `alunos` e `frequencias`. A rotina completa está em [operacao.md](operacao.md).

Se a URL contiver o parâmetro `schema`, retire esse parâmetro da conexão usada pelo `pg_dump` e pelo `pg_restore`, que não o reconhecem. Para copiar apenas o Preview de um database compartilhado, use `pg_dump --schema=preview` com o nome correspondente; um dump sem filtro inclui os demais schemas. Teste a restauração em outro banco vazio.

A migração `saida_horario` acrescenta `saidas_antecipadas.horario` (`VARCHAR(5)`, `HH:MM`) como coluna anulável. Saídas anteriores ficam sem horário; novas saídas exigem um horário válido. Cópias JSON antigas continuam aceitas sem o campo.

## Confirmação da Seduc na chamada normal

A migração `20261003011539_confirmacao_seduc_chamada` acrescenta confirmação, data, nome e referência do responsável e revisão própria a `alunos_chamada`. As chamadas existentes começam sem confirmação. A chave composta de frequência e aluno mantém a confirmação vinculada à lista histórica, independente da presença ou falta. Remover a conta preserva o nome do responsável, com a referência anulada.

A operação usa transação serializável e confere tanto a revisão da frequência como `revisao_seduc`. Corrigir a frequência invalida apenas os alunos afetados. A revisão e o horário da chamada não mudam ao confirmar a Seduc. A interface de confirmação fica na Chamada Parcial; os dados existentes continuam nesta tabela quando não há personalização. Uma personalização ou outra chamada mais recente usada como base impede confirmar a versão diária anterior. Detalhes na [ADR-035](adr/035-seduc-na-chamada-normal.md).

## Justificativas por período

A migração `20261015140013_justificativas_antecipadas` acrescenta `JUSTIFICADA` ao enum `tipo_frequencia_parcial` e a coluna anulável `justificativa` (varchar de 10) em `frequencias_parciais`. Registros anteriores mantêm o significado e a coluna nula. Aplicar pelo fluxo de migrações antes de usar a nova opção; o build de produção não migra o banco.

A gravação de um intervalo é serializável e atômica, com trava compartilhada do calendário antes das leituras. Sobreposição não sobrescreve personalizações. A correção da Chamada preserva o retrato e a lista, muda apenas faltas do aluno escolhido e incrementa a revisão. A exclusão de um motivo consulta também as justificativas parciais dentro da transação. A cópia JSON guarda o novo código e continua aceitando cópias antigas sem esse campo. Ver [ADR-046](adr/046-justificativas-antecipadas.md).

A migração `20261025125928_saidas_conferencia_seduc` acrescenta às saídas a assinatura das aulas conferidas, data e nome do responsável pela confirmação e revisão da conferência na SEDUC. A projeção na Chamada Parcial é somente leitura; saídas antigas começam pendentes e não geram duplicatas em `frequencias_parciais`.
