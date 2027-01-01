# Ambiente

Variáveis de ambiente e execução local. A aplicação valida `DATABASE_URL`, `AUTH_SECRET`, `TZ_APP`, `NODE_ENV`, `PERMITIR_HTTP` e a configuração OAuth quando presente na partida por zod em `src/infra/ambiente.ts`. Configuração ausente ou inválida derruba o processo com mensagem clara, sem estado intermediário.

## Variáveis da aplicação

| Variável          | Obrigatória | Padrão              | Descrição                                                                                                                    |
| ----------------- | ----------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| DATABASE_URL      | sim         |                     | Connection string do runtime da API e do Prisma Client.                                                                      |
| AUTH_SECRET       | sim         |                     | Segredo de 32 caracteres ou mais que assina o cookie de sessão. Gere com `openssl rand -base64 32`.                          |
| TZ_APP            | não         | `America/Fortaleza` | Fuso usado para resolver o dia corrente, os rótulos e os limites de data. Precisa ser um fuso IANA válido.                   |
| NODE_ENV          | não         | `development`       | Modo de execução; em produção o cookie de sessão marca Secure, salvo quando o HTTP está liberado.                            |
| PERMITIR_HTTP     | não         | `false`             | Aceita implantação sem TLS: cookie sem Secure, sem HSTS e sem upgrade para HTTPS no CSP. Ver a seção de HTTP sem TLS abaixo. |
| MIGRAR_NA_PARTIDA | não         | `true`              | Aplica as migrações no entrypoint. Use `false` quando a plataforma roda a migração em Job separado.                          |
| COMMIT_SHA        | não         | `local`             | Revisão exibida em `/api/saude`.                                                                                             |
| METRICAS_TOKEN    | não         |                     | Token da coleta Prometheus em `/api/metricas`. Sem ele, a rota responde 404. Gere com `openssl rand -hex 32`.                |

`METRICAS_TOKEN` é opcional e restrito ao coletor interno. Sem o token, a rota `/api/metricas` responde 404; com token errado, 401; com o token válido, 200. O bloqueio do acesso público fica no Caddy e no Nginx. O guia está em [observabilidade.md](observabilidade.md).

Para as planilhas de frequência e de saídas por OAuth, configure as cinco variáveis juntas:

| Variável                   | Uso                                                                                                                    |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| GOOGLE_CLIENT_ID           | Cliente OAuth do tipo Aplicativo da Web.                                                                               |
| GOOGLE_CLIENT_SECRET       | Segredo do cliente, somente no servidor.                                                                               |
| GOOGLE_REDIRECT_URI        | Endereço público terminado em `/api/planilha/google/retorno`.                                                          |
| GOOGLE_PICKER_API_KEY      | Chave pública restrita à Google Picker API e aos sites autorizados.                                                    |
| GOOGLE_PROJECT_NUMBER      | Número do projeto Cloud usado pelo Picker.                                                                             |
| GOOGLE_LEITURAS_POR_MINUTO | Teto local de leituras da Sheets API por minuto; o padrão é 45. O CI usa um valor alto porque o dublê não aplica cota. |

O segredo de atualização da conta Google é cifrado com uma chave derivada de `AUTH_SECRET`. Trocar `AUTH_SECRET` exige conectar a conta Google novamente. Consulte [planilha.md](planilha.md) para preparar o projeto Cloud e a planilha.

## Feriados opcionais

A sincronização do calendário letivo consulta uma base externa somente quando a administração aciona o botão. Sem `FERIADOS_API_TOKEN`, o restante do aplicativo sobe e o botão fica desligado.

| Variável           | Obrigatória | Padrão                    | Descrição                                                                                     |
| ------------------ | ----------- | ------------------------- | --------------------------------------------------------------------------------------------- |
| FERIADOS_API_URL   | não         | `https://feriadosapi.com` | Origem HTTPS, sem caminho, usuário ou consulta. HTTP só é aceito em localhost e em 127.0.0.1. |
| FERIADOS_API_TOKEN | não         |                           | Token Bearer da base. Fica somente no servidor e não entra na cópia nem no navegador.         |
| FERIADOS_UF        | não         |                           | Duas letras da UF. A consulta passa a incluir feriados estaduais e nacionais.                 |
| FERIADOS_IBGE      | não         |                           | Código de 7 dígitos. Quando presente, prevalece sobre a UF e inclui feriados municipais.      |

A consulta envia o ano, a página e o recorte geográfico. Não envia alunos, frequências nem senhas. Pontos facultativos ficam de fora. Na base padrão, as capitais são gratuitas e os demais municípios exigem plano pago. A decisão está na [ADR-041](adr/041-sincronizacao-de-feriados.md).

