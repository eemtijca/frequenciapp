# ADR-095: política de nomes e organização de testes da manutenção

## Estado

Implementada para revisão. Os nomes dos pacotes foram encurtados em R2a e R3.

## Contexto

Nomes como `runtimecompose`, `migracaooperacional`, `ciclomanutencao` e `custodiadigital` repetiam contexto e dificultavam a leitura. Os testes de `compose` estavam concentrados em dezenas de arquivos `engine_*`, com o cenário codificado no nome do arquivo.

## Decisão

Nomes:

- pacote em minúsculas, sem underscore, com no máximo 12 caracteres, salvo exceção registrada;
- evitar `util`, `common`, `misc`, `api` e `types`;
- usar o nome do pacote como contexto e não repetir o contexto nos identificadores;
- manter `lote` como folha compartilhada;
- usar `troca` para o efeito e `atualizacao` para a decisão.

Testes:

- nomes de teste longos e descritivos;
- arquivos curtos e por área;
- `t.Run` e tabela para cenários;
- `t.Helper`, `t.TempDir`, `t.Cleanup` e `t.Setenv` quando aplicável;
- evitar bibliotecas de assert;
- comparar estruturas em vez de strings JSON exatas quando possível.

O agrupamento físico dos testes de `compose` será concluído em R2b e R2c.

## Exceções de lint

- **ST1000** é suprimido porque cada arquivo mantém um cabeçalho de uma linha imediatamente antes de `package`; a documentação de pacote fica em `doc.go`. Ativar a regra exigiria reescrever o cabeçalho de todos os arquivos e duplicaria a documentação.
- **ST1005** é suprimido porque as mensagens de erro seguem o padrão editorial em português, com maiúscula e pontuação final.

## Alternativas

- Manter os nomes compostos: preserva o histórico, mas mantém a carga cognitiva.
- Trocar todos os nomes em um único commit: aumenta o risco de conflito e dificulta a revisão.
- Usar um framework de assert: adiciona dependência e reduz a precisão das mensagens.

## Consequências

Os PRs de renomeação precisam atualizar imports, testes e documentação. O teste de arquitetura deve impedir nomes fora da política e imports proibidos. O histórico de revisão fica mais simples.

## Referências

- [Package names](https://go.dev/blog/package-names)
- [Go Test Comments](https://go.dev/wiki/TestComments)
- [Pesquisa complementar](../../infra/servidor/manutencao/docs/pesquisa-go-refatoracao.md)
