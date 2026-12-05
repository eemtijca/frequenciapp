# ADR-096: unidade, integração e ensaios opt-in da manutenção

## Estado

Parcialmente implementada. Os ensaios de `compose` já usam `//go:build integration` e rodam em job separado. A movimentação física para `tests/integracao/compose` e o agrupamento dos arquivos `engine_*` ficam para R2c.

## Contexto

`go test ./...` precisa ser rápido e não deve compilar o harness pesado de Engine, Compose, PostgreSQL ou cgroup. Hoje o pacote `compose` reúne produção e dezenas de arquivos de ensaio, e alguns testes exigem serviços externos.

## Decisão

- Unidade: perto do código, sem Docker, PostgreSQL, Compose ou Engine.
- Integração: `//go:build integration`, em `tests/integracao/compose` ou no pacote de integração, com job separado.
- Ensaios opt-in: `workflow_dispatch` para DDL, contato cgroup, PostgreSQL real e Compose descartável.
- `testdata` guarda fixtures e templates; arquivos `.go` que não são compilados precisam ser documentados.
- `go test ./...` não compila o harness de integração.
- O job de integração roda com timeout explícito e limpeza.

## Alternativas

- Manter tudo em `go test ./...`: reduz a configuração, mas deixa o loop padrão lento e dependente de serviços.
- Usar `testing.Short()` para tudo: não separa o custo de compilação e depende de disciplina.
- Mover todos os testes para fora do pacote: exigiria expor API interna e aumentaria a superfície.

## Consequências

O R2b e o R2c precisam inventariar os cenários e preservar a cobertura. O CI ganha um job de integração e o job comum fica mais previsível. Os ensaios manuais continuam separados.

## Referências

- [Build constraints](https://pkg.go.dev/cmd/go#hdr-Build_constraints)
- [Go Test Comments](https://go.dev/wiki/TestComments)
- [Pesquisa complementar](../../infra/servidor/manutencao/docs/pesquisa-go-refatoracao.md)
