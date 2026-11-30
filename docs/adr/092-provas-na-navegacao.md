# ADR-092: provas específicas ocultas na navegação

## Estado

Aceita.

## Contexto

A área de provas específicas ([ADR-085](085-provas-especificas.md)) ficou na gaveta principal o ano inteiro, entre Relatórios e Alunos ou Gestão. A escola só usa essa área em períodos de prova, como o Enem. Fora desses dias, o item ocupa a navegação da equipe, da Secretaria e do diretor de turma sem servir ao trabalho do dia.

## Decisão

- A coluna `configuracoes.provas_na_navegacao` começa falsa. A administração liga e desliga em Gestão, Configurações, Escola, Geral, no interruptor Provas na navegação, dentro de Recursos da escola. A gravação segue o rascunho único, a revisão e a auditoria das outras configurações.
- Com o recurso desligado, a gaveta da equipe, o menu do celular, a gaveta da Secretaria e o botão Provas do diretor não oferecem a área. Um link `visao=provas` abre o Painel. Com o recurso ligado, a área volta ao lugar de antes, com a mesma operação, consulta, rota e local por aluno.
- Desligar não apaga provas, inscrições, locais, frequência nem rotas. As rotas de `/api/provas` e as capacidades permanecem. A interface só deixa de mostrar o caminho.
- Cópias antigas, sem o campo, continuam válidas. A importação não troca o valor vigente, no mesmo critério dos outros interruptores de recurso.

## Alternativas

- Remover a área e recriar nas próximas provas: perderia locais, frequência e rotas já gravados.
- Esconder só da equipe e deixar a Secretaria e o diretor com o atalho: a escola pediu a área fora da navegação principal até decidir ligar.
- Tratar como preferência do navegador: cada pessoa veria um menu diferente, e a coordenação não saberia se a área está em uso.

## Consequências

- Instalações atuais passam a abrir sem o item até a administração ligar o recurso.
- A migração é aditiva e não reescreve provas já cadastradas.
- Quem só consulta continua sem gravar. O recurso não amplia nem reduz capacidades.