## Rota da prova

A ordem por ruas e a busca de endereço só acontecem quando a variável correspondente está definida. Vazio desliga o recurso: a rota segue em linha reta e o campo de partida continua no mapa e no GPS. Não há endereço público embutido.

| Variável      | Obrigatória | Padrão | Descrição                                                                                               |
| ------------- | ----------- | ------ | ------------------------------------------------------------------------------------------------------- |
| OSRM_URL      | não         |        | Base do OSRM, com ou sem caminho. HTTPS, ou HTTP só em localhost e 127.0.0.1. Sem usuário nem consulta. |
| NOMINATIM_URL | não         |        | Base do Nominatim, com ou sem caminho. Mesma regra de URL. A busca é um botão, no mínimo 3 caracteres.  |

Para executar os dois serviços em rede privada e sem depender de endpoints públicos, consulte o [guia de geografia auto-hospedada](geografia-auto-hospedada.md).

O servidor envia as coordenadas dos pontos da rota ao OSRM e o texto digitado ao Nominatim. Não envia nome de aluno nem a posição contínua de quem acompanha o ônibus. A decisão está na [ADR-090](adr/090-rota-da-prova.md).

## Notificações opcionais

O cadastro Web Push funciona sem configuração manual: o servidor deriva um par VAPID estável de `AUTH_SECRET`, com contexto criptográfico exclusivo para notificações. A chave privada fica somente no servidor. Um par já configurado em `PUSH_VAPID_PUBLIC_KEY` e `PUSH_VAPID_PRIVATE_KEY` tem prioridade; as duas chaves precisam estar presentes juntas. `PUSH_VAPID_SUBJECT` permite informar um contato em `mailto:` ou HTTPS, inclusive sem definir chaves próprias.

Trocar `AUTH_SECRET` quando o par é automático exige reativar as notificações nos dispositivos. `CRON_SECRET`, com pelo menos 32 caracteres, autoriza a agenda automática e não é necessário para ativar um dispositivo. O workflow de Actions consulta periodicamente a agenda com o mesmo segredo cadastrado no GitHub. A Gestão define tipos e horários; cada conta escolhe seus avisos. Preparação e compatibilidade estão em [notificacoes.md](notificacoes.md). O mesmo segredo autoriza `GET /api/planilha/fila/agenda`, que o workflow `fila-planilha.yml` consulta a cada cinco minutos para esvaziar a fila de envios às planilhas ([ADR-039](adr/039-fila-fifo-dos-envios-automaticos.md)).

## Fila de processamento

A fila é opcional. O padrão preserva o caminho simples do PostgreSQL.

| Variável                       | Padrão           | Papel                                    |
| ------------------------------ | ---------------- | ---------------------------------------- |
| `FILA_DRIVER`                  | `postgres`       | `postgres` ou `redis`.                   |
| `FILA_PLANILHA_TRANSPORTE`     | `direto`         | `direto` ou `bullmq`.                    |
| `FILA_TRABALHOS_HABILITADA`    | `false`          | Liga os trabalhos genéricos.             |
| `FILA_TIPOS_HABILITADOS`       | vazio            | Lista de tipos para canário.             |
| `REDIS_URL`                    | vazio            | Obrigatória com `FILA_DRIVER=redis`.     |
| `REDIS_PASSWORD`               | vazio            | Senha do serviço Redis do Compose.       |
| `BULLMQ_PREFIX`                | `{frequenciapp}` | Prefixo das chaves, sempre entre chaves. |
| `WORKER_PORTA`                 | `3001`           | Saúde e métricas do worker.              |
| `WORKER_CONCORRENCIA`          | `2`              | Concorrência da fila genérica.           |
| `WORKER_PLANILHA_CONCORRENCIA` | `1`              | Deve ser 1.                              |
| `WORKER_TIMEOUT`               | `240`            | Tempo máximo de um trabalho.             |
| `WORKER_SHUTDOWN_TIMEOUT`      | `30`             | Encerramento gracioso.                   |

`FILA_DRIVER=redis` exige `REDIS_URL`. `FILA_PLANILHA_TRANSPORTE=bullmq` e `FILA_TRABALHOS_HABILITADA=true` exigem o driver Redis. Instalações sem Redis usam `postgres` e `direto`. O guia está em [fila-processamento.md](fila-processamento.md).

## HTTP sem TLS

O padrão é HTTPS terminado à frente (proxy reverso ou plataforma). Para instalações internas em rede confiável, `PERMITIR_HTTP=true` libera a operação sem TLS:

