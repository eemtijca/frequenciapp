<!-- Mapeia os contextos, pacotes e dependências da manutenção em Go. -->

# Arquitetura da manutenção em Go

Este documento descreve o módulo `infra/servidor/manutencao` depois dos renomes do R3. O módulo continua inativo por padrão: o binário estável de diagnóstico não escreve, o supervisor não é instalado e os chamadores legados permanecem.

## 1. Contextos

1. **Journal e motor:** intenção, desfecho, trava, retomada, qualificação e autoridade operacional.
2. **Autoridade e gerações:** política, pacote assinado, consumo, seleção e adoção.
3. **Cópia e recuperação:** dump, cifra GPG/age, manifesto, recibo, espelho e restauração.
4. **Custódia:** leitura protegida, fixação, publicação e confirmação terminal.
5. **Retenção:** planejamento, quarentena, expurgo, piso e pins.
6. **Atualização e migração:** decisão, qualificação, troca do app, lote SQL e conciliação.
7. **Runtime:** Compose, Engine privado, OCI, cgroup, drenagem e ensaios descartáveis.
8. **Diagnóstico:** status, perfil Compose, pins, journal exportado e retrato do app.
9. **Execução:** janela, rotina, supervisor, ciclo coordenado e comandos.

## 2. Mapa de pacotes

```text
cmd/
  frequenciapp-manutencao/          # CLI de diagnóstico, sem escrita
  frequenciapp-manutencao-supervisor/
  frequenciapp-agenda/
  frequenciapp-notificar-falha/
internal/
  adocao/          # corte de autoridade do legado
  agenda/          # janela e dia civil
  atualizacao/     # decisão e qualificação de atualização
  autoridade/      # política, pacote e assinaturas
  ciclo/           # coordenação do ciclo de manutenção
  compose/         # projeção, execução e observação Compose
  copia/           # geração, cifra e restauração
  custodia/        # leitura, fixação e confirmação da custódia
  diagnostico/     # leitura de retratos e perfis
  espelho/         # espelhos local, Dropbox e transporte
  execucao/        # journal, trava, motor e retomada
  geracoes/        # seleção e promoção de gerações
  httpcliente/     # transporte HTTP com CA explícita
  lancador/        # supervisor one-shot e despacho
  lote/            # classificação de inventários SQL
  migracao/        # migração operacional e recuperação
  migrador/        # adaptador SQL PostgreSQL
  observacao/      # observação da pilha e do app
  retencao/        # retenção e expurgo
  retrato/         # retrato físico, banco e saúde
  rotina/          # rotina agendada sob a trava
  troca/           # efeito da troca exclusiva do app
```

## 3. Direção das dependências

- `cmd/*` importa a fachada do caso de uso, não o domínio profundo.
- `internal/*` não importa `cmd/*`.
- `execucao` não importa orquestração como `ciclo`, `rotina` ou `atualizacao`.
- `autoridade` é folha e não importa `execucao`, `copia` ou `troca`.
- `diagnostico` é somente leitura e não importa o caminho de escrita de `execucao`, `migracao` ou `troca`.
- `lote` permanece uma folha compartilhada; não deve importar `migracao` nem `diagnostico`.
- `compose` pode importar domínio, mas o domínio não importa `compose` diretamente, salvo por uma interface pequena no consumidor.
- Testes de integração podem importar tudo; produção não importa testes.

O teste de arquitetura do R5a verifica as regras que já existem. As regras profundas de `journal`/`engine`/`diagnose` entram depois de R6/R9.

## 4. Fluxo de uma operação

1. O chamador monta um pedido com alvo, plano e autoridade.
2. O motor adquire a trava e relê o journal.
3. A qualificação é conferida e consumida quando aplicável.
4. A autoridade e a continuidade são reconferidas antes da intenção.
5. A intenção é publicada com os hashes do plano e da evidência.
6. O efeito ocorre sob a mesma trava.
7. O desfecho é gravado com a prova correspondente.
8. Uma falha incerta deixa a pendência para conciliação; não repete o efeito.

O journal é a fonte de continuidade. O pin e o recibo vinculam uma cópia ao plano, mas não autorizam expurgo nem migração por si sós.

## 5. Onde alterar

- Comando e flags: `cmd/frequenciapp-manutencao`.
- Leitura de retratos e perfis: `internal/diagnostico`.
- Journal, trava e retomada: `internal/execucao`.
- Decisão de atualização: `internal/atualizacao`.
- Efeito da troca do app: `internal/troca`.
- Migração SQL e conciliação: `internal/migracao` e `internal/migrador`.
- Cópia e restauração: `internal/copia` e `internal/rotina`.
- Custódia: `internal/custodia`.
- Retenção: `internal/retencao`.
- Runtime Compose: `internal/compose`.
- Observação e retrato: `internal/observacao` e `internal/retrato`.

## 6. Testes

- Unidade: perto do código, sem Docker, PostgreSQL, Compose ou Engine.
- Integração: `//go:build integration` em `internal/compose`, no job `manutencao-go-integracao`. A movimentação física para `tests/integracao/compose` e o agrupamento dos `engine_*` ficam para R2c.
- Ensaios opt-in: PostgreSQL 17, Engine privado, cgroup e Compose descartável.
- Fixtures: `testdata`, com templates documentados.

## 7. Documentos relacionados

- [README do módulo](README.md)
- [Glossário](GLOSSARIO.md)
- [Pesquisa de Go e boas práticas](docs/pesquisa-go-refatoracao.md)
- [ADR-094](../../../docs/adr/094-mapa-de-pacotes-da-manutencao.md)
- [ADR-095](../../../docs/adr/095-nomes-e-testes-da-manutencao.md)
- [ADR-096](../../../docs/adr/096-unidade-e-integracao-da-manutencao.md)
- [ADR-097](../../../docs/adr/097-remocao-do-legado-por-consumidor.md)
