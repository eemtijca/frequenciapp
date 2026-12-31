# Modelo de dados

Entidades, invariantes e derivações. A coordenação faz uma chamada por turma e dia, compartilhada pela equipe, com todos os presentes por padrão e apenas as faltas registradas. Cada falta pode ter um código de justificativa (FJ). A saída antecipada é um registro separado da chamada, com momento, horário, justificativa e responsável pela liberação. A administração cuida das contas, dos cadastros e dos recursos ligados; a secretaria consulta o Painel, as grades de relatório e as provas específicas.

## Usuário (usuario)

| Campo        | Tipo     | Observação                                               |
| ------------ | -------- | -------------------------------------------------------- |
| id           | uuid     | Gerado pelo banco.                                       |
| email        | texto    | Único sem diferenciar caixa, por índice funcional.       |
| senhaHash    | texto    | scrypt com sal e formato versionado.                     |
| nome         | texto    | Nome de tratamento usado na saudação.                    |
| papel        | enum     | `ADMIN`, `COORDENACAO`, `SECRETARIA` ou `DIRETOR_TURMA`. |
| ativo        | booleano | Desativado perde o acesso na próxima requisição.         |
| criadoEm     | data     |                                                          |
| atualizadoEm | data     |                                                          |

Não há telefone, CPF, matrícula ou qualquer outro dado pessoal. A administração configura tudo e a coordenação registra a frequência. O administrador inicial é criado pelo comando `criar-admin` com credenciais do ambiente; as contas de coordenação nascem pelo comando `criar-coordenacao` ou pela área de Gestão.

Invariantes de segurança da camada de aplicação: nunca remover o último administrador ativo, nunca rebaixar nem desativar a própria conta e desativar uma conta encerra as sessões dela na hora.

No diretor de turma, a coluna `email` guarda o identificador de entrada, sem arroba, e a senha é a palavra-chave. A conta tem cadastro próprio e não aparece na Equipe.

## Vínculo do diretor (vinculo_diretor)

| Campo       | Tipo | Observação                                                |
| ----------- | ---- | --------------------------------------------------------- |
| id          | uuid | Gerado pelo banco.                                        |
| usuarioId   | uuid | Conta do diretor; o vínculo sai junto com a conta.        |
| turmaId     | uuid | Turma de origem acompanhada; a turma fica protegida.      |
| inicio      | data | Dia civil em que o vínculo começa a valer.                |
| fim         | data | Último dia em que vale, inclusive; nulo enquanto vigente. |
| criadoPorId | uuid | Quem criou; anulável.                                     |
| criadoEm    | data |                                                           |

Um vínculo vigente por diretor e turma. O fim é registrado, nunca apagado, salvo o vínculo retirado no mesmo dia em que começou.

## Credencial do diretor (credencial_diretor)

| Campo            | Tipo     | Observação                                           |
| ---------------- | -------- | ---------------------------------------------------- |
| usuarioId        | uuid     | Um por diretor.                                      |
| emitidaEm        | data     | Emissão da palavra-chave vigente.                    |
| expiraEm         | data     | Validade; renovada quando o diretor troca a palavra. |
| primeiroUsoEm    | data     | Primeira entrada depois da emissão.                  |
| revogadaEm       | data     | Revogação, que vence a validade.                     |
| motivoRevogacao  | texto    | Até 200 caracteres.                                  |
| trocaObrigatoria | booleano | Verdadeiro da emissão até a primeira troca.          |

## Parâmetros de acesso (parametros_acesso)

Linha única (`principal`) com validade da palavra-chave, horas da sessão do diretor, tentativas de entrada por dispositivo e por login, janela das tentativas, categorias visíveis ao diretor (sempre com faltas) e limite de risco. As faixas são conferidas no banco e na aplicação.

## Tentativa de entrada (tentativa_entrada)

Contagem por chave (dispositivo e login, ou só login) e início da janela. A linha recomeça quando a janela vence e sai no expurgo ocasional.

## Série (serie)