- o cookie de sessão deixa de usar `Secure`;
- o HSTS não é enviado;
- o CSP não força `upgrade-insecure-requests` quando a requisição chega por HTTP.

A aplicação avisa no log na partida. Sem TLS, o tráfego fica em texto puro (senhas e dados de alunos), o PWA não instala nem funciona offline fora de localhost, e qualquer pessoa na mesma rede pode observar o tráfego. Use apenas em rede controlada e volte a `false` assim que houver TLS.

## Conexões do Prisma e do Supabase

| Variável     | Uso                                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------- |
| DATABASE_URL | Runtime da API e Prisma Client. No Supabase, Transaction pooler na porta 6543.                                        |
| DIRECT_URL   | Prisma CLI, migrations, Studio, migrador Docker e scripts administrativos. No Supabase, Session pooler na porta 5432. |

Exemplo de produção:

```text
DATABASE_URL=postgresql://USUARIO.PROJECT_REF:SENHA@POOLER_HOST:6543/postgres?pgbouncer=true&sslmode=require
DIRECT_URL=postgresql://USUARIO.PROJECT_REF:SENHA@POOLER_HOST:5432/postgres?sslmode=require
```

O host, o usuário e a senha devem ser copiados do painel do Supabase. A senha precisa estar codificada para URL. A Transaction pooler é usada pelo runtime serverless. A Session pooler é usada pelo CLI e por operações que preservam estado de conexão.

A conexão do runtime também pode usar uma conexão direta ou o pooler de sessão em ambientes persistentes. O Supabase em plataforma serverless deve usar a Transaction pooler.

O schema PostgreSQL é escolhido por `DATABASE_SCHEMA`, que vence, ou pelo parâmetro `schema` da URL; sem nenhum dos dois, o padrão é `public`. `DATABASE_SCHEMA` permite que a plataforma de deploy aponte o schema do ambiente sem reescrever a connection string. Para o Preview no mesmo database, use um schema provisionado para o ambiente, como `preview`. O runtime informa o schema ao adaptador Prisma e qualifica as consultas SQL diretas; os scripts administrativos usam o mesmo destino pela `DIRECT_URL`, com fallback para `DATABASE_URL`.

O pool do runtime é configurado por `POOL_MAX_CONEXOES`, com padrão 10; em ambientes serverless, use de 3 a 5, porque a instância atende requisições concorrentes e o pool de 1 serializa as consultas. A revisão implantada em `/api/saude` prefere `COMMIT_SHA`, aceita `GIT_COMMIT` como alternativa e mantém `VERCEL_GIT_COMMIT_SHA` apenas como compatibilidade legada.

