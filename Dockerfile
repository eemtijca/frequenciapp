# FrequenciApp. Imagem da aplicação (Next.js standalone).
# Multi-estágio para manter a imagem final pequena.

# Compila só a agenda, sem instalar um SDK na imagem da aplicação.
FROM --platform=$BUILDPLATFORM golang:1.26.11-bookworm@sha256:ea47ee45f1284d60f9cc09cb2c3bb4f508c256b640bd8bb30342ff13d1adcb52 AS compilacao-agenda
ARG TARGETOS
ARG TARGETARCH
WORKDIR /agenda
COPY agenda/go.mod ./
COPY agenda/cmd/frequenciapp-agenda/main.go ./
COPY agenda/internal/httpcliente ./internal/httpcliente
RUN --network=none CGO_ENABLED=0 GOOS="$TARGETOS" GOARCH="$TARGETARCH" \
    GOENV=off GOWORK=off GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off go build -trimpath -buildvcs=false -o /frequenciapp-agenda .

# Base comum: habilita o pnpm via Corepack nos estágios Node.
FROM node:26.13.1-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1 AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN npm install --global corepack@0.36.0 && corepack enable

# 1. Dependências (prisma e scripts junto: o postinstall gera o cliente
# e copia os assets do Swagger UI para public/vendor)
FROM base AS dependencias
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY scripts ./scripts
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN pnpm install --frozen-lockfile

# 2. Compilação
FROM base AS compilacao
WORKDIR /app
COPY --from=dependencias /app/node_modules ./node_modules
COPY . .
# Os assets do Swagger UI são gerados na instalação e novamente antes do build.
COPY --from=dependencias /app/public ./public
# O cliente é sempre regenerado no build, independente do que houver no host.
COPY --from=dependencias /app/generated ./generated
ENV NEXT_TELEMETRY_DISABLED=1
RUN DATABASE_URL=postgresql://frequencia:frequencia@localhost:5432/frequencia \
    DIRECT_URL=postgresql://frequencia:frequencia@localhost:5432/frequencia \
    AUTH_SECRET=segredo-dummy-de-32-bytes-para-build-0000 \
    TZ_APP=America/Fortaleza \
    pnpm run build \
  && pnpm run build:worker

# 3. Dependências de produção (o migrador e os scripts administrativos rodam
# fora da árvore do standalone e usam pg e dotenv).
FROM base AS producao
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

# 4. Execução (somente o necessário)
FROM node:26.13.1-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1 AS execucao
ARG COMMIT_SHA=local
LABEL org.opencontainers.image.revision=$COMMIT_SHA
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && chown -R node:node /app
# Dependências de produção completas (o standalone não cobre o migrador).
COPY --from=producao /app/node_modules ./node_modules
# Servidor standalone do Next e arquivos estáticos.
COPY --from=compilacao /app/.next/standalone/server.js ./server.js
COPY --from=compilacao /app/.next/standalone/package.json ./package.json
COPY --from=compilacao /app/.next/standalone/.next ./.next
# Documentação em Markdown lida em tempo de execução por /api/docs/api.md.
COPY --from=compilacao /app/.next/standalone/docs ./docs
COPY --from=compilacao /app/.next/static ./.next/static
# Processo worker compilado, usado pelo serviço opcional da fila.
COPY --from=compilacao /app/dist ./dist
COPY --from=compilacao /app/public ./public
COPY --from=compilacao /app/prisma ./prisma
COPY --from=compilacao /app/generated ./generated
COPY --from=compilacao /app/docker ./docker
COPY --from=compilacao /app/scripts ./scripts
COPY --from=compilacao /app/backup-planilhas ./backup-planilhas
COPY --from=compilacao-agenda --chmod=0555 /frequenciapp-agenda ./bin/frequenciapp-agenda
COPY --from=compilacao /app/src/infra/schema-postgres.mjs ./src/infra/schema-postgres.mjs
# A atualização pode construir de uma worktree com umask 077. Ajusta apenas
# os artefatos copiados da fonte, sem seguir links ou dar escrita a node.
# A imagem de backup de planilhas também herda os scripts de execução.
RUN chmod u=rwx,go=rx ./docker ./scripts ./scripts/backup ./backup-planilhas ./scripts/servidor ./dist \
  && find -P ./docker/app ./scripts/administracao ./prisma ./public ./docs ./dist \
    -type d -exec chmod u=rwx,go=rx {} + \
  && find -P ./docker/app ./scripts/administracao ./prisma ./public ./docs ./dist \
    ./scripts/servidor/agenda.mjs \
    ./scripts/servidor/backup-planilhas-interno.sh \
    ./scripts/backup/backup-externo.mjs ./scripts/backup/pacote-backup.mjs \
    ./backup-planilhas/interno.sh \
    ./backup-planilhas/backup-externo.mjs ./backup-planilhas/pacote-backup.mjs \
    ./src/infra/schema-postgres.mjs -type f -exec chmod a+rX,go-w {} + \
  && chmod a+x ./docker/app/entrypoint.sh
USER node
# Recusa a imagem antes da troca de versão se o usuário efetivo não tiver acesso.
RUN --network=none set -eu; \
  test -x ./docker/app/entrypoint.sh \
    || { printf '%s\n' 'Não executável por node: ./docker/app/entrypoint.sh' >&2; exit 1; }; \
  test ! -e ./scripts/servidor/agenda.sh; \
  AGENDA_NOTIFICACOES=false AGENDA_PLANILHAS=false AGENDA_INDICADORES=false \
    node scripts/servidor/agenda.mjs; \
  exigir_leitura() { \
    test -r "$1" || { printf 'Ilegível para node: %s\n' "$1" >&2; exit 1; }; \
  }; \
  for caminho in ./docker/app/entrypoint.sh ./docker/app/migrar.mjs \
    ./scripts/administracao/criar-admin.mjs ./scripts/administracao/*.mjs \
    ./scripts/servidor/backup-planilhas-interno.sh \
    ./scripts/backup/backup-externo.mjs ./scripts/backup/pacote-backup.mjs \
    ./backup-planilhas/interno.sh \
    ./backup-planilhas/backup-externo.mjs ./backup-planilhas/pacote-backup.mjs ./src/infra/schema-postgres.mjs \
    ./prisma/migrations ./prisma/migrations/migration_lock.toml \
    ./public/manifest.webmanifest ./docs/api.md ./server.js ./dist/worker.mjs; do \
    exigir_leitura "$caminho"; \
  done; \
  for pasta in ./prisma/migrations/*/; do \
    exigir_leitura "${pasta}migration.sql"; \
  done
EXPOSE 3000
ENV PORT=3000
# Escuta em todas as interfaces: o healthcheck e o proxy interno usam 127.0.0.1.
ENV HOSTNAME=0.0.0.0
# Sonda usada pelo Docker e pelos emuladores de Container Apps: a réplica só é
# considerada pronta quando GET /api/saude responde sem erro.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT ?? 3000) + '/api/saude').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["./docker/app/entrypoint.sh"]