| Campo    | Tipo    | Observação                                         |
| -------- | ------- | -------------------------------------------------- |
| id       | uuid    | Gerado pelo banco.                                 |
| nome     | texto   | Único sem diferenciar caixa, por índice funcional. |
| ordem    | inteiro | Ordem de exibição, com verificação de positivos.   |
| criadoEm | data    |                                                    |

A série organiza as turmas, por exemplo "1º ano". A exclusão é barrada enquanto houver turmas.

## Turma (turma)

| Campo    | Tipo  | Observação                                     |
| -------- | ----- | ---------------------------------------------- |
| id       | uuid  | Gerado pelo banco.                             |
| serieId  | uuid  | Série à qual pertence; restrição impede órfão. |
| nome     | texto | Letra ou rótulo; único por série sem caixa.    |
| criadoEm | data  |                                                |

O rótulo de exibição é composto por série e nome, por exemplo "1º ano A". A exclusão é barrada quando ainda há alunos ou frequências. O caminho adequado é mover os alunos e preservar o histórico.

## Aluno (aluno)

| Campo                | Tipo     | Observação                                                     |
| -------------------- | -------- | -------------------------------------------------------------- |
| id                   | uuid     | Gerado pelo banco.                                             |
| turmaId              | uuid     | Turma atual, de onde parte a frequência diária.                |
| turmaOriginalId      | uuid     | Turma de origem para a consulta agrupada.                      |
| nome                 | texto    | Nome do aluno, de 2 a 100 caracteres.                          |
| ordem                | inteiro  | Ordem de apresentação dentro da turma atual.                   |
| ativo                | booleano | Desativado sai das frequências futuras e preserva o histórico. |
| desistenteEm         | data     | Data opcional da desistência; bloqueia novas marcas.           |
| situacaoAtualizadaEm | data     | Última alteração da desistência para o envio incremental.      |
| criadoEm             | data     |                                                                |

A origem nasce igual à turma atual e é preservada quando a administração transfere o aluno. Nomes de alunos são dados pessoais mínimos e necessários à finalidade de frequência, conforme [lgpd.md](lgpd.md). A exclusão apaga o aluno e as faltas dele; a desativação apenas o retira das frequências futuras. A desistência mantém o aluno na Chamada, preserva as faltas anteriores e retira suas marcas e contagens a partir da data registrada.

## Aula (horario)

| Campo      | Tipo     | Observação                                                  |
| ---------- | -------- | ----------------------------------------------------------- |
| id         | uuid     | Gerado pelo banco.                                          |
| turmaId    | uuid     | Turma dona da grade; cascata na exclusão da turma.          |
| ordem      | inteiro  | Ordem da aula no dia, positiva e única por turma.           |
| inicio     | texto    | Horário inicial `HH:MM`.                                    |
| fim        | texto    | Horário final `HH:MM`, posterior ao início.                 |
| diasSemana | inteiro  | Dias ISO da aula, de 1 (segunda) a 6 (sábado); sem domingo. |
| ativo      | booleano | Aula desativada sai das próximas chamadas.                  |
| criadoEm   | data     |                                                             |

Toda turma nasce com uma aula padrão (ordem 1, 00:00 às 23:59, de segunda a sábado), que a administração ajusta quando quiser. A aula com faltas registradas não é excluída, apenas desativada.

## Ordem do almoço (ordem_almoco)

| Campo        | Tipo    | Observação                                               |
| ------------ | ------- | -------------------------------------------------------- |
| diaSemana    | inteiro | De 1 (segunda) a 6 (sábado); parte da chave.             |
| turmaId      | uuid    | Turma; parte da chave. Excluir a turma remove a posição. |
| posicao      | inteiro | A partir de 1, única no dia.                             |
| inicio       | texto   | Horário da turma no almoço, em `HH:MM`, ou nulo.         |
| atualizadoEm | data    |                                                          |

A administração define a ordem de cada dia em Gestão, Configurações, Horários, e a aba Horários mostra a ordem do dia consultado. Gravar um dia substitui a lista inteira, e os horários, quando informados, seguem a ordem das turmas. A cópia JSON inclui a ordem.

## Prova bimestral (prova_bimestral)

