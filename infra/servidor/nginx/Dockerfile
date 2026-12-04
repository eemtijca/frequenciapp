# Imagem do Nginx do FrequenciApp, com escolha entre HTTP inicial e HTTPS.
FROM nginx:1.31-alpine@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae

COPY docker-entrypoint.d/50-frequenciapp.sh /docker-entrypoint.d/50-frequenciapp.sh
COPY frequenciapp-http.conf /etc/nginx/modelos/http.conf
COPY frequenciapp-https.conf /etc/nginx/modelos/https.conf

RUN chmod +x /docker-entrypoint.d/50-frequenciapp.sh
