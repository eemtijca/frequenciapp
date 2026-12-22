# Imagem do backup das planilhas: imagem-base da aplicação com rclone e o módulo próprio.
ARG APP_IMAGEM=frequenciapp:local
FROM ${APP_IMAGEM}

USER root

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates rclone \
  && rm -rf /var/lib/apt/lists/* \
  && apt-get clean

# O módulo do backup de planilhas entra por cópia do contexto, sem depender dos
# scripts carregados pela imagem-base do aplicativo.
COPY backup-planilhas/ ./backup-planilhas/
RUN chmod -R a+rX ./backup-planilhas

USER node
ENTRYPOINT ["/bin/bash", "backup-planilhas/interno.sh"]