| Campo        | Tipo  | Observação                                          |
| ------------ | ----- | --------------------------------------------------- |
| id           | uuid  |                                                     |
| turmaId      | uuid  | Turma. Excluir a turma remove as provas.            |
| dia          | data  | Data da prova, de hoje em diante e fora do domingo. |
| inicio       | texto | `HH:MM`.                                            |
| fim          | texto | `HH:MM`, depois do início.                          |
| disciplina   | texto | De 1 a 80 caracteres.                               |
| criadoEm     | data  |                                                     |
| atualizadoEm | data  |                                                     |

O horário de provas é temporário. A administração cadastra a mesma prova para várias turmas de uma vez, e uma turma não pode ter duas provas em janelas que se cruzam no mesmo dia. A aba Horários mostra só as datas de hoje em diante; encerrar o período apaga todas as linhas, e as provas não entram na cópia JSON ([ADR-080](adr/080-horario-de-provas-bimestrais.md)).

## Prova específica (prova_especifica)

| Campo           | Tipo     | Observação                                            |
| --------------- | -------- | ----------------------------------------------------- |
| id              | uuid     |                                                       |
| nome            | texto    | De 1 a 120 caracteres.                                |
| local           | texto    | Opcional, até 120 caracteres.                         |
| latitude        | real     | Opcional, de -90 a 90, em graus decimais.             |
| longitude       | real     | Opcional, de -180 a 180; vem com a latitude.          |
| dia             | data     | Data civil; pode ser passada ou cair no domingo.      |
| origemRota      | texto    | Opcional, até 200 caracteres. Campo livre da partida. |
| origemLatitude  | real     | Opcional, de -90 a 90. Vem com a longitude da origem. |
| origemLongitude | real     | Opcional, de -180 a 180.                              |
| rotaCriterio    | texto    | Opcional: `tempo` ou `distancia`.                     |
| rotaVoltar      | booleano | Opcional. Verdadeiro inclui a volta à origem.         |
| rotaOrdem       | json     | Opcional. Chaves das paradas na ordem escolhida.      |
| criadoEm        | data     |                                                       |
| atualizadoEm    | data     |                                                       |

A origem da rota não tem município padrão. O texto e o ponto são os que a equipe gravou. A primeira parada sai do trajeto desde esse ponto ([ADR-090](adr/090-rota-da-prova.md)).

## Participante da prova (participante_prova)

| Campo        | Tipo     | Observação                                                   |
| ------------ | -------- | ------------------------------------------------------------ |
| id           | uuid     |                                                              |
| provaId      | uuid     | Prova. Excluir a prova remove a inscrição.                   |
| alunoId      | uuid     | Aluno. Excluir o aluno remove a inscrição. Único por prova.  |
| presente     | booleano | Nulo é sem registro, verdadeiro é presente, falso é ausente. |
| local        | texto    | Opcional, até 120 caracteres. Nulo herda o local da prova.   |
| latitude     | real     | Opcional. Com local próprio e sem ponto, não herda o ponto.  |
| longitude    | real     | Opcional, junto com a latitude.                              |
| criadoEm     | data     |                                                              |
| atualizadoEm | data     |                                                              |

As coordenadas vêm do mapa do OpenStreetMap, do GPS do aparelho ou da digitação, e descrevem o local da prova ou o local próprio do aluno; uma restrição do banco exige as duas ou nenhuma, dentro da faixa geográfica ([ADR-086](adr/086-mapa-openstreetmap-para-locais-de-prova.md), [ADR-089](adr/089-local-por-aluno-na-prova.md)). Só aluno ativo e sem desistência entra na prova; quem já está inscrito continua se depois for desativado. A frequência da prova é independente da Chamada e das planilhas, e as provas específicas não entram na cópia JSON ([ADR-085](adr/085-provas-especificas.md)).

## Frequência (frequencia)

| Campo           | Tipo    | Observação                                        |
| --------------- | ------- | ------------------------------------------------- |
| id              | uuid    | Gerado pelo banco.                                |
| turmaId         | uuid    | Turma registrada; exclusão barrada com histórico. |
| dia             | date    | Dia civil da escola.                              |
| revisao         | inteiro | 1 na criação; cresce a cada atualização.          |
| criadoPorId     | uuid    | Quem criou; anulável quando a conta é excluída.   |
| atualizadoPorId | uuid    | Quem salvou por último; anulável.                 |
| atualizadoEm    | data    | Momento do último salvamento.                     |

