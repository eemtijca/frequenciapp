# Fila de processamento

Guia operacional da fila genérica de trabalhos e do transporte BullMQ. A decisão está na [ADR-085](adr/085-fila-de-processamento-com-redis-e-bullmq.md). A fila FIFO de planilhas continua descrita em [planilha.md](planilha.md) e nas ADR-039 e ADR-074.

## Princípio

O PostgreSQL é a fonte da verdade. O Redis é transporte e temporizador. Nenhum dado de aluno entra no payload, no log ou em label de métrica.

```text
Next.js -> PostgreSQL -> dispatcher -> Redis/BullMQ -> worker
             ^                                         |
             +-----------------------------------------+
```

## Filas

| Fila BullMQ | Concorrência inicial | Conteúdo                                 |
| ----------- | -------------------- | ---------------------------------------- |
| `planilha`  | 1                    | Cabeça da fila FIFO de planilhas         |
| `trabalhos` | 1 ou 2               | Indicadores, preparação mensal e expurgo |

O prefixo `{frequenciapp}` mantém a compatibilidade com Redis Cluster. Ele pode ser trocado por `BULLMQ_PREFIX`, sempre entre chaves; os testes usam `{frequenciapp-teste}` e recusam limpar um prefixo que não contenha `teste`. Os jobs guardam somente o identificador do trabalho ou da planilha.

## Trabalhos genéricos

| Tipo                       | Gatilho                | Fila        | Tentativas | Efeito externo |
| -------------------------- | ---------------------- | ----------- | ---------- | -------------- |
| `INDICADORES_ATUALIZAR`    | Administração e agenda | `trabalhos` | 5          | Google Sheets  |
| `PLANILHA_MENSAL_PREPARAR` | Administração          | `trabalhos` | 5          | Google Sheets  |
| `EXPURGO_TRABALHOS`        | Agenda diária          | `trabalhos` | 3          | Nenhum         |

Estados:

```text
PENDENTE -> DISPONIVEL -> EM_EXECUCAO -> CONCLUIDO
                              |
                              +-> AGUARDANDO -> DISPONIVEL
                              |
                              +-> FALHOU
                              |
                              +-> CONFERENCIA
```

- `PENDENTE`: intenção gravada, ainda não publicada.
- `DISPONIVEL`: publicada ou pronta para reserva.
- `EM_EXECUCAO`: reservada por um worker.
- `AGUARDANDO`: falha segura com nova tentativa agendada.
- `CONCLUIDO`: terminou.
- `FALHOU`: falha definitiva ou tentativas esgotadas.
- `CONFERENCIA`: efeito externo incerto, exige conferência.
- `CANCELADO`: cancelado pela administração antes de começar.

Quando a reserva de um trabalho vence sem finalização, o reconciliador aplica uma política por tipo:

| Tipo                       | Destino       |
| -------------------------- | ------------- |
| `INDICADORES_ATUALIZAR`    | `AGUARDANDO`  |
| `EXPURGO_TRABALHOS`        | `AGUARDANDO`  |
| `PLANILHA_MENSAL_PREPARAR` | `CONFERENCIA` |
| Tipo desconhecido          | `FALHOU`      |

A recuperação respeita o orçamento de tentativas por tipo. Quando ele se esgota, o resultado registra `tentativas_esgotadas` e o trabalho não volta a executar. O expurgo usa três tentativas; indicadores e preparação mensal usam cinco.

A atualização usa fencing por estado, reserva e prazo. A reserva é conferida com `SELECT FOR UPDATE` na linha de `trabalhos`, e o vínculo local só é gravado se ela continuar válida. Um heartbeat ou uma reserva renovada por outro worker nunca é sobrescrito.

A conferência resultante é encerrada em `POST /api/trabalhos/{id}/resolver` com `resultado` e `evidencia` opcional:

- `aplicado` reconcilia o vínculo local com a aba encontrada e conclui o trabalho;
- `indeterminado` registra a tentativa, mantém `CONFERENCIA` e mantém o bloqueio;
- `nao_aplicado` só é aceito com um código conclusivo anterior à escrita, como `payload_invalido`, `validacao`, `turma_nao_encontrada`, `trava_ocupada`, `conexao_google_ausente` ou `google_recusou_antes_do_lote`.

