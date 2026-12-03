# ADR-094: mapa de pacotes e contextos da manutenção em Go

## Estado

Implementada para revisão. Os renomes de R1 a R3 estão aplicados e o módulo continua inativo por padrão.

## Contexto

O módulo `infra/servidor/manutencao` cresceu como uma entrega única de manutenção. A raiz concentrava o comando de diagnóstico, `runtimecompose` acumulava produção e ensaios, e vários pacotes repetiam contexto no nome. A navegação e a revisão ficaram caras.

## Decisão

O módulo é organizado por contexto de domínio, não por camada técnica:

- `cmd/` contém os binários.
- `internal/` contém a lógica interna, com fronteiras de journal, autoridade, cópia, custódia, retenção, atualização, migração, runtime, diagnóstico e execução.
- Os nomes de pacote são curtos e funcionam como prefixo dos identificadores.
- `diagnostico` é somente leitura e não importa o caminho de escrita.
- `lote` permanece uma folha compartilhada.
- `compose` concentra a produção e os ensaios de runtime.

O mapa completo está em [ARQUITETURA.md](../../infra/servidor/manutencao/ARQUITETURA.md).

## Alternativas

- Manter a raiz como comando e domínio: reduz o diff imediato, mas mantém a CLI acoplada à leitura.
- Introduzir camadas globais `domain`, `application` e `infrastructure`: cria cerimônia e não resolve o acoplamento por contexto.
- Fazer um único PR de renomeação: aumentaria o risco de conflitos e dificultaria a revisão.

## Consequências

Os PRs de estrutura passam a ser pequenos e empilhados. A documentação e o teste de arquitetura precisam acompanhar os nomes. O módulo continua sem autoridade de escrita na instalação real.

## Referências

- [Organizing a Go module](https://go.dev/doc/modules/layout)
- [Package names](https://go.dev/blog/package-names)
- [Pesquisa complementar](../../infra/servidor/manutencao/docs/pesquisa-go-refatoracao.md)
