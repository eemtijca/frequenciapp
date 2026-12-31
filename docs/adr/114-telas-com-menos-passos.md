# ADR-114: telas com menos passos

## Estado

Aceita. Proposta e protótipo aprovados na [issue #643](https://github.com/eemtijca/frequenciapp/issues/643). Altera em parte as decisões [026](026-origem-configuravel-na-chamada.md), [056](056-resumo-da-semana-no-domingo.md), [057](057-resumo-semanal-no-painel.md), [059](059-infrequencia-configuravel.md), [083](083-confirmacao-historica-da-chamada.md), [084](084-relatorio-pdf-da-grade.md), [105](105-folha-de-frequencia-paisagem.md) e [109](109-folha-mensal-sob-demanda.md).

## Contexto

O caminho de todo dia tinha passos que não decidiam nada. Em um celular de 390 por 844 px, a Chamada mostrava seis alunos inteiros antes de rolar. O Painel mostrava um gráfico por vez em um carrossel, e a semana em andamento não aparecia em lugar nenhum. A Grade tinha quatro saídas lado a lado que, no celular, viravam ícones sem nome. Por aluno listava as datas das faltas em sequência, sem mostrar em que parte do mês elas caíam.

Dois critérios orientaram a revisão. O primeiro é procurar o que tirar antes do que acrescentar: as pessoas tendem a resolver somando partes e deixam de considerar a subtração ([Adams e colaboradores, 2021](https://www.nature.com/articles/s41586-021-03380-y)). O segundo é mostrar primeiro o que se usa sempre e deixar o resto a um toque ([divulgação progressiva](https://www.nngroup.com/articles/progressive-disclosure/)).

## Decisão

- **Chamada**: turma e data em uma linha e a lista logo abaixo. Saem o passo de iniciar, as setas de dia, a coluna lateral e o cartão de resumo da turma. A barra de salvar mostra a situação e uma ação só, a do momento. A revisão lista quem está com falta e a justificativa, e reúne na mesma janela a confirmação histórica. Depois de salvar, a ação leva à próxima turma sem chamada.
- **Marcação**: o nome e a F marcam a falta e abrem o cartão da justificativa; só o P desfaz. Um segundo toque deixa de apagar a falta com o motivo já escolhido.
- **Painel**: a próxima turma sem chamada abre com um toque. A semana aparece em dois modos, um dia com todas as turmas ou uma tabela de turmas por dias, inclusive na semana em andamento. Texto, barras e tabela entram no lugar do carrossel e das roscas. O gráfico por período fica recolhido no fim.
- **Grade**: um botão Exportar reúne as quatro saídas em uma janela, com nome e descrição. O detalhe do aluno abre em uma janela, não mais no meio da tabela. O horário de cada aula fica no PDF.
- **Por aluno**: uma turma por vez, com a mesma janela do aluno. Um calendário do mês entra no lugar da sequência de datas.
- **Datas**: no Painel e na Chamada, o calendário é o único caminho para mudar de dia, com o atalho Hoje dentro dele. Em Saídas e Entradas e na Chamada Parcial, as setas continuam, porque ali se percorre um dia depois do outro.

## Alternativas

- Manter as setas de dia na Chamada: elas tiravam da data a largura de dois botões, e quase toda chamada é a de hoje. As outras datas ficam a dois toques.
- Mostrar a semana só no resumo do domingo: a pendência de segunda-feira só apareceria seis dias depois.
- Uma barra de ícones com legenda para as saídas da Grade: quatro nomes não cabem lado a lado em 390 px.

## Consequências

- A Chamada mostra dez alunos inteiros antes de rolar em 390 por 844 px.
- As regras da chamada, as permissões, a API e o banco não mudam.
- Quem usava o segundo toque no nome para desfazer a falta passa a usar o P.
- O relatório por aluno deixa de ordenar por quantidade de faltas. Essa ordem existe no ranking do Resumo, que a Secretaria não vê.
- Escolher um dia da semana passada no Painel ou na Chamada pede o calendário, sem seta.