A unicidade de (turma, dia) faz o banco rejeitar duplicatas: existe **uma frequência por turma e dia**, compartilhada por toda a coordenação. A revisão implementa concorrência otimista entre dispositivos dentro de uma transação serializável (ADR-007), e a autoria sobrevive à exclusão da conta.

## Lista da chamada (alunoDaChamada)

| Campo        | Tipo | Observação                                  |
| ------------ | ---- | ------------------------------------------- |
| frequenciaId | uuid | Chamada do dia; exclusão em cascata.        |
| alunoId      | uuid | Aluno que estava na lista, presente ou não. |

Fixa quem fez parte de cada chamada. Na primeira gravação, a lista é a relação atual da turma; depois, a lista gravada continua, e só o dia corrente recebe quem entrou na turma. Mover um aluno de turma não altera as chamadas já salvas ([ADR-022](adr/022-lista-da-chamada-e-turma-reorganizada.md)).

## Falta (falta)

| Campo         | Tipo  | Observação                                                    |
| ------------- | ----- | ------------------------------------------------------------- |
| frequenciaId  | uuid  | Frequência do dia.                                            |
| alunoId       | uuid  | Aluno ausente.                                                |
| horarioId     | uuid  | Aula em que faltou.                                           |
| justificativa | texto | Código do catálogo; nulo quando a falta é simples.            |
| observacao    | texto | Observação opcional, usada principalmente no código "Outros". |

A presença não gera linha: quem não tem falta na frequência do dia esteve presente na aula. Uma frequência salva sem faltas significa todos presentes, que é o caso comum. A falta com justificativa vira **FJ**; sem justificativa permanece **F**. No modo por aula, o aluno que sai no meio do dia fica com falta apenas nas aulas que perdeu, e a marca vira **S** quando a falta cobre parte das aulas. O catálogo de justificativas vem da tabela `justificativas`, é editável na Gestão e vale para a falta e para a saída; o código é estável e o rótulo pode mudar. A saída também pode guardar a justificativa em texto livre, sem código, e quem libera sai do catálogo `liberadores`, também editável na Gestão.

## Saída antecipada (saida_antecipada)

| Campo             | Tipo  | Observação                                                                             |
| ----------------- | ----- | -------------------------------------------------------------------------------------- |
| id                | uuid  | Gerado pelo banco.                                                                     |
| alunoId           | uuid  | Aluno que saiu; cascata na exclusão do aluno.                                          |
| dia               | date  | Dia civil da saída.                                                                    |
| momento           | texto | Código do momento: aulas, intervalos e almoço.                                         |
| horario           | texto | `HH:MM` em que o aluno saiu. Anulável nos registros anteriores; obrigatório nos novos. |
| justificativa     | texto | Código do catálogo; nulo quando a justificativa foi escrita.                           |
| observacao        | texto | Observação opcional de intervalos e almoço, no tipo Outros.                            |
| texto             | texto | Até 100 caracteres. Sem código, é a justificativa. Na aula, pode complementar o tipo.  |
| liberadoPorCodigo | texto | Código do catálogo de quem libera; nulo no histórico antigo.                           |
| liberadoPorId     | uuid  | Conta da equipe nos registros antigos; anulável.                                       |
| criadoPorId       | uuid  | Quem registrou; anulável.                                                              |
| criadoEm          | data  | Momento do registro.                                                                   |

A unicidade de (aluno, dia) impede dois registros no mesmo dia; a correção é remover o registro com auditoria. A saída não altera a presença nem a falta do dia: é uma informação separada, usada nos relatórios e nos indicadores.

## Configuração (configuracao)

