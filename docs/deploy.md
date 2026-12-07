# Deploy

O FrequenciApp é um processo Node único com página, rotas de API e service worker. O build de produção usa `pnpm run build`. O banco pode ser o PostgreSQL do Compose ou uma instância gerenciada. Para AWS, Azure ou GCP com Terraform, consulte [implantacao-nuvem.md](implantacao-nuvem.md).

## Migração do calendário letivo

Antes de publicar a versão com feriados, aplicar `20261010124500_calendario_feriados` no banco ou schema do ambiente de destino, usando `pnpm exec prisma migrate deploy` com a `DIRECT_URL` já configurada. A migração cria a tabela do calendário, com data, nome e autoria, sem mudar chamadas existentes. Gerar o cliente Prisma não aplica essa migração. Na produção, conferir o histórico de migrações antes de servir a nova versão.

A sincronização com a base de feriados exige também `20261010183000_origem_feriado`. Essa migração acrescenta a origem do feriado, com padrão manual, sem alterar chamadas nem datas já cadastradas. `FERIADOS_API_TOKEN` é opcional e fica somente no servidor. Sem o token, o botão de sincronização permanece desligado.

## Docker Compose local

```bash
cp .env.example .env
# Defina AUTH_SECRET com openssl rand -base64 32
docker compose up --build
```

O `compose.yml` sobe:

- `db`: PostgreSQL 17 com volume `pgdata` e healthcheck;
- `app`: imagem construída pelo `Dockerfile`, que aplica as migrações pela `DIRECT_URL` e serve na porta 3000.

As URLs dentro do contêiner usam o host `db`:

```text
postgresql://frequencia:frequencia@db:5432/frequencia
```

O banco é publicado só no loopback do host (`127.0.0.1:5432`), porque usa a senha fixa do Compose; não o exponha na rede. O `.env` do host usa `localhost`, para permitir executar `pnpm run criar-admin`, `pnpm run criar-coordenacao`, `pnpm run seed` e a suíte de API contra o banco publicado.

Ao preencher `ADMIN_EMAIL`, `ADMIN_SENHA` e `ADMIN_NOME` no `.env`, o entrypoint cria o administrador inicial na partida. O modo de bootstrap é não destrutivo: se a conta já existir, ele não regrava a senha nem altera o nome. Para criar ou atualizar a senha explicitamente, use o comando abaixo (que sempre aplica os valores):

```bash
ADMIN_EMAIL=direcao@escola.br ADMIN_SENHA='senha forte' ADMIN_NOME='Direção' \
  docker compose exec app pnpm run criar-admin
SEED_ALUNOS=12 docker compose exec app pnpm run seed
```

O restante da configuração é feito pela área de Gestão do aplicativo.

Para testar com um projeto isolado, sem destruir um volume local existente:

```bash
docker compose -p frequenciapp-test up --build -d
curl -fsS http://localhost:3000/api/saude
docker compose -p frequenciapp-test down -v --remove-orphans
```

Se a migration inicial for recriada durante o desenvolvimento, bancos antigos precisam ser removidos ou recriados. O comando `pnpm exec prisma migrate reset --force` também serve para um ambiente local descartável.

## Fila de processamento no Compose

O overlay `compose.fila.yml` sobe Redis na rede interna e o worker nas redes interna e pública, porque ele precisa alcançar o OAuth e a Sheets API. Ele é opcional e não altera o caminho simples:

```bash
docker compose -f compose.yml -f compose.fila.yml up --build
```

Definir `REDIS_PASSWORD`, `AUTH_SECRET` e as variáveis Google já usadas. O `app` recebe `FILA_DRIVER=redis`, `FILA_PLANILHA_TRANSPORTE=bullmq` e `FILA_TRABALHOS_HABILITADA=true`. O worker usa a mesma imagem, com `node dist/worker.mjs`, sem portas publicadas.

O Redis usa AOF, `maxmemory-policy noeviction` e senha. Não é fonte da verdade e não entra no backup do banco. Se o Redis for perdido, recriar o volume e reiniciar o worker; o PostgreSQL reconstrói a fila.

Em ambientes sem Redis, manter o caminho simples:

```text
FILA_DRIVER=postgres
FILA_PLANILHA_TRANSPORTE=direto
FILA_TRABALHOS_HABILITADA=false
```

Para desligar a fila, remover o overlay e definir `FILA_HABILITADA=false`; como rollback parcial, manter o overlay e usar `FILA_PLANILHA_TRANSPORTE=direto` com `FILA_TRABALHOS_HABILITADA=false`, recriando o app. A operação completa está em [fila-processamento.md](fila-processamento.md).

## Servidor auto-hospedado