Timeout, `sem_confirmacao`, erro temporário do Google e queda de rede depois do primeiro lote permanecem `indeterminado`. Nenhum prazo de calendário transforma esses casos em `nao_aplicado`. O resultado, o autor, o instante e a evidência ficam no trabalho e na auditoria.

Falha de publicação no Redis não encerra o trabalho. A intenção permanece `PENDENTE` ou `AGUARDANDO`, com `tentativasDespacho`, `erroDespacho` e um novo `proximoDespachoEm` limitado a cinco minutos. A interface mostra o selo Aguardando publicação. Quando o Redis volta, o mesmo trabalho é publicado sem passar por `FALHOU`.

O dispatcher republica também `DISPONIVEL` sem job no Redis. O `jobId` determinístico deduplica quando o job ainda existe, e a publicação confirmada não cria um segundo evento de estado.

## Bloqueio global do preparo mensal

O preparo mensal reordena abas da mesma planilha compartilhada. Por isso, existe um único trabalho `PLANILHA_MENSAL_PREPARAR` aberto por vez, em qualquer estado entre `PENDENTE` e `CONFERENCIA`. O índice único `trabalhos_mensal_aberto_uk` protege a corrida mesmo entre instâncias.

- A rota de fila `POST /api/trabalhos/planilha-mensal` devolve o mesmo `trabalhoId` com `existente: true` quando o destino aberto é igual. Destino diferente responde 409.
- A rota direta `POST /api/planilha/mensal` grava a mesma linha durável, reserva e executa inline, sem publicar no BullMQ. Qualquer preparo aberto responde 409 antes da escrita.
- O manipulador confere outro trabalho anterior antes de chamar o Google. Um job já enfileirado não inicia uma segunda escrita.
- Timeout ou resposta perdida levam o trabalho para `CONFERENCIA` e mantêm o bloqueio até uma resolução explícita.
- Evidência conclusiva de que a escrita não começou encerra o trabalho como `FALHOU` e libera o próximo preparo.

## Fila de planilhas

- A ordem continua em `fila_planilha.sequencia`.
- O pump publica somente a cabeça, com `jobId` de três partes: identificador e tentativa, ou identificador e o instante da reserva no formato `r<timestamp>`.
- O worker chama `processarFila` e, ao terminar, publica a próxima cabeça.
- `attempts` do BullMQ é 1. A retentativa segura continua em `src/domain/fila-planilha.ts`.
- `sem_confirmacao` não é repetido.
- A reserva é estendida a cada 60 segundos.
- A agenda de cinco minutos e o botão Processar agora continuam como fallback.

## Configuração

```text
FILA_DRIVER=redis
FILA_PLANILHA_TRANSPORTE=bullmq
FILA_TRABALHOS_HABILITADA=true
FILA_TIPOS_HABILITADOS=
AGENDA_INDICADORES=true
REDIS_URL=redis://:senha@redis:6379/0
WORKER_PORTA=3001
WORKER_CONCORRENCIA=2
WORKER_PLANILHA_CONCORRENCIA=1
WORKER_TIMEOUT=240
WORKER_SHUTDOWN_TIMEOUT=30
```

`FILA_TIPOS_HABILITADOS` vazio libera todos os tipos. Uma lista separada por vírgulas restringe o worker de trabalhos ao canário e impede que os demais tipos sejam reservados, despachados ou executados. `AGENDA_INDICADORES=false` desliga somente o scheduler de indicadores; a rota externa responde 200 sem criar trabalho.

O caminho simples usa:

```text
FILA_DRIVER=postgres
FILA_PLANILHA_TRANSPORTE=direto
FILA_TRABALHOS_HABILITADA=false
```

A validação em `src/infra/ambiente.ts` recusa `FILA_DRIVER=redis` sem `REDIS_URL`, `FILA_PLANILHA_TRANSPORTE=bullmq` sem o driver Redis e `FILA_TRABALHOS_HABILITADA=true` sem o driver Redis.

