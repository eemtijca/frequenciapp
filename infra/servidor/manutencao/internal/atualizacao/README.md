<!-- Define a decisão de atualização com troca do app e migração opcional. -->

# Decisão one-shot de atualização

Coordenação interna de uma única tentativa de atualização, sem ligação ao lançador estável, aos agendadores ou à produção.

`Executar` recebe do supervisor a política da `agenda`, os modelos Compose já resolvidos, os inventários Git e as expectativas de qualificação. A projeção é refeita com `implantacao.Preparar`. Mudanças fora da troca exclusiva, divergência de primeiro pai e histórico não conferido ou reescrito impedem a operação.

Sem migrações novas e sem insumos compostos, a troca continua em `runtimecompose.Implantar`. A classificação `requer_ensaio` só seleciona `runtimecompose.ImplantarComMigracao` quando há insumos locais protegidos em `Pedido.Transicao`. Essa classe não autoriza DDL: o runtime composto ainda exige as duas provas com assinaturas distintas, o lote fixado, custódia e recuperação comprovada. A sequência é consumida na intenção única, sob a mesma trava. Não há migração isolada, fallback, executor padrão, repetição, rollback ou retomada automática.

A janela e a autoridade são conferidas sob a trava antes da intenção e da partida, e também antes dos efeitos SQL na atualização composta. Depois de a partida síncrona retornar sem erro, o desfecho não depende de a janela permanecer aberta. Após o retrato final e antes de publicar o desfecho, o motor reconfirma sob a mesma trava a intenção e a autoridade para o alvo observado, além da custódia exigida na atualização composta. Se faltar prova conclusiva ou se a autoridade for revogada, a intenção permanece pendente e bloqueia novas partidas.

A suíte offline cobre as recusas compostas sem efeito e dois ciclos da troca exclusiva com trava física, journal e recibos assinados, mas com pilha sintética. Não comprova um ciclo composto. O par fixado atualmente no migrador não é uma passagem de primeiro pai, portanto continua recusado pela decisão one-shot. A fixture hospedada com Engines isolados é optativa e `go test ./...` não a executa. A agenda, a autoridade independente e a continuidade do journal continuam a cargo do supervisor protegido.