O repositório inclui referências para VPS, servidor dedicado e máquina on-premises, com Caddy ou Nginx, TLS público ou interno, backup do banco e atualização por cron. O guia está em [auto-hospedagem.md](auto-hospedagem.md) e o backup em [backup-servidor.md](backup-servidor.md).

A aplicação e o banco não publicam portas no host. Apenas o proxy publica 80 e 443. Com a observabilidade ligada, a ponte do painel publica 9090 somente no loopback do host. As migrações continuam no entrypoint por padrão; em plataformas que rodam a migração em Job separado, usar `MIGRAR_NA_PARTIDA=false` e executar `node ./docker/app/migrar.mjs` antes da aplicação.

O backup do banco usa `pg_dump`, GPG ou age, rclone e verificação por download. O backup das planilhas usa a rotina existente em um contêiner com rclone. As duas rotinas são independentes.

## Imagem avulsa

```bash
docker build -t frequenciapp .
docker run -p 3000:3000 \
  -e DATABASE_URL='postgresql://usuario:senha@host:5432/banco' \
  -e DIRECT_URL='postgresql://usuario:senha@host:5432/banco' \
  -e AUTH_SECRET='segredo de 32 bytes' \
  frequenciapp
```

O contêiner espera o banco, aplica as migrações e inicia o servidor standalone. O migrador tenta a conexão por aproximadamente 2 minutos, com timeout de 5 segundos por tentativa e mensagens específicas para timeout, DNS, porta, credenciais e banco inexistente.

## Supabase

A configuração de produção separa o tráfego da aplicação das operações de CLI:

| Uso                                            | Variável       | Conexão Supabase                 |
| ---------------------------------------------- | -------------- | -------------------------------- |
| API em plataforma serverless e Prisma Client   | `DATABASE_URL` | Transaction pooler, porta 6543   |
| Prisma CLI, migrations, Studio e administração | `DIRECT_URL`   | Session pooler, porta 5432       |
| Backup, restauração e rotinas SQL              | `DIRECT_URL`   | Session pooler ou conexão direta |

Exemplos de formato:

```text
DATABASE_URL=postgresql://USUARIO.PROJECT_REF:SENHA@POOLER_HOST:6543/postgres?pgbouncer=true&sslmode=require
DIRECT_URL=postgresql://USUARIO.PROJECT_REF:SENHA@POOLER_HOST:5432/postgres?sslmode=require
```

O host, o índice e o usuário devem ser copiados do painel do Supabase. A senha precisa estar codificada para URL. A transaction pooler é indicada para funções serverless e a session pooler preserva o estado necessário para operações de migração.

O `pgbouncer=true` desativa prepared statements no Prisma Client, conforme a documentação do Supabase. O runtime usa o adaptador `pg` com pool pequeno em plataforma serverless, inicialmente com uma conexão por instância.

Para uma role dedicada, crie um usuário PostgreSQL com permissões no schema escolhido (`public` por padrão) e use o usuário correspondente nas URLs. O papel de migração precisa criar e alterar tabelas, índices, sequences e constraints. O papel do runtime precisa de `USAGE` no schema e das permissões de leitura e escrita nos objetos da aplicação.

O `.env` local contém exemplos completos em [`.env.example`](../.env.example). O `prisma.config.ts` prioriza `DIRECT_URL` para o CLI, com fallback local para permitir geração do cliente durante o build.

Com `pg` 8.16 ou superior, `sslmode=require` passou a verificar o certificado e o pooler do Supabase pode falhar com `SELF_SIGNED_CERT_IN_CHAIN` no runtime, nos scripts administrativos e no migrador. Nesse caso, acrescente `uselibpqcompat=true` à URL do ambiente afetado, ou use `sslmode=no-verify`, para manter a criptografia sem verificação de certificado; o runtime registra a falha `P1011` como indisponibilidade amigável.

## Vercel

O caminho Vercel foi retirado do repositório. A produção da escola fica no VPS
e é atualizada pela via assistida descrita em `docs/auto-hospedagem.md`.

A retirada de integrações, webhooks e credenciais externas da Vercel é uma ação
administrativa separada. Nenhum workflow versionado deve voltar a implantar ou
migrar em produção por push ou release. O histórico e as decisões anteriores
permanecem nos ADRs.

## Preview em schema do mesmo banco

`schema-preview.yml` valida propostas de pull request sem segredos de banco,
credenciais de plataforma ou provisionamento. A manutenção do banco existente
(faxina, limpeza e fallback) fica em `schema-preview-confiavel.yml`, por dispatch
na `main`, com revisão em `PREVIEW_TRUSTED_SHA` e o gate
`PREVIEW_MANUTENCAO_APROVADA`. O preparo automático de PR continua suspenso; o
script `preview-schema.mjs` mantém a ação manual `preparar`, mas nenhum workflow
a chama neste recorte. O environment `preview`, suas aprovações e os grants
precisam ser confirmados pelo mantenedor do repositório.