## Compose

O overlay `compose.fila.yml` sobe `redis` e `worker`, sem portas publicadas. O Redis e o banco ficam apenas na rede `interna`. O worker entra em `interna` e em `publica`, porque precisa alcançar o OAuth e a Sheets API; a rede `publica` é a única com saída no servidor. O `app` recebe `REDIS_URL` e as flags. O worker usa a mesma imagem, com `node dist/worker.mjs`, `read_only`, `/tmp` em tmpfs e encerramento gracioso de 60 segundos.

As flags do overlay usam interpolação, então o rollback altera a configuração efetiva:

```text
FILA_DRIVER=redis
FILA_PLANILHA_TRANSPORTE=bullmq
FILA_TRABALHOS_HABILITADA=true
```

O worker só cria a fila de planilhas com `FILA_PLANILHA_TRANSPORTE=bullmq` e a fila de trabalhos com `FILA_TRABALHOS_HABILITADA=true`, sempre com `FILA_DRIVER=redis`. Sem filas compatíveis, o processo fica saudável e ocioso, sem consumir jobs.

No servidor auto-hospedado, definir `FILA_HABILITADA=true` no `ops.env` e `REDIS_PASSWORD` no `app.env`. Com `COMPOSE_ARQUIVOS` explícita, incluir `compose.fila.yml`; sem a lista, o overlay entra automaticamente quando a flag está ligada. A mudança de topologia exige revisão da lista de arquivos Compose e a recriação controlada dos serviços afetados.

## Redis

- `appendonly yes`.
- `appendfsync everysec`.
- `maxmemory-policy noeviction`.
- `maxmemory` com folga.
- Senha obrigatória.
- Rede interna.
- AOF e volume não entram no backup do banco.
- Se o Redis for perdido, recriar o volume e reiniciar o worker. O PostgreSQL reconstrói a fila.

## Worker

- `GET /saude`: 200 quando PostgreSQL e Redis respondem.
- `GET /metricas`: métricas Prometheus com `METRICAS_TOKEN`.
- `SIGTERM` e `SIGINT`: para de buscar, aguarda os jobs ativos e fecha as conexões.
- O worker não aplica migrações e não serve páginas.
- O build usa `pnpm run build:worker`, que gera `dist/worker.mjs`.
- `WORKER_TIMEOUT` encerra a espera pelo manipulador e leva o trabalho para `CONFERENCIA` com código `timeout`. O sinal de cancelamento chega ao manipulador e às chamadas Google que observam o `AbortSignal`. A conferência não repete o efeito externo e mantém o bloqueio do tipo até a resolução.
- A agenda e o worker registram apenas nome, código e status nos logs. A mensagem técnica de `Error` não entra no banco nem na resposta administrativa.

## Agendas

Com a fila de trabalhos habilitada, o worker registra três Job Schedulers:

| Scheduler          | Intervalo   | Função                                                            |
| ------------------ | ----------- | ----------------------------------------------------------------- |
| `reconciliar-fila` | 1 minuto    | recupera reservas vencidas, despacha pendentes e publica a cabeça |
| `indicadores-fila` | 5 minutos   | grava `INDICADORES_ATUALIZAR` com janela de cinco minutos         |
| `expurgo-diario`   | 03:00 local | grava `EXPURGO_TRABALHOS` com chave por dia                       |

A ocorrência do scheduler vem do último segmento de `job.id`, no formato `repeat:<schedulerId>:<millis>`. `job.timestamp` e `prevMillis` não são a fonte da janela. A janela é normalizada em UTC e entra no payload da agenda como chave de idempotência; ela não contém dado pessoal.

Dois produtores de agenda convivem com a mesma deduplicação durável por tipo e janela: o scheduler do worker e a rota externa `/api/indicadores/agenda`. O cron externo calcula a janela uma vez e reutiliza o mesmo valor em `?janela=...` nas retentativas. Um segundo disparo da mesma janela devolve o trabalho existente, sem criar outro nem executar de novo.

