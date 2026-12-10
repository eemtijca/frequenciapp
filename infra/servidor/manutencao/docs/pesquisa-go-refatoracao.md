# Pesquisa complementar: Go, layout e melhores práticas para a refatoração da manutenção

> **Leitura recomendada.** Ler este documento junto com [ARQUITETURA.md](../ARQUITETURA.md), [GLOSSARIO.md](../GLOSSARIO.md) e o [CONTRIBUTING.md](../../../../CONTRIBUTING.md).
>
> **Data:** 2026-12-03.
> **Status:** pesquisa concluída; nenhum arquivo de código foi alterado nesta sessão.
> **Versão de referência:** Go 1.26.11, conforme `infra/servidor/manutencao/go.mod` e o CI. A documentação web foi consultada em 2026-12-03; algumas páginas renderizam Go 1.27.4 por padrão.
> **Relação com o código:** este documento registra a pesquisa que orientou os PRs R1 a R5 e complementa os ADRs 094 a 097.

## 1. Objetivo e método

Esta pesquisa responde a três perguntas:

1. O mapa de pacotes e a organização de testes propostos no plano estão alinhados com a documentação oficial do Go?
2. Quais práticas de CI, testes e documentação devem entrar nos PRs R1 a R5 e quais ficam para R5b ou para um PR separado?
3. Quais ferramentas externas valem a pena e quais devem ser evitadas para não aumentar a dependência do módulo?

Critérios usados:

- prioridade para documentação oficial do Go e das ferramentas;
- aplicabilidade ao módulo `infra/servidor/manutencao`, que é Linux, sem dependências externas e com testes opt-in pesados;
- custo de manutenção e de revisão;
- compatibilidade com Go 1.26.11;
- aderência ao `CONTRIBUTING.md` e ao plano mestre.

Fontes de terceiros foram usadas apenas para comparar ferramentas ou para conceitos de arquitetura. Elas não substituem a documentação oficial.

## 2. Regra de versão

O repositório fixa Go 1.26.11 no `go.mod`, no `toolchain` e no CI. A documentação oficial atual pode renderizar Go 1.27.4. Isso cria um risco concreto: uma API documentada na web pode não existir no toolchain do projeto.

Regras:

- Toda API nova precisa ser conferida contra a versão 1.26.11 antes de entrar no código.
- Não usar `synctest.Sleep`, que foi adicionado no Go 1.27. Usar `synctest.Test` e `synctest.Wait`, disponíveis desde Go 1.25, e `time.Sleep` dentro do bubble quando o teste precisar avançar o relógio falso.
- O `go.mod` mantém `go 1.26.0` e `toolchain go1.26.11`. O `go` é o mínimo; o `toolchain` é a preferência.
- O instalador aceita 1.26.11 ou mais novo dentro de 1.26 e recusa 1.27, conforme a decisão já registrada no plano mestre.
- `go fix` com os modernizadores do Go 1.26 fica para um PR separado, depois da refatoração estrutural. Não misturar modernização com mudança de layout.

## 3. Layout e arquitetura

### 3.1 O que a documentação oficial diz

