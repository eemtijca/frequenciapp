# ADR-108: período letivo por ano

## Estado

Aceita.

## Contexto

O calendário só conhecia feriados. Depois do último dia de aula, o aplicativo continuava oferecendo a chamada, contando turmas pendentes no Painel e enviando lembretes. Cadastrar cada data restante como feriado daria muito trabalho e não cobriria janeiro.

## Decisão

- A tabela `periodos_letivos` guarda o primeiro e o último dia letivo de cada ano. A administração edita em Gestão, Calendário letivo, no mesmo rascunho dos feriados.
- Fora do período não há registro novo na Chamada nem na Chamada Parcial. A conferência ocorre dentro da transação, sob a trava do calendário.
- Registros já salvos continuam aceitando correção, inclusive os que ficaram fora de um período cadastrado depois.
- Um ano sem período fica fechado quando algum ano anterior tem período, para o encerramento não reabrir em 1º de janeiro. Sem nenhum período anterior, o comportamento antigo permanece.
- Painel, resumo da semana, estimativa dos benefícios e lembretes de chamada pendente tratam essas datas como dias sem aula.
- Saídas, Entradas, provas e a planilha mensal não mudam.

## Alternativas

- Guardar somente a data final: não descreveria o começo do ano.
- Recusar a gravação do período quando houver chamada fora dele: travaria o cadastro por um lançamento antigo, que deve ser preservado.

## Consequências

- A migração é aditiva. Instalações sem cadastro não mudam de comportamento.
- No começo de cada ano, a administração precisa cadastrar o período antes da primeira chamada.