Com `FILA_TIPOS_HABILITADOS` restrito, o scheduler de indicadores só é criado quando o tipo está no canário. Os schedulers desabilitados são removidos do Redis. `AGENDA_INDICADORES=false` desliga o scheduler e faz a rota externa responder 200 sem gravar trabalho; o mesmo vale quando o tipo está fora do canário. Quando a fila de trabalhos está desligada, a rota mantém o caminho direto e a agenda externa continua funcionando.

## Operação

Verificações:

```bash
docker compose -f compose.yml -f compose.servidor.yml -f compose.fila.yml ps
docker compose logs -f worker
curl -fsS http://127.0.0.1:3001/saude
```

Consultas no banco:

```sql
select estado, count(*) from trabalhos group by estado;
select estado, count(*) from fila_planilha group by estado;
select id, tipo, reservado_por, reservado_ate
from trabalhos
where estado = 'EM_EXECUCAO' and reservado_ate < now();
```

Problemas comuns:

- **Worker não processa**: conferir Redis, logs e `/saude`; rodar Processar agora.
- **Redis fora**: a API continua; os itens ficam no PostgreSQL, marcados como Aguardando publicação; subir o Redis e aguardar a reconciliação. Nenhum trabalho vira `FALHOU` só porque o transporte caiu.
- **Item preso**: conferir `reservado_ate` e o heartbeat; o reconciliador recupera a reserva vencida. Não editar a reserva à mão.
- **Conferência**: abrir a Gestão, conferir a planilha e usar Resolver para registrar aplicado, indeterminado ou não aplicado. Não reenviar sem confirmação.
- **Duplicata**: conferir `jobId`, `chave_idempotencia` e os logs; registrar issue sem dados de aluno.

Processar agora distingue o transporte no campo `modo`:

- `modo: bullmq`: devolve `despachado: true` quando o job foi aceito e `despachado: false` quando não havia cabeça. As contagens ficam zeradas e o worker continua em segundo plano. Falha de publicação responde 503.
- `modo: direto`: processa até 20 itens e devolve `processados` com o resumo. `despachado` é falso e a agenda continua com limite de 50.

## Rollback

O script `scripts/servidor/rollback-fila.sh` automatiza os dois modos. O worker para antes de o app assumir o modo direto, para que o processo antigo não continue consumindo durante a troca. Volumes e trabalhos pendentes são preservados; o script não usa `down -v` nem `--remove-orphans` por padrão.

Rollback parcial, com o Redis ainda de pé:

```bash
scripts/servidor/rollback-fila.sh parcial
```

A ordem é: confirmar o overlay ativo, parar o worker, aguardar a execução terminar, definir `FILA_PLANILHA_TRANSPORTE=direto` e `FILA_TRABALHOS_HABILITADA=false`, recriar o app e confirmar que o worker continua parado. A fila de planilhas passa a ser processada pelo caminho direto; `trabalhos` pendentes ficam preservados e sem execução.

Rollback principal, desligando também o Redis:

```bash
scripts/servidor/rollback-fila.sh total
```

A ordem é: com o overlay ativo, parar o worker e o Redis, definir `FILA_HABILITADA=false`, subir o app sem `compose.fila.yml` e confirmar que worker e Redis estão parados. Os volumes são preservados. A migração é aditiva e não precisa ser revertida.

As duas formas precisam passar por `docker compose config` antes da subida. O validador de servidor confere o script, as flags e a ausência de remoção de volumes.

## Testes

```bash
pnpm run test:unit
bash tests/integracao/fila/executar.sh
pnpm run test:api
pnpm run test:e2e:docker
pnpm run format:check
pnpm run lint
pnpm run tsc
```

O ensaio de integração usa um ambiente exclusivo por rodada. O provisionador cria o banco `fila_qa_<run>`, aplica as migrações e grava marcadores no PostgreSQL e no Redis. O prefixo Redis é `{frequenciapp-teste-<run>}`. O `globalSetup` apenas lê e confere os dois marcadores; se algum estiver ausente ou divergente, a suíte aborta antes da primeira escrita ou limpeza. A limpeza recusa qualquer banco ou prefixo que não siga o identificador da rodada. Nenhum teste usa dados reais.