O schema do runtime é escolhido por `DATABASE_SCHEMA` ou pelo parâmetro da URL;
sem os dois, o padrão é `public`. A escolha não cria login nem comprova
privilégio. `/api/saude` comprova conexão e revisão, não DML sobre tabelas. Não
configurar variáveis `GOOGLE_*` ou credenciais reais em ensaios de preview. A
operação completa está em [seguranca-preview.md](seguranca-preview.md) e
[portabilidade.md](portabilidade.md).

## GitHub Actions

Os workflows ficam em `.github/workflows/`:

| Workflow             | Responsabilidade                                                     |
| -------------------- | -------------------------------------------------------------------- |
| `qualidade.yml`      | Formatação, lint, tipos e testes unitários                           |
| `build.yml`          | Build de produção do Next.js                                         |
| `testes.yml`         | Compose, migração, contas de teste e contratos de API                |
| `schema-preview.yml` | Validação sem segredos; manutenção privilegiada em workflow separado |
| `codeql.yml`         | Análise de segurança de JavaScript e TypeScript                      |
| `publicacao.yml`     | Publicação da imagem no GHCR                                         |
| `servidor.yml`       | Validação de Compose, Caddy, Nginx, scripts e workflows de servidor  |

### Automação opcional por variável

As agendas externas podem ser desativadas numa instalação auto-hospedada:

| Variável                  | Efeito                                             |
| ------------------------- | -------------------------------------------------- |
| `AGENDA_EXTERNA=servidor` | Ignora as agendas de notificações e fila no GitHub |
| `BACKUP_EXTERNO=servidor` | Ignora o backup externo de planilhas no GitHub     |

Sem as variáveis, as agendas do GitHub continuam ativas. As agendas de notificações e fila exigem `NOTIFICACOES_APP_URL` ou `FILA_APP_URL` explícita; sem URL, o job registra que a agenda está sem configuração e não chama o aplicativo. Não configure nem reative agendas como parte deste PR. O caminho de deploy Vercel foi retirado do repositório e não depende mais de variável.

Para acompanhar e operar workflows e releases pelo terminal, use o GitHub CLI (`gh`): confirme a sessão com `gh auth status` (ou `gh status`) e, se não houver conexão, rode `gh auth login`. Depois use `gh run list`, `gh run watch`, `gh run view --log-failed`, `gh pr checks --watch` e `gh release create`. Nunca inclua segredos em comandos.

O Dependabot atualiza as dependências (ecossistema npm, com `pnpm-lock.yaml`), o GitHub Actions e o Docker semanalmente, agrupando versões minor e patch.

A publicação de release gera imagens `linux/amd64` e `linux/arm64` para a aplicação e para `frequenciapp-backup`. A imagem de backup deriva da aplicação e acrescenta PostgreSQL 17, rclone, GPG e age.

## VPS sem TLS (rede interna)

Para a referência completa com proxy e TLS, consultar [auto-hospedagem.md](auto-hospedagem.md). Quando não há proxy reverso com TLS, defina no `.env`:

```text
PERMITIR_HTTP=true
```

O cookie de sessão deixa de usar `Secure`, o HSTS não é enviado e o CSP não força upgrade. O aplicativo avisa no log. Sem TLS o tráfego fica em texto puro e o PWA não instala fora de localhost; use apenas em rede confiável e volte a `false` quando houver TLS. Detalhes em [ambiente.md](ambiente.md) e [seguranca.md](seguranca.md).

## Máquina própria com systemd

Build e execução diretos:

```bash
pnpm install --frozen-lockfile
pnpm run build
DATABASE_URL=... DIRECT_URL=... AUTH_SECRET=... pnpm start
```

Exemplo de unidade mínima:

```ini
[Unit]
Description=FrequenciApp
After=network-online.target postgresql.service

[Service]
WorkingDirectory=/opt/frequenciapp
Environment=DATABASE_URL=postgresql://frequencia:senha@localhost:5432/frequencia
Environment=DIRECT_URL=postgresql://frequencia:senha@localhost:5432/frequencia
EnvironmentFile=/opt/frequenciapp/.env
ExecStart=/usr/bin/pnpm start
Restart=on-failure
User=frequenciapp

[Install]
WantedBy=multi-user.target
```

## Verificações após publicar

```bash
curl -s https://seu-dominio/api/saude
```

Confira também:

- login com a conta criada e salvamento de uma frequência;
- cookie de sessão marcado Secure no tráfego HTTPS;
- criação e consulta de frequências pela API;
- conexão correta com o Supabase;
- ausência de logs com senhas ou connection strings.

O limitador de tentativas de login permanece em memória por instância. Em uma implantação com várias instâncias, é necessário um armazenamento compartilhado ou uma limitação no proxy.
