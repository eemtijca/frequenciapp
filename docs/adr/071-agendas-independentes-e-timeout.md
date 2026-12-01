# ADR-071: agendas independentes e timeout por requisição

## Estado

Implementada para revisão.

## Contexto

A agenda agrupada chamava notificações, fila de planilhas e indicadores sempre na mesma execução. A configuração não permitia desligar uma rotina sem desligar as demais, um valor de timeout inválido interrompia o processo e os consumidores de servidor, Kubernetes e GitHub Actions não expunham os mesmos controles. A issue #415 registrou o risco de uma rotina impedir as outras e de efeitos externos não intencionais.

## Decisão

- `AGENDA_NOTIFICACOES`, `AGENDA_PLANILHAS` e `AGENDA_INDICADORES` são booleanos textuais estritos. Ausência conserva `true`, os únicos valores aceitos são `true` e `false` e todos desligados encerram sem exigir `CRON_SECRET`.
- Cada rota habilitada usa uma requisição com `CRON_SECRET` no cabeçalho de autorização e timeout próprio. Falha, resposta HTTP de erro ou timeout somam uma falha e não interrompem as rotas seguintes.
- `AGENDA_TIMEOUT` aceita inteiro positivo de 1 a 2147483 segundos. `AGENDA_URL` aceita apenas HTTP ou HTTPS e normaliza a barra final.
- Compose e Helm mantêm o comando `node scripts/servidor/agenda.mjs`. Na imagem nova, esse arquivo só substitui o processo pelo executável Go distribuído na própria imagem. O wrapper do servidor passa `AGENDA_URL`, `AGENDA_TIMEOUT` e os três seletores por `compose exec -e`. O Compose e o Compose de CI declaram os mesmos valores no serviço da aplicação.
- O chart Helm expõe `agenda.notifications`, `agenda.spreadsheets`, `agenda.indicators`, `agenda.timeoutSeconds` e `agenda.appUrl`. Os valores são validados no template e injetados no CronJob.
- Os workflows mantêm URLs próprias: `NOTIFICACOES_APP_URL` para notificações e `FILA_APP_URL`, com fallback para a primeira, na fila. Cada passo respeita o seletor correspondente e o passo de indicadores usa `always()` sem ignorar o seletor.

## Alternativas consideradas

### Um CronJob ou workflow por rotina

Separar cada rotina em um agendador próprio daria isolamento de infraestrutura, mas multiplicaria segredos, horários e pontos de falha. A execução agrupada com seletores e requisições independentes mantém uma única configuração e ainda permite desligar cada efeito.

### Um único interruptor para toda a agenda

Desligar todas as funções resolveria o efeito externo indesejado, mas impediria manter notificações enquanto a fila está em manutenção. Os três seletores preservam essa operação parcial.

### Confiar no timeout do cliente HTTP

O limite de `AGENDA_TIMEOUT` foi definido pelo temporizador do Node e permanece como contrato da agenda após o porte para Go. A validação falha antes de qualquer chamada e mantém o erro explícito.

## Consequências

### Positivas

- Uma rotina desligada não recebe chamadas e não impede as demais.
- Uma falha ou timeout em uma rota não cancela as seguintes.
- Servidor, Kubernetes e Actions usam os mesmos nomes e a mesma semântica.
- O timeout inválido falha antes de efeitos externos.

### Negativas e riscos

- A agenda continua sendo um único processo; uma falha de configuração que atinja a leitura do ambiente encerra todas as rotinas antes do primeiro pedido.
- O valor do timeout é comum às três rotinas, com um temporizador por requisição e ajuste apenas por inteiro de segundos.
- Desligar uma rotina não limpa reservas, itens de fila ou dados já gravados.
- Mais de uma agenda ativa de indicadores pode duplicar trabalho; a operação deve escolher servidor, Kubernetes ou Actions.

## Transição da imagem

O mesmo comando funciona com a imagem antiga e com a imagem da fase de transição. A imagem antiga executa a agenda que já continha. Na nova, a falta do executável Go encerra com erro antes das chamadas, mesmo com todos os seletores desligados. A implementação Node anterior é mantida no repositório apenas como oráculo de teste e fica fora da imagem.

A retirada definitiva do arquivo de compatibilidade exige uma versão mínima de imagem que contenha o executável Go para todos os alvos elegíveis, inclusive os de retorno. Antes da retirada, conferir que os lançadores ativos e elegíveis para retorno, incluindo os snapshots do controlador, já chamam o binário diretamente, e que nenhum CronJob ou Job ainda elegível conserva o comando antigo. Snapshots históricos não devem ser editados; precisam ser readotados ou ficar inelegíveis. O Job já criado conserva o comando da sua criação.

## Testes

- `tests/unidade/infra/agenda.test.ts` confere a entrada histórica usada por Compose e Helm e a propagação das variáveis de ambiente.
- Para comparar a CLI compilada com o oráculo legado e testar a ponte em loopback, executar na raiz do checkout em Linux, com Go 1.26.11 e Node 26.13.1:

  ```bash
  agenda_bin="$(mktemp)"
  trap 'rm -f "$agenda_bin"' EXIT
  (cd infra/servidor/manutencao && CGO_ENABLED=0 GOENV=off GOWORK=off GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off go build -trimpath -buildvcs=false -o "$agenda_bin" ./cmd/frequenciapp-agenda)
  AGENDA_BIN="$agenda_bin" node --test tests/servidor/agenda-paridade.test.mjs
  ```

- `tests/kubernetes/validar.sh` renderiza as oito combinações, valida o timeout, a URL e o fuso, além das recusas de backup sem persistência.
- O job comum de manutenção em Go do workflow `Servidor` compila o binário e executa a paridade HTTP e o ensaio da ponte em loopback. O mesmo workflow também executa o ensaio do chart e o `actionlint`.
