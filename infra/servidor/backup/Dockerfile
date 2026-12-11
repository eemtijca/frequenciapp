# Imagem de backup do FrequenciApp: PostgreSQL 17, rclone, GPG e age.
ARG APP_IMAGEM=frequenciapp:local
FROM ${APP_IMAGEM}

USER root

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    gnupg \
    jq \
    rclone \
    age \
  && install -d /usr/share/postgresql-common/pgdg \
  && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
  && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client-17 \
  && rm -rf /var/lib/apt/lists/* \
  && apt-get clean

# O módulo do backup de planilhas entra por cópia do contexto, sem depender dos
# scripts carregados pela imagem-base do aplicativo.
COPY backup-planilhas/ ./backup-planilhas/
COPY scripts/servidor/backup-planilhas-interno.sh ./scripts/servidor/backup-planilhas-interno.sh
RUN chmod -R a+rX ./backup-planilhas \
  && chmod a+r ./scripts/servidor/backup-planilhas-interno.sh

USER node
# Fora do Compose, a imagem não tem acesso ao serviço db. O modo URL é o padrão.
ENV BACKUP_MODO=url
# Sem comando explícito, a imagem executa o backup das planilhas.
ENTRYPOINT ["/bin/bash", "backup-planilhas/interno.sh"]
