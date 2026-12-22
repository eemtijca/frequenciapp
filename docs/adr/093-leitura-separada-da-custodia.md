# ADR-093: Leitura da custódia separada da publicação

## Estado

Substituída pela [ADR-100](100-manutencao-minima-em-tres-modulos.md). O módulo Go de manutenção foi removido do repositório.

## Contexto

Uma atualização composta precisa conferir a cópia vinculada à sua intenção e manter a trava da custódia durante o uso do backup. O supervisor estável precisa interpretar esses registros sem incorporar o código que fixa cópias ou publica a confirmação terminal.

## Decisão

O pacote `custodia` reúne os vínculos e a validação dos membros e registros em uma montagem somente leitura, além da fixação e da publicação no custodiante separado. O supervisor lê os registros sem incorporar os símbolos de escrita ao binário.

Os registros v1 e v2, os digests, os nomes persistidos e a ordem das travas permanecem. O consumidor não usa uma confirmação terminal como autorização de expurgo. A separação de responsabilidades não substitui o isolamento dos processos, descritores e montagens.

## Alternativas

- Manter os leitores e o publicador sem separar as responsabilidades expõe a implementação de escrita na árvore de dependências do supervisor.
- Duplicar o formato e seu validador permite que o custodiante e o supervisor interpretem o mesmo registro de maneiras diferentes.

## Consequências

A receita de custódia verifica que o binário do supervisor não contém os símbolos de escrita da custódia e exercita os processos sintéticos em separado. A publicação continua exigindo o custodiante provisionado. O ensaio não qualifica um cofre em produção nem concede autoridade à CLI estável.
