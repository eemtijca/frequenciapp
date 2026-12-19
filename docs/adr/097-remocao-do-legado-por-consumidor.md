# ADR-097: remoção do legado por consumidor qualificado

## Estado

Substituída pela [ADR-100](100-manutencao-minima-em-tres-modulos.md). O módulo Go de manutenção foi removido do repositório; a retirada do legado segue a manutenção mínima em três módulos.

## Contexto

A manutenção auto-hospedada ainda depende de scripts Bash e Node em 38 caminhos. A troca ampla pode interromper upgrade, rollback ou operação antes de o novo caminho estar qualificado.

## Decisão

- O legado é o host do strangler fig; não é renomeado nem refatorado.
- Cada consumidor é migrado ou removido em um PR pequeno.
- Antes da remoção, a ativação precisa comprovar autoridade independente, revogação persistente, continuidade do journal, drenagem, janela e dia civil.
- Upgrade e rollback precisam ser exercitados com OCI real.
- A remoção dos adaptadores `legado`, `ponte` e `adocao` ocorre depois dos consumidores.
- Nenhuma remoção acontece sem autorização explícita.

## Alternativas

- Remover tudo de uma vez: reduz o tempo de transição, mas elimina a ponte antes da qualificação.
- Manter o legado indefinidamente: evita o risco imediato, mas preserva a dívida e a superfície de escrita.
- Remover por arquivo sem inventário de consumidor: pode deixar chamadores quebrados.

## Consequências

O programa L1 será dividido em inventário, remoção por consumidor e limpeza de adaptadores. O CI deve impedir novas referências ao legado depois da remoção. A documentação e o CHANGELOG precisam registrar cada corte.

## Referências

- [Strangler Fig](https://martinfowler.com/bliki/StranglerFigApplication.html)