A página [Organizing a Go module](https://go.dev/doc/modules/layout) recomenda:

- comandos em `cmd/<nome>/main.go`, cada um no seu diretório;
- lógica compartilhada e pacotes internos em `internal/`;
- em projetos de servidor, manter a lógica em `internal/` e os binários em `cmd/`;
- `internal/` é aplicado pelo compilador, não é apenas convenção;
- a convenção de `cmd/` é comum, mas não obrigatória; ela é especialmente útil quando o repositório tem vários binários e pacotes importáveis.

Isso confirma R1 e R2:

- R1 tira o comando da raiz e coloca a lógica em `internal/diagnostico`.
- R2 separa a produção de `runtimecompose` dos testes de integração.
- O módulo passa a ter uma raiz limpa, com `cmd/` e `internal/`.

### 3.2 Pacote por contexto, não por camada

O plano já adota contextos de domínio. A pesquisa não encontrou motivo para introduzir `domain/`, `application/` ou `infrastructure/` globais. O pacote Go é a fronteira de encapsulamento; a regra de dependência deve ser aplicada dentro do contexto.

Conceitos úteis, já citados no plano:

- [Package by Feature](https://phauer.com/2020/package-by-feature/): agrupar pelo que muda junto, não pela camada técnica.
- [Deep modules](https://carstenbehrens.com/posts/summary-of-a-philosophy-of-software-design-by-john-ousterhout/): interface pequena, implementação complexa escondida.
- [Strangler Fig](https://martinfowler.com/bliki/StranglerFigApplication.html): manter o legado como host até o último consumidor qualificado.

### 3.3 Consequência para o plano

- R1 deve manter a fronteira de leitura e não exportar detalhes de `execucao`.
- R2a deve renomear `runtimecompose` para `compose`; o nome atual mistura runtime e Compose e é longo.
- R3 deve encurtar os nomes compostos, sem criar pacotes genéricos.
- R5a deve impedir regressão com um teste de imports, não com uma camada cerimonial.

## 4. Nomes e documentação

### 4.1 Nomes de pacotes

O artigo oficial [Package names](https://go.dev/blog/package-names) recomenda:

- nomes curtos, minúsculos, sem underscore e sem mixedCaps;
- evitar `util`, `common`, `misc`, `api`, `types` e `interfaces`;
- o nome do pacote é o prefixo dos identificadores; não repetir o contexto em cada nome;
- se o nome não consegue ser um bom prefixo, a fronteira do pacote provavelmente está errada.

Isso sustenta as renomeações do plano:

- `runtimecompose` para `compose`;
- `migracaooperacional` para `migracao`;
- `ciclomanutencao` para `ciclo`;
- `custodiadigital` e `custodiapin` para `custodia`;
- `retratoapp` para `retrato`;
- `observador` para `observacao` ou fusão com `retrato`;
- `implantacao` para `troca`, distinguindo decisão (`atualizacao`) de efeito (`troca`).

### 4.2 Doc comments

A página [Go Doc Comments](https://go.dev/doc/comment) recomenda:

- todo pacote deve ter um comentário de pacote;
- todo nome exportado deve ter um comentário;
- o comentário de pacote deve ficar em um único arquivo, imediatamente antes da cláusula `package`;
- a primeira frase deve começar com "Package <nome>".

Consequências:

- R1 adiciona `internal/diagnostico/doc.go`.
- R4 adiciona `doc.go` em todos os pacotes internos.
- R4 padroniza READMEs de pacote e `ARQUITETURA.md`.
- Os comandos podem usar `// Command <nome> ...` ou `// Program <nome> ...`.

### 4.3 Code Review Comments

O [Go Code Review Comments](https://go.dev/wiki/CodeReviewComments) serve como checklist de revisão:

- comentário de pacote adjacente à cláusula `package`;
- mensagens de erro em minúscula e sem pontuação final;
- `context.Context` como primeiro parâmetro, não armazenado em struct;
- interfaces pequenas, definidas no consumidor;
- evitar retornos nomeados desnecessários;
- não usar `panic` para erro de entrada.

O módulo já segue boa parte disso. R1 a R5 devem preservar o padrão e registrar exceções quando houver.

## 5. Testes

### 5.1 Unidade e integração

As páginas oficiais de `go test` e de build constraints recomendam separar testes caros dos rápidos. O padrão para este módulo:

- unidade perto do código, sem Docker, PostgreSQL, Compose ou Engine;
- integração em `tests/integracao/<area>` ou no próprio pacote com `//go:build integration`;
- job separado para `go test -tags=integration ./tests/integracao/...`;
- `go test ./...` padrão permanece rápido e não compila o harness pesado.

Referências:

- [Build constraints](https://pkg.go.dev/cmd/go#hdr-Build_constraints)
- [Go Test Comments](https://go.dev/wiki/TestComments)

### 5.2 Testdata

O toolchain ignora diretórios chamados `testdata`. Isso permite guardar fixtures, templates e corpus sem que eles sejam compilados. O plano deve documentar quais arquivos são templates e como são usados, especialmente porque há arquivos `.go` em `testdata` que não são compilados.

### 5.3 `testing/synctest`

O pacote ficou estável no Go 1.25. A documentação e o blog explicam:

- `synctest.Test` executa a função em um bubble com relógio falso;
- `synctest.Wait` espera todas as goroutines do bubble ficarem bloqueadas de forma durável;
- `time.Sleep` dentro do bubble avança o relógio falso;
- I/O, syscalls, cgo e mutexes não são bloqueios duráveis; testes de rede e arquivo não devem depender de `synctest` para quiescência;
- `synctest.Sleep` só existe no Go 1.27 e não pode ser usado neste repositório.

Referências:

- [Testing Time (and other asynchronicities)](https://go.dev/blog/testing-time)
- [Go 1.25 release notes](https://go.dev/doc/go1.25)
- [testing/synctest](https://pkg.go.dev/testing/synctest)

### 5.4 Race detector

O [Data Race Detector](https://go.dev/doc/articles/race_detector) exige cgo e compilador C. Em linux/amd64, o custo típico é de 2 a 20 vezes em tempo e de 5 a 10 vezes em memória. Por isso:

- não colocar `-race` no job padrão com `CGO_ENABLED=0`;
- criar um job separado com `CGO_ENABLED=1` e gcc;
- rodar em pacotes concorrentes e críticos, não necessariamente em toda a suíte;
- medir o tempo antes de tornar o job obrigatório.

### 5.5 Shuffle

`go test -shuffle=on` randomiza a ordem dos testes dentro de cada pacote. É útil para detectar dependência de ordem, estado global e uso incorreto de `t.Parallel`. O plano já diz que um teste não deve depender de ordem; R5a deve tornar isso verificável.

Se a suíte atual falhar com shuffle, a falha é dívida existente. R5a deve corrigir ou registrar a pendência com issue e justificativa, sem mascarar o check.

### 5.6 Fuzz

Fuzzing é útil para os parsers de JSON e de pin, que lidam com entrada não confiável. Alvos naturais:

- `decodificar` e `valorJSON` em `internal/diagnostico`;
- leitura e validação de `pin.json`;
- parsing de recibos e manifestos.

Fuzz não entra no caminho de todo PR. Um job agendado com `-fuzztime` curto e corpus em `testdata/fuzz` é suficiente. Referência: [Go Fuzzing](https://go.dev/doc/fuzz/).

### 5.7 Estilo de teste

O [Go Test Comments](https://go.dev/wiki/TestComments) recomenda:

- preferir `t.Error` a `t.Fatal` quando o teste pode continuar;
- usar `t.Helper` em helpers;
- usar `t.TempDir` e `t.Cleanup`;
- comparar estruturas, não strings JSON exatas;
- evitar bibliotecas de assert;
- usar tabela e `t.Run` quando os casos compartilham lógica;
- identificar função, entrada, valor obtido e valor esperado nas mensagens.

R1 deve preservar as asserções atuais para não misturar mudança de comportamento com mudança de teste. R2 e R5 podem melhorar a estrutura.

## 6. CI e ferramentas

### 6.1 O que já existe

O workflow `Servidor` já roda, no módulo:

- `gofmt -l .`;
- `go test -count=1 -timeout=2m ./...`;
- `go vet ./...`;
- builds do diagnóstico, do supervisor e da agenda;
- o teste de pin ilegível com PASS nominal;
- `actionlint` no job de validação de infraestrutura.

Isso é uma base sólida. Não é necessário trocar `go vet` por um meta-linter.

### 6.2 Staticcheck

A documentação do [Staticcheck](https://staticcheck.dev/docs/) recomenda rodar `staticcheck ./...` em adição a `go vet ./...`. Ele tem 150+ checks, foco em baixo falso positivo e funciona bem em CI.

Decisão:

- entrar em R5a;
- fixar a versão no inventário `scripts/github/ferramentas.json`;
- validar que a versão escolhida suporta Go 1.26.11;
- rodar uma vez no baseline e corrigir ou registrar exceções com justificativa;
- não usar `//nolint` em massa.

### 6.3 Depguard e go-arch-lint

O [depguard](https://golangci-lint.run/docs/linters/configuration/#depguard) é um linter do `golangci-lint` v2. A configuração permite `list-mode`, `files`, `allow` e `deny`, e consegue expressar regras de import por arquivo.

O [go-arch-lint](https://github.com/fe3dback/go-arch-lint) tem YAML v3 com `components`, `deps`, `mayDependOn` e `canUse`. É uma ferramenta especializada e relativamente leve, mas ainda é mais uma dependência.

Avaliação:

- o repositório não tem `.golangci.yml` nem configuração de `go-arch-lint`;
- o módulo tem zero dependências externas;
- as regras iniciais são simples e cabem em um teste com `go list`;
- adicionar um linter completo agora aumenta a superfície de ferramentas sem necessidade;
- o provérbio "a little copying is better than a little dependency" se aplica bem aqui.

Decisão: **teste próprio com `go list` em R5a**. Reavaliar `depguard` se o repositório adotar `golangci-lint` por outro motivo, ou se as regras crescerem além do que um teste consegue expressar.

### 6.4 Govulncheck

A página [Go Vulnerability Management](https://go.dev/doc/security/vuln/) descreve o `govulncheck` como a ferramenta oficial para detectar vulnerabilidades alcançáveis no código e nas dependências. O módulo não tem dependências externas, mas a biblioteca padrão e o toolchain contam.

Decisão:

- job separado ou periódico em R5b;
- não bloquear todo PR inicialmente;
- exigir rede para consultar a base de vulnerabilidades;
- registrar a versão da ferramenta e a versão do Go usada na análise.

### 6.5 Fuzz no CI

Fuzz fica em job agendado, com `-fuzztime` curto, para não atrasar PRs. O corpus encontrado entra em `testdata/fuzz` e vira teste de regressão.

### 6.6 Teste de arquitetura com `go list`

Exemplo mínimo:

```go
package arquitetura

import (
	"os/exec"
	"strings"
	"testing"
)

func TestDependenciasPermitidas(t *testing.T) {
	cmd := exec.Command("go", "list", "-f", `{{.ImportPath}}|{{join .Imports " "}}`, "./...")
	cmd.Dir = "../.."
	saida, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	for _, linha := range strings.Split(strings.TrimSpace(string(saida)), "\n") {
		partes := strings.SplitN(linha, "|", 2)
		if len(partes) != 2 {
			t.Fatalf("linha inesperada: %q", linha)
		}
		importPath, imports := partes[0], strings.Fields(partes[1])
		_ = importPath
		_ = imports
		// aplicar as regras
	}
}
```

Regras iniciais:

- `internal/*` não importa `cmd/*`;
- `cmd/*` importa somente a lista de fachadas permitidas;
- nome de pacote com no máximo 12 caracteres, salvo exceção registrada;
- nenhum import novo de `legado`/`ponte` fora da lista de transição;
- nenhum ciclo de import (o `go list` já falha em ciclo).

As regras que dependem de `journal`, `engine` e `diagnose` ficam para R5b, depois de R6/R9.

## 7. Segurança de filesystem

A documentação de [`os.Root`](https://pkg.go.dev/os#Root) explica que `Root.FS` impede escapes por symlink, diferente de `DirFS`. O módulo já usa `os.OpenRoot`, `Root.OpenRoot`, `O_NOFOLLOW` e verificações de identidade em vários pontos.

Consequências:

- R1 não pode trocar `os.Root` por `os.Open` ou `filepath.Join` "para simplificar";
- os testes de pin, symlink, hardlink, FIFO e EACCES precisam ser preservados;
- o teste de pin ilegível continua exigindo execução como usuário não root e PASS nominal no CI;
- a refatoração de `internal/diagnostico` deve manter as mesmas validações de entrada e os mesmos limites de leitura.

## 8. Decisões

| Tema                | Decisão                                     | Motivo                                            | PR                    |
| ------------------- | ------------------------------------------- | ------------------------------------------------- | --------------------- |
| Layout              | `cmd/` e `internal/`                        | Documentação oficial; vários binários; raiz limpa | R1, R2                |
| Nomes               | Encurtar pacotes compostos                  | Package names; legibilidade; contexto             | R2a, R3               |
| Documentação        | `doc.go` e comentários de pacote            | Go Doc Comments                                   | R1, R4                |
| Testes              | Unidade rápida; integração com build tag    | `go test` e build constraints                     | R2b, R2c              |
| `synctest`          | `Test` e `Wait`; sem `Sleep`                | Go 1.26.11                                        | R6-R9, testes futuros |
| Staticcheck         | R5a                                         | Roda junto com `go vet`; bom custo                | R5a                   |
| Shuffle             | R5a                                         | Detecta dependência de ordem                      | R5a                   |
| Arquitetura         | Teste próprio com `go list`                 | Sem dependência externa; suficiente agora         | R5a                   |
| Race                | Job separado e direcionado                  | Custo e cgo                                       | R5b                   |
| Govulncheck         | Job separado ou periódico                   | Ferramenta oficial; não bloquear todo PR          | R5b                   |
| Fuzz                | Job agendado                                | Parsers de entrada não confiável                  | R5b                   |
| Linter extra        | Não adotar agora                            | Evitar dependência e configuração sem necessidade | R5a                   |
| Main                | Sem squash/merge/force-push sem autorização | Decisão do mantenedor                             | Todas                 |
| Branches de feature | Fluxo normal do repositório                 | Permite manter a pilha                            | Todas                 |
| Pesquisa no repo    | `docs/pesquisa-go-refatoracao.md`           | Documento complementar permanente                 | R4                    |

## 9. Impacto por PR

| PR    | Impacto da pesquisa                                                                                                     |
| ----- | ----------------------------------------------------------------------------------------------------------------------- |
| R1    | Adicionar `doc.go`; preservar `os.Root` e testes de pin; não adicionar dependências; manter CLI fina.                   |
| R2a   | Renomear só produção e imports; sem mover testes ainda.                                                                 |
| R3    | Um grupo de renomes por commit ou PR; atualizar `doc.go`, imports e READMEs.                                            |
| R2b   | Mover testes de integração com `//go:build integration`; job separado.                                                  |
| R2c   | Agrupar `engine_*`; extrair harness; documentar `testdata`.                                                             |
| R4    | Criar `ARQUITETURA.md`, `GLOSSARIO.md`, `doc.go`, ADR-094 a ADR-097 e `docs/pesquisa-go-refatoracao.md`; validar links. |
| R5a   | `staticcheck`, `-shuffle`, teste de arquitetura com `go list`; baseline.                                                |
| L1    | Remoção por consumidor; gates de qualificação; nenhum código removido antes da prova.                                   |
| R6-R9 | Consolidação profunda; DDL e CI verdes; sem legado.                                                                     |
| R5b   | Regras profundas; `-race` direcionado; `govulncheck`; fuzz.                                                             |
| R10   | Opcional; só com necessidade real de módulo separado.                                                                   |

## 10. Comandos e exemplos

### 10.1 Validação base

```bash
cd infra/servidor/manutencao
test -z "$(gofmt -l .)"
go vet ./...
go test -count=1 -timeout=2m ./...
go build -trimpath -buildvcs=false -o /tmp/frequenciapp-manutencao ./cmd/frequenciapp-manutencao
go build -trimpath -buildvcs=false -o /tmp/frequenciapp-manutencao-supervisor ./cmd/frequenciapp-manutencao-supervisor
```

A agenda não faz parte deste módulo desde a extração para o módulo próprio. A partir da raiz do checkout, ela é compilada com:

```bash
(cd agenda && go build -trimpath -buildvcs=false -o /tmp/frequenciapp-agenda ./cmd/frequenciapp-agenda)
```

### 10.2 R5a

```bash
staticcheck ./...
go test -shuffle=on -count=1 ./...
go test ./tests/arquitetura
```

### 10.3 R5b

```bash
CGO_ENABLED=1 go test -race ./internal/execucao ./internal/rotina ./internal/lancador
govulncheck ./...
go test -run=^$ -fuzz=FuzzDecodificar -fuzztime=10s ./internal/diagnostico
```

Os pacotes do `-race` devem ser escolhidos depois de medir o custo e a cobertura. Não é obrigatório rodar a suíte inteira com race.

### 10.4 Integração

O harness pesado ainda está no pacote `compose`; o diretório `tests/integracao` é o destino previsto para o R2c, ainda não entregue.

```bash
# Atual
go test -tags=integration ./internal/compose

# R2c, quando os testes forem movidos
go test -tags=integration ./tests/integracao/...
```

## 11. Riscos e mitigação

| Risco                                       | Mitigação                                                                                                       |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Staticcheck encontrar muitos achados        | Rodar baseline, corrigir o que for barato e registrar exceções com justificativa; não usar `//nolint` em massa. |
| Shuffle revelar testes dependentes de ordem | Corrigir os testes ou registrar issue; não desligar o shuffle sem decisão.                                      |
| Race ser caro ou instável                   | Job separado, pacotes direcionados, tempo medido, `CGO_ENABLED=1`.                                              |
| Ferramenta não suportar Go 1.26.11          | Validar versão antes de adicionar; pin no inventário; testar em job isolado.                                    |
| Pilha longa de PRs                          | Rebase frequente; um objetivo por PR; não merge no #567; force-with-lease nas branches de feature.              |
| Base #567 mudar                             | Rebase da pilha com autorização apenas se tocar a main; branches de feature podem ser atualizadas.              |
| Perda de cobertura ao mover testes          | Inventário de nomes antes/depois; rodar matriz antiga e nova; revisar `git diff`.                               |
| Documento de pesquisa ficar desatualizado   | Link no plano e nos ADRs; revisão no R4 e no encerramento da fase.                                              |
| Teste de arquitetura ficar rígido demais    | Lista de exceções explícita e revisão por PR; regras profundas só em R5b.                                       |

## 12. Referências

Documentação oficial do Go:

- [Organizing a Go module](https://go.dev/doc/modules/layout)
- [Package names](https://go.dev/blog/package-names)
- [Go Code Review Comments](https://go.dev/wiki/CodeReviewComments)
- [Go Doc Comments](https://go.dev/doc/comment)
- [Go Test Comments](https://go.dev/wiki/TestComments)
- [Build constraints](https://pkg.go.dev/cmd/go#hdr-Build_constraints)
- [Testing flags](https://pkg.go.dev/cmd/go#hdr-Testing_flags)
- [Testing Time (and other asynchronicities)](https://go.dev/blog/testing-time)
- [Go 1.25 release notes](https://go.dev/doc/go1.25)
- [Go 1.26 release notes](https://go.dev/doc/go1.26)
- [testing/synctest](https://pkg.go.dev/testing/synctest)
- [Data Race Detector](https://go.dev/doc/articles/race_detector)
- [Go Vulnerability Management](https://go.dev/doc/security/vuln/)
- [Go Fuzzing](https://go.dev/doc/fuzz/)
- [Go Toolchains](https://go.dev/doc/toolchain)
- [os.Root](https://pkg.go.dev/os#Root)

Ferramentas:

- [Staticcheck](https://staticcheck.dev/docs/)
- [depguard](https://golangci-lint.run/docs/linters/configuration/#depguard)
- [go-arch-lint](https://github.com/fe3dback/go-arch-lint)
- [govulncheck](https://pkg.go.dev/golang.org/x/vuln/cmd/govulncheck)

Arquitetura e estilo:

- [Effective Go](https://go.dev/doc/effective_go)
- [Organizing Go code](https://go.dev/blog/organizing-go-code)
- [Style guideline for Go packages](https://rakyll.org/style-packages/)
- [Package by Feature](https://phauer.com/2020/package-by-feature/)
- [Deep modules](https://carstenbehrens.com/posts/summary-of-a-philosophy-of-software-design-by-john-ousterhout/)
- [Strangler Fig](https://martinfowler.com/bliki/StranglerFigApplication.html)
- [Go Proverbs](https://go-proverbs.github.io/)
- [golang-standards/project-layout não é padrão oficial](https://github.com/golang-standards/project-layout/issues/117)

## 13. Relação com o código

- Este documento complementa [ARQUITETURA.md](../ARQUITETURA.md) e [GLOSSARIO.md](../GLOSSARIO.md).
- As decisões da seção 8 estão registradas nos ADRs 094 a 097.
- O documento não autoriza merge, squash ou force-push na `main`. Essas ações continuam dependendo de autorização explícita.
- O documento não altera o escopo de L1. A remoção do legado continua condicionada à qualificação de ativação e às provas de upgrade/rollback.

---

**Fim do documento. A pesquisa deve ser revisada quando o toolchain ou as regras de CI mudarem.**