| Campo                         | Tipo     | Observação                                                            |
| ----------------------------- | -------- | --------------------------------------------------------------------- |
| id                            | texto    | Linha única `principal`, criada na migração.                          |
| frequenciaPorAula             | booleano | Liga a chamada por aula, os chips de aulas e a marca S.               |
| saidaAntecipada               | booleano | Mostra a área de saídas antecipadas e o relatório semanal.            |
| provasNaNavegacao             | booleano | Mostra a área de provas específicas na navegação. O padrão é ocultar. |
| origemNaChamada               | booleano | Habilita a indicação de origem nas séries ou turmas selecionadas.     |
| infrequenciaAtencaoPercentual | inteiro  | Fim da faixa verde do card de Infrequência; padrão 10.                |
| infrequenciaCriticaPercentual | inteiro  | Fim da faixa âmbar e início da vermelha; padrão 20.                   |
| atualizadoEm                  | data     | Momento da última alteração.                                          |
| atualizadoPorId               | uuid     | Quem alterou; anulável.                                               |

Os recursos são ligados e desligados na Gestão, com auditoria. Desligar não apaga dados: a chamada por aula volta a valer quando religada, as saídas permanecem consultáveis pelos relatórios e as provas específicas continuam gravadas quando a área sai da navegação. Os dois limites de infrequência são inteiros de 0 a 100, com atenção menor que crítica, e valem para o card do Painel e para a linha de referência do resumo semanal; os percentuais brutos de Relatórios, FrequenciBI e benefícios não mudam.

A seleção de origem é armazenada nas relações `configuracoes_origem_series` e `configuracoes_origem_turmas`, com referências ao cadastro e chave composta com a configuração. A Chamada usa a união das duas seleções, condicionada a `origemNaChamada`. Uma série selecionada inclui suas turmas atuais e futuras. Reativar recupera a seleção preservada; o recurso não modifica o nome ou a turma original do aluno.

## Justificativa (justificativa)

| Campo    | Tipo     | Observação                                                         |
| -------- | -------- | ------------------------------------------------------------------ |
| id       | uuid     | Gerado pelo banco.                                                 |
| codigo   | texto    | Código estável, único sem diferenciar caixa; até 10 caracteres.    |
| rotulo   | texto    | Nome exibido, de 2 a 60 caracteres; editável.                      |
| ativo    | booleano | Desativada sai das opções novas e continua resolvendo o histórico. |
| criadoEm | data     |                                                                    |

O catálogo nasce com os 12 códigos do aplicativo de referência e é editado em Gestão, Configurações, Justificativas. A exclusão é bloqueada quando há faltas ou saídas usando o código; o caminho é desativar. A lista aparece em ordem alfabética pelo rótulo.

## Quem libera (liberador)

| Campo    | Tipo     | Observação                                                         |
| -------- | -------- | ------------------------------------------------------------------ |
| id       | uuid     | Gerado pelo banco.                                                 |
| codigo   | texto    | Código estável, único sem diferenciar caixa; até 20 caracteres.    |
| rotulo   | texto    | Nome exibido, de 2 a 60 caracteres; editável.                      |
| ativo    | booleano | Desativado sai das opções novas e continua resolvendo o histórico. |
| criadoEm | data     |                                                                    |

O catálogo começa vazio e é editado em Gestão, Configurações, Quem libera as saídas. A exclusão é bloqueada quando há saída usando o código; o caminho é desativar. A lista aparece em ordem alfabética pelo rótulo, e a saída guarda o código, não o nome, para o rótulo poder mudar sem perder o histórico.

## Benefício e regra de frequência (beneficio_frequencia)

| Campo                      | Tipo            | Observação                                                      |
| -------------------------- | --------------- | --------------------------------------------------------------- |
| id                         | uuid            | Gerado pelo banco.                                              |
| nome                       | texto           | De 2 a 60 caracteres, único sem diferenciar caixa; editável.    |
| percentualMinimoFrequencia | inteiro         | De 1 a 100, em percentual das aulas do mês.                     |
| aulasPorDia                | inteiro ou nulo | De 1 a 30 na projeção dos dias com aulas; nulo usa a grade.     |
| faltasJustificadasContam   | booleano        | Falso por padrão: só faltas sem justificativa entram no limite. |
| ativo                      | booleano        | Inativo deixa de gerar alerta na Chamada.                       |
| criadoEm, atualizadoEm     | data            |                                                                 |

