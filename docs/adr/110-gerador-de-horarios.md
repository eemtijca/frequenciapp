# ADR-110 | Planejamento semanal e vigência dos horários

## Estado

Aceita.

## Contexto

A coordenação precisa conciliar turmas, professores e disciplinas sem modificar a Chamada a cada tentativa. A consulta de Horários e os relatórios já usam as aulas da turma, com identificadores referenciados pelas faltas e pelos retratos de chamadas. Substituir ou renumerar essas linhas no lugar afetaria a leitura do histórico.

## Decisão

- A administração sempre acessa o gerador. A opção `geradorParaCoordenacao` começa desligada e libera o rascunho e a exportação para a coordenação. A publicação é administrativa. O servidor verifica a permissão a cada operação.
- A escola mantém um rascunho compartilhado em `planejamentos_semanais`. Os vínculos das cargas usam as turmas do cadastro. Os professores são nomes do planejamento, sem criação de conta. A gravação condicional à revisão impede sobrescrita entre acessos.
- Um Web Worker executa a busca por restrições no próprio dispositivo. Primeiro reserva as aulas fixas. Em seguida prioriza as escolhas com menos horários compatíveis. Para cada tempo obrigatório, verifica se há um pareamento entre professores e turmas. A conferência detecta disputas mesmo quando há docentes livres para outras disciplinas. Depois de preencher as cargas, tenta trocas encadeadas entre dois tempos. Só mantém melhorias que não aumentem os totais de janelas, repetições diárias de uma disciplina ou concentração das aulas das turmas. Os limites de trabalho permitem interromper a busca e distinguir uma impossibilidade comprovada de uma tentativa inconclusiva.
- A API valida o plano mesmo quando o cliente envia os dados diretamente. Um rascunho pode ter aulas por distribuir. A publicação exige todas as cargas atendidas e uma prévia conferida. A assinatura da prévia inclui a revisão, a data, as turmas e as aulas existentes e projetadas. Cada confirmação refaz a projeção em transação serializável.
- O início de uma versão pertence à nova grade. O fim da anterior é exclusivo. O banco permite reutilizar a ordem em outra vigência. A Chamada lê a grade do dia dentro da transação de salvamento. O retrato gravado continua prevalecendo no histórico.
- A nova versão troca os tempos que cruzam a faixa planejada nos dias selecionados. Conserva os demais turnos, os dias fora da seleção e as aulas desativadas. A aula provisória sem disciplinas de 00:00 a 23:59 é retirada por inteiro. O cadastro de horários recebe as disciplinas. O nome e a disponibilidade do professor ficam no planejamento, com o nome também disponível na exportação da grade.
- As cópias JSON preservam as vigências. A importação só cria o rascunho na ausência de outro e não concede acesso nem publica o plano. Uma versão que se sobrepõe a outra no destino conta como conflito.

## Alternativas

Sobrescrever diretamente as aulas da turma dificultaria preparar o próximo período e manter o histórico. Uma fila de processamento no servidor acrescentaria a necessidade de agendar e cancelar tarefas compartilhadas. O cálculo local mantém cada tentativa com a pessoa que iniciou o trabalho e permite revisar a proposta antes de salvá-la.

## Consequências

A versão inicial cobre uma semana recorrente por planejamento. Todas as turmas do plano usam os mesmos dias e tempos. Professores que atuam em várias turmas devem aparecer uma única vez. A verificação de choque de professor abrange as cargas do plano. Compromissos externos devem ser marcados como indisponíveis.

O cálculo busca uma solução válida dentro de um limite de trabalho e pode terminar sem encontrar uma distribuição. Nesse caso a proposta anterior permanece. As aulas fixas só são removidas por edição explícita ou com confirmação das mudanças que afetam a posição.

A publicação aceita hoje ou uma data futura. O servidor recusa o início quando há uma chamada salva ou uma presença parcial por aula a partir desse dia, ou quando outra grade já está agendada para data posterior. O registro parcial depende da numeração das aulas. Uma justificativa de dia inteiro não depende dessa numeração. É possível substituir uma versão agendada desde a mesma data enquanto não houver chamadas no período.

As [instruções de operação](../operacao.md#gerador-de-horários) e o [contrato da API](../api.md#gerador-de-horários) detalham o fluxo.