O usuário PostgreSQL da URL precisa existir e ter permissões no schema escolhido. O schema não substitui o usuário nem cria uma conta de acesso. Preparação, migrações e diagnóstico estão em [deploy.md](deploy.md#preview-em-schema-do-mesmo-banco).

## Variáveis de script

| Variável    | Comando que usa          | Descrição                                               |
| ----------- | ------------------------ | ------------------------------------------------------- |
| ADMIN_EMAIL | `criar-admin`, bootstrap | E-mail do administrador inicial (primeiro usuário).     |
| ADMIN_SENHA | `criar-admin`, bootstrap | Senha do admin, mínimo 8 caracteres com letra e número. |
| ADMIN_NOME  | `criar-admin`, bootstrap | Nome de tratamento do administrador.                    |
| CONTA_EMAIL | `criar-coordenacao`      | E-mail da conta de coordenação (demonstração e testes). |
| CONTA_SENHA | `criar-coordenacao`      | Senha inicial, mínimo 8 caracteres com letra e número.  |
| CONTA_NOME  | `criar-coordenacao`      | Nome de tratamento exibido no aplicativo.               |
| SEED_ALUNOS | `seed`                   | Alunos sintéticos por turma na semente.                 |

## Execução local sem Docker

Pré-requisitos: Node.js 22.12 ou superior e um PostgreSQL 17 acessível.

O CI e a imagem da aplicação usam Node 26, com versão e digest registrados em `scripts/github/ferramentas.json`. A imagem instala Corepack em versão explícita antes de habilitar o pnpm fixado no `packageManager`; Node 26 não inclui esse executável. O bootstrap do instalador usa um runtime privado Node 24 independente e não exige trocar o Node do sistema.

```bash
pnpm install --frozen-lockfile
cp .env.example .env
# Edite DATABASE_URL, DIRECT_URL e cole um AUTH_SECRET aleatório
pnpm exec prisma migrate deploy
ADMIN_EMAIL=direcao@escola.br ADMIN_SENHA='senha forte' ADMIN_NOME='Direção' pnpm run criar-admin
CONTA_EMAIL=equipe@escola.br CONTA_SENHA='outra senha' CONTA_NOME='Equipe' pnpm run criar-coordenacao
pnpm run seed   # semente de demonstração (ver a seção Semente de demonstração)
pnpm run dev
```

O aplicativo responde em http://localhost:3000. A página única é dinâmica: cada carregamento resolve a sessão e busca os dados correntes.

## Testes em contêiner

O executor `scripts/dev/executar-container.sh` roda as verificações em Docker, sem `pnpm`, `npx`, `vitest` ou `playwright` no host e sem WSL. Requer Docker com contêineres Linux e o worktree em LF. No Windows, use o Bash do Git; o Bash do WSL é recusado.

| Subcomando           | Efeito                                                                                        |
| -------------------- | --------------------------------------------------------------------------------------------- |
| `qualidade`          | Instala dependências e roda `format:check`, `lint`, `tsc`, `test:unit` e o teste do executor. |
| `servidor`           | Monta o socket Docker e roda `pnpm run servidor:validar`.                                     |
| `api`                | Sobe banco e aplicativo no projeto Compose e roda os contratos de API.                        |
| `e2e`                | Sobe banco e aplicativo no projeto Compose e roda o Playwright.                               |
| `pwa`                | Sobe banco e aplicativo no projeto Compose e roda a suíte PWA no build de produção.           |
| `instalador-plano`   | Roda `instalar.sh planejar` na matriz de distribuições.                                       |
| `instalador-aplicar` | Roda `instalar.sh aplicar` em um contêiner systemd descartável.                               |

O nome do projeto e dos volumes vem de `--tarefa` (padrão `local`): `frequenciapp-plan-<tarefa>`. API, E2E e PWA usam a rede do projeto, com banco e aplicativo internos, sem publicar portas e sem `network_mode: host`; a suíte compartilha a pilha de rede do serviço `app` para alcançar `http://localhost:3000` e o Google falso. A trava fica em `$EXECUTOR_LOCK_DIR` (padrão `$TMPDIR/opencode/locks`) e impede duas suítes simultâneas. Os volumes de dependências permanecem entre execuções; o projeto Compose é removido com `down --volumes` ao final, salvo `--manter`.

```bash
bash scripts/dev/executar-container.sh qualidade
bash scripts/dev/executar-container.sh qualidade --tarefa p1.2
bash scripts/dev/executar-container.sh e2e --tarefa p6.1 -- --project=chromium
bash scripts/dev/executar-container.sh servidor
```

As imagens Node e Playwright são fixas por digest. O subcomando `servidor` monta o socket Docker em um contêiner com Docker CLI, Buildx e Compose e usa a mesma árvore em caminhos idênticos para os ensaios que chamam Docker. Os subcomandos `instalador-*` exigem `instalar.sh`, criado na tarefa P4; o modo `aplicar` usa um contêiner systemd descartável e privilegiado, apenas para ensaio.

## Semente de demonstração

`pnpm run seed` simula um ano letivo de uso para a conta de coordenação existente: nove turmas (1º ao 3º ano, A a C), 35 a 50 alunos por turma, grade de tempo integral com nove aulas, chamadas e faltas em cauda longa (com crônicos, episódios e justificativas), saídas, entradas, frequências parciais, feriados e recessos do calendário e dois diretores de turma de exemplo. É determinística, idempotente e usa apenas nomes sintéticos. O último dia simulado é o corrente no fuso de `TZ_APP`.

| Variável             | Padrão                  | Papel                                                                                 |
| -------------------- | ----------------------- | ------------------------------------------------------------------------------------- |
| `SEED_PERFIL`        | `padrao`                | `leve` (40 dias e 6 aulas), `padrao` (ano completo) ou `pesado` (mais movimentações). |
| `SEED_ALUNOS`        | variação de 35 a 50     | Fixa a quantidade de alunos por turma (20 a 60).                                      |
| `SEED_DIAS`          | `0`                     | Limita aos últimos N dias letivos; `0` usa o ano completo até hoje.                   |
| `SEED_ANO`           | ano corrente            | Ano letivo simulado. Antes do primeiro dia letivo, o padrão é o ano anterior.         |
| `SEED_SEMENTE`       | `202602`                | Semente do gerador pseudoaleatório.                                                   |
| `SEED_SENHA_DIRETOR` | `DiretorFrequencia2026` | Palavra-chave dos diretores de exemplo.                                               |
| `SEED_LIMPAR`        | `false`                 | Remove a massa anterior da semente antes de aplicar.                                  |

`pnpm run seed:limpar` é o atalho de `SEED_LIMPAR=true SEED_APENAS_LIMPAR=true pnpm run seed`: remove a massa e encerra sem recriar, deixando a base limpa para o e2e. A semente é apenas de desenvolvimento: nunca rode em produção, e as suítes de ponta a ponta esperam uma base com apenas a própria massa (rode `pnpm run seed:limpar` antes delas; o setup global orienta quando a massa de demonstração está presente).

## Com Docker Compose

```bash
cp .env.example .env
# Defina AUTH_SECRET; o restante segue o padrão do compose.yml
docker compose up --build
```

O Compose sobe o PostgreSQL 17 com volume persistente, aplica as migrações pela `DIRECT_URL` e inicia o servidor. As URLs internas usam o host `db`. Para criar o administrador inicial na partida, defina `ADMIN_EMAIL`, `ADMIN_SENHA` e `ADMIN_NOME` no `.env`; o bootstrap não altera uma conta que já exista. Os detalhes de orquestração estão em [deploy.md](deploy.md).

As credenciais do banco no Compose são configuráveis por `POSTGRES_USER`, `POSTGRES_PASSWORD` e `POSTGRES_DB`, com padrão `frequencia`. O valor padrão serve apenas para desenvolvimento. Em produção, usar uma senha longa e sem caracteres que precisem de codificação na URL, como `openssl rand -hex 24`.

## Servidor auto-hospedado

VPS, servidor dedicado e máquina on-premises usam o mesmo contrato de ambiente. A aplicação e o banco ficam sem portas publicadas; Caddy ou Nginx termina o TLS. O guia completo está em [auto-hospedagem.md](auto-hospedagem.md), o backup em [backup-servidor.md](backup-servidor.md) e a decisão na [ADR-064](adr/064-auto-hospedagem-servidor.md).

As rotinas operacionais exigem Node.js e `jq` no host e um projeto Compose explícito. Antes da primeira subida, `scripts/servidor/identidade.sh --iniciar` confere a configuração sem exigir containers. Depois da subida, `scripts/servidor/identidade.sh --adotar --confirmar` grava a identidade dos recursos existentes. A conferência recusa projeto, daemon, serviço ou montagem divergente sem impedir a instalação inicial.

| Variável                      | Padrão                                 | Uso                                               |
| ----------------------------- | -------------------------------------- | ------------------------------------------------- |
| `COMPOSE_PROJECT_NAME`        | obrigatório                            | Nome explícito do projeto Compose                 |
| `SERVIDOR_IDENTIDADE_ARQUIVO` | `$SERVIDOR_CONFIG_DIR/identidade.json` | Registro privado da identidade adotada            |
| `SERVIDOR_LOCK_DIR`           | `/var/lock/frequenciapp`               | Diretório 0700 das travas derivadas da identidade |

A trava é derivada do projeto: operações do mesmo projeto são serializadas, enquanto projetos independentes progridem em paralelo. O diretório de travas pertence ao operador, usa modo 0700 e permanece local ao host, sem coordenação distribuída.

## Conexão do PostgreSQL

A aplicação aceita qualquer PostgreSQL padrão pela connection string:

- local com usuário e senha próprios;
- Supabase e provedores similares, usando a conexão direta, a Session pooler ou a Transaction pooler;
- contêiner do Docker Compose deste repositório (`db:5432`).

PostgreSQL 17 é o alvo de desenvolvimento e teste. Versões anteriores a 15 não têm suporte.

A URL do host e a URL interna do contêiner têm hosts diferentes. O `.env` do host usa `localhost`, para os comandos executados fora do Compose; o serviço `app` usa `db`, definido no `compose.yml`.

## Fuso horário

`TZ_APP` decide qual é o dia corrente para o estado inicial da frequência e é validado como fuso IANA na partida. O servidor envia o fuso e o dia corrente à interface, e toda formatação de data e hora usa esse fuso, nunca o relógio do dispositivo. O dia futuro é recusado na API e desabilitado na interface. Datas trafegam como texto `YYYY-MM-DD` do calendário da escola e são armazenadas como `date` no banco em meio-dia UTC, imune a deslocamentos de fuso na gravação. A grade e o Histórico filtram por mês civil do mesmo calendário.

## Verificação rápida

```bash
curl -s http://localhost:3000/api/saude
```

Responde com `"ok":true` quando a conexão responde a `select 1`. Essa consulta não comprova acesso às tabelas nem o isolamento do schema; confirme também o login com uma conta do ambiente. A validação de ambiente acontece antes: sem `DATABASE_URL` válida ou sem `AUTH_SECRET`, o processo não inicia.
