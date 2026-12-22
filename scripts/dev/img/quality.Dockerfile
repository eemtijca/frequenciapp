# Imagem da verificação de qualidade: Node fixo com git e OpenSSL.
# A base é a mesma do build da aplicação; os testes de unidade usam git e openssl.

FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git openssl jq gpg \
  && rm -rf /var/lib/apt/lists/*

RUN npm install --global corepack@0.36.0 && corepack enable