Alimenta o alerta de faltas da Chamada (ver [beneficios-frequencia.md](beneficios-frequencia.md)). A migração insere uma linha inicial, e a administração edita em Gestão, Configurações, Benefícios e frequência mínima. Nenhum histórico depende da linha: os alertas são calculados a cada leitura, então excluir um benefício não altera frequências salvas. A cópia JSON inclui os benefícios, e a restauração compara por nome.

## Integração com a planilha (integracao_planilha)

Linha única da integração opcional com o Google Planilhas. Guarda a situação, o endereço `/exec`, o token compartilhado, o esquema lido, a assinatura para detectar deriva, a autoria e a janela do modo completo (`modo`, `modoCompletoAte`). Token e esquema ficam fora da cópia JSON e o endereço nunca chega ao navegador.

## Sincronização da planilha (sincronizacao_planilha)

Histórico de envios, uma linha por turma de origem: período, modalidade (conservador ou completo), contagens de células preenchidas, substituídas, limpas, removidas e puladas, alunos e colunas criados, hash do plano, resultado, erro opcional, autoria e data. Serve ao cálculo de chamadas alteradas depois do último envio e à prestação de contas.

## Esquema da planilha

O aplicativo lê o esquema de cada aba (linha de cabeçalho, coluna de aluno, colunas de dia com data, coluna de total inclusive por fórmula, mesclagens, congelamento e limites) e guarda o mapa aba por turma de origem. Uma assinatura do cabeçalho é revalidada antes de cada escrita. O dataframe da turma de origem, montado a partir da Grade, alimenta o CSV e o envio: alunos ativos, turma atual, P, F, FJ e S por dia e totais.

## Feriado (feriado)

| Campo        | Tipo  | Observação                                                               |
| ------------ | ----- | ------------------------------------------------------------------------ |
| dia          | data  | Chave primária. Dia civil, comum a todas as turmas, sem repetição anual. |
| nome         | texto | Até 120 caracteres.                                                      |
| origem       | enum  | `MANUAL` no cadastro da Gestão e na restauração; `API` na sincronização. |
| criadoEm     | data  |                                                                          |
| atualizadoEm | data  |                                                                          |
| criadoPorId  | uuid  | Quem gravou; anulável.                                                   |

A origem importada bloqueia nova sincronização até a senha do administrador. Remover todos os feriados importados deixa o botão ativo de novo. A data com chamada salva não pode ser criada como feriado.

## Período letivo (periodo_letivo)

| Campo        | Tipo    | Observação                                       |
| ------------ | ------- | ------------------------------------------------ |
| ano          | inteiro | Chave primária: um período por ano.              |
| inicio       | data    | Primeiro dia letivo, do próprio ano.             |
| fim          | data    | Último dia letivo, igual ou posterior ao início. |
| criadoEm     | data    |                                                  |
| atualizadoEm | data    |                                                  |

Fica na tabela `periodos_letivos` e vale para todas as turmas. Fora do período não há registro novo de chamada; o que já foi salvo continua editável. Um ano sem período é recusado quando algum ano anterior tem cadastro ([ADR-108](adr/108-periodo-letivo.md)). A cópia JSON inclui os períodos, e a restauração cria os anos ausentes sem sobrescrever os divergentes.

## Auditoria (auditoria)

| Campo     | Tipo  | Observação                                     |
| --------- | ----- | ---------------------------------------------- |
| id        | uuid  | Gerado pelo banco.                             |
| usuarioId | uuid  | Quem agiu; fica nulo se a conta for excluída.  |
| acao      | texto | Nome curto da ação, por exemplo `serie.criar`. |
| alvo      | texto | Referência sem dados pessoais de alunos.       |
| criadoEm  | data  |                                                |

A trilha registra ações administrativas e trocas de senha sempre na mesma transação da ação. Não registra nomes de alunos nem conteúdo de frequências, apenas quem fez, o quê e quando.

## Derivação da marca

A marca de um aluno em um dia considera as chamadas que o tinham na lista, as aulas da turma dessas chamadas e as faltas registradas:

