# ADR-109: folha mensal sob demanda

## Estado

Aceita. Complementa a [ADR-105](105-folha-de-frequencia-paisagem.md). Alterada em parte pela [ADR-114](114-telas-com-menos-passos.md): a folha é uma das opções da janela Exportar.

## Contexto

A escola monta à mão, a cada mês, uma folha de frequência por turma, num modelo já aprovado. A folha da ADR-105 usa o mesmo desenho, mas mostra todos os dias do período, identifica o arquivo por um nome técnico e sai uma turma de cada vez.

## Decisão

- A folha é gerada quando alguém pede. Um desenhista único atende o download no navegador e, em etapas futuras, a gravação no Google Drive e a agenda opcional.
- Nesta etapa só existe o download. Nada passa pelo Drive e nenhum PDF passa pelo servidor.
- Esta nota decide só o download. A gravação no Drive, que abre exceção às [ADR-084](084-relatorio-pdf-da-grade.md) e [ADR-105](105-folha-de-frequencia-paisagem.md) sobre PDF no servidor, terá nota própria na etapa dela.
- Na Grade, no modo Mês, a folha oferece Esta turma ou Todas as turmas. Todas as turmas saem em um ZIP, com um PDF por turma. Se uma turma falhar, nenhum ZIP é baixado.
- Só os dias com chamada viram coluna. Dia letivo sem chamada aparece como aviso antes de gerar.
- A folha mensal inclui o aluno desativado que esteve em alguma chamada do mês, com as marcas até a saída. O relatório detalhado, a planilha e os outros períodos continuam só com alunos ativos.
- Mês aberto exige confirmação e sai com "Parcial até dd/mm" no rodapé, onde a data é a do último dia com chamada. Mês futuro é recusado.
- O hash do retrato continua na auditoria e nos metadados do PDF, e deixa de aparecer na página. O rodapé mostra a data de geração.
- O nome de cada PDF mostra turma e mês, nunca aluno. O nome do ZIP continua genérico.

## Alternativas

- Agendamento como caminho principal: só entregaria na virada do mês e gravaria folhas que ninguém pediu.
- PDF no servidor para o download: rejeitado pelos motivos das [ADR-084](084-relatorio-pdf-da-grade.md) e ADR-105.
- Vários downloads seguidos no formato sem senha: o navegador costuma bloquear.

## Consequências

- Os nomes dentro do ZIP ficam visíveis mesmo com senha, o que revela turma e mês.
- Todas as turmas fazem um pedido de retrato e um registro de auditoria por turma.
- A folha baixada passa a ser guardada por quem a baixou.

## Pendências das próximas etapas

- Gravação no Drive: arquivo na lixeira é tratado como apagado, com teste no dublê do Google.
- Gravação no Drive: a base do hash de conteúdo leva versão (prefixo `v1:`), para o formato poder mudar sem refazer todos os arquivos.
- Botão na Gestão: a rodada interrompida fica registrada, ainda que só no navegador, para a tela mostrar onde parou.
- Agendamento: um teste confere que todo seletor da agenda aparece no exemplo de ambiente, nos dois arquivos do Compose, no chart e no Dockerfile.
