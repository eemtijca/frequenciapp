# ADR-093: Leitura da custódia separada da publicação

## Estado

Implementada para revisão. Não habilita escrita na instalação existente.

## Contexto

Uma atualização composta precisa conferir a cópia vinculada à sua intenção e manter a trava da custódia durante o uso do backup. O supervisor estável precisa interpretar esses registros sem incorporar o código que fixa cópias ou publica a confirmação terminal.

## Decisão

O pacote `custodiapin` define os vínculos e valida os membros e registros em uma montagem somente leitura. O pacote `custodiadigital` usa esses mesmos contratos, mas mantém a fixação e a publicação no custodiante separado. O supervisor não depende desse pacote de escrita.

Os registros v1 e v2, os digests, os nomes persistidos e a ordem das travas permanecem. O consumidor não usa uma confirmação terminal como autorização de expurgo. A separação dos pacotes não substitui o isolamento dos processos, descritores e montagens.

## Alternativas

- Manter os leitores junto ao publicador expõe a implementação de escrita na árvore de dependências do supervisor.
- Duplicar o formato e seu validador permite que o custodiante e o supervisor interpretem o mesmo registro de maneiras diferentes.

## Consequências

A receita de custódia verifica a ausência da dependência de escrita na compilação do supervisor e exercita os processos sintéticos em separado. A publicação continua exigindo o custodiante provisionado. O ensaio não qualifica um cofre em produção nem concede autoridade à CLI estável.