1. **FJ** quando todas as faltas do aluno no dia têm justificativa do catálogo. Conta como ausência no total (F + FJ).
2. **F** quando o aluno falta em todas as aulas do dia sem justificativa, ou quando a falta está registrada em aula que saiu da grade. A falta prevalece mesmo depois de o aluno mudar de turma; na dúvida de transferência, prevalece a confirmação mais recente por aluno e dia.
3. **S** (presença parcial) quando o aluno falta em parte das aulas da turma da chamada e esteve presente no restante, caso de quem saiu antes do fim ou chegou depois. A marca existe apenas no modo por aula.
4. **P** quando o aluno estava na lista de uma chamada daquele dia e não há falta dele.
5. **Vazia** quando o aluno não estava em nenhuma chamada do dia; células vazias na grade significam ausência de frequência, não presença.

Dados sem lista, como cópias antigas, seguem a regra anterior: a chamada do aluno é a da turma atual.

A implementação pura está em `src/domain/frequencia.ts` e é compartilhada pelo servidor e pela interface, para manter a grade, o histórico e o painel coerentes com a chamada.

## Grade por turma de origem

A consulta de grade monta linhas com os alunos ativos da turma de origem escolhida, ordenados pela ordem de apresentação, e colunas com os dias do período: um dia, uma semana de aula (segunda a sexta), um período personalizado ou o mês, com limite de 366 dias. Cada linha carrega o total de dias com falta, com falta justificada, com presença parcial e com frequência, além do acumulado de F + FJ de todo o histórico. A tela mostra esses totais do período, a proporção de aulas faltadas na célula S e, na janela do aluno, o detalhe de cada falta. O relatório detalhado e a folha de frequência usam o mesmo modelo, lido em uma única transação RepeatableRead, com instante e hash do retrato. A folha lê a marca de cada dia, inclusive a presença, e deixa em branco o dia sem frequência. A primeira coluna fica fixa durante a rolagem horizontal. Uma saída antecipada no dia fica registrada no relatório por aluno e nas estatísticas da área de saídas, sem alterar a marca. O modelo `FaltaAluno` colapsa múltiplos códigos de justificativa do mesmo aluno e dia; o retrato do servidor lê as linhas cruas de `faltas` para o PDF não perder esses códigos.

## Entrada atrasada (entrada_atrasada)

Novos registros também guardam o momento (aula ou pausa) e o código/nome do responsável selecionado no catálogo de Quem libera. Esses campos são anuláveis para os históricos e opcionais nas cópias antigas. O nome do responsável é um retrato do registro e não acompanha renomeações; a autoria autenticada permanece separada.

O registro guarda aluno, turma e rótulo da turma no momento do registro, data civil, horário `HH:mm`, motivo de até 200 caracteres, nome de quem registrou, autoria anulável e criação. A chave (aluno, dia) impede duplicação, independentemente de saída registrada no mesmo dia. Transferências não alteram a turma histórica. A entrada não gera falta ou presença. Alunos desativados e desistentes na data não podem receber novo registro. Remoção para correção é auditada; linhas já enviadas ao Google permanecem intactas.

## Trabalho (trabalho)

A fila genérica guarda tipo, chave de idempotência, estado, prioridade, payload mínimo, tentativas, disponibilidade, reserva, resultado e um código curto de erro. O payload contém apenas identificadores, datas e escopos, nunca nome, matrícula, justificativa ou conteúdo de planilha. `trabalho_eventos` registra cada transição e tentativa, sem repetir o payload.

Estados: `PENDENTE`, `DISPONIVEL`, `EM_EXECUCAO`, `AGUARDANDO`, `CONCLUIDO`, `FALHOU`, `CONFERENCIA` e `CANCELADO`. A reserva usa `reserva_id` e prazo de dez minutos, com heartbeat de um minuto. Um worker vencido não finaliza o item de outro. A chave de idempotência é o SHA-256 do tipo e do escopo canônico; um índice único parcial funde pedidos iguais enquanto o trabalho está aberto. `CONFERENCIA` exige ação humana e não é reenfileirada automaticamente. O histórico é expurgado pelo trabalho `EXPURGO_TRABALHOS`.
