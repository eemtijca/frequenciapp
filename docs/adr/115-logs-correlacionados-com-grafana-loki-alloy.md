# ADR-115: logs correlacionados da API com Grafana, Loki e Alloy

## Situação

As métricas Prometheus mostram volume e latência agregados, mas não localizam uma
requisição específica nem separam uma falha do proxy de uma exceção da aplicação.
Os logs atuais em `stdout` contêm stack traces e dados operacionais e não formam
um fluxo pesquisável com garantia de minimização.

## Decisão

Adotar uma stack opcional, desligada por padrão, formada por Grafana Alloy, Loki e
Grafana Explore. A borda confiável gera um identificador opaco, sobrescreve o
cabeçalho `X-Request-ID` recebido e o devolve em toda resposta da API. A aplicação
valida o formato e usa o mesmo identificador no evento de acesso.

Os eventos são JSON delimitado por linha com lista fechada de campos: `ts`,
`origem`, `request_id`, `metodo`, `rota`, `status`, `duracao_s` e, em falhas,
`etapa`, `categoria` e eventual `codigo` de catálogo controlado. Rotas são os
rótulos estáticos gerados de `src/app/api/**/route.ts`; valores de caminho nunca
viram campo. Mensagens, stack, corpo, consulta, cookies, cabeçalhos sensíveis,
IPs, SQL e identificadores escolares não são serializados.

O Alloy lê apenas volumes de eventos da aplicação e do Caddy, arquivos de um
proxy externo e o ouvinte syslog UDP interno do Nginx. Não usa o socket Docker.
Ele valida o JSON, reconstrói somente os campos permitidos e envia ao Loki com os
rótulos estáticos `servico` e `origem`. `request_id` permanece no corpo do evento.
Na sobreposição do Nginx, a rede interna `logs_ingestao` usa sub-rede e endereços
fixos configuráveis (`LOGS_INGESTAO_SUBREDE`, `LOGS_ALLOY_IP` e `LOGS_NGINX_IP`)
para o Nginx iniciar e recarregar sem resolução DNS nem ocupar o IP do coletor
quando ele está parado; Caddy e proxy no host não usam esse IPAM. A imagem da
aplicação cria o diretório de eventos com dono `node` antes de trocar o usuário, e
o volume `logs_app` recebe essa posse no primeiro uso.

O Loki usa armazenamento local, TSDB v13 e retenção pelo compactor, com 168 horas
como padrão configurável. A taxa e a rajada de ingestão são limitadas. O volume é
dedicado e a exclusão por espaço deve ser garantida no sistema de arquivos do
host, pois o armazenamento em arquivos do Loki não aplica cota.

O Grafana só consulta a rede interna, com autenticação obrigatória, sem cadastro
nem anonimato, publicado apenas em `127.0.0.1` por ponte `socat`. A fonte Loki é
provisionada e não editável.

O recurso não substitui Prometheus, alertas nem a sonda HTTPS. A instrumentação
Prometheus existente não é alterada.

## Consequências

- Uma chamada bem-sucedida ou um erro da aplicação possui eventos correlacionados
  da borda e do backend; um 502 da borda sem evento do backend identifica falha
  anterior à aplicação.
- Rotas bloqueadas antes do adaptador e caminhos desconhecidos aparecem apenas na
  borda.
- O armazenamento local do Loki é adequado a uma instância pequena e sem alta
  disponibilidade; a retenção é aplicada de forma assíncrona pelo compactor.
- A indisponibilidade do coletor, do armazenamento ou do disco descarta eventos
  conforme a política documentada, sem bloquear a API.
- A ativação altera montagens e configuração de aplicação e proxy, exigindo
  recriação dos serviços e aplicação do trecho de log ao proxy efetivamente usado.
- O Nginx não mantém arquivo local de log de API; o envio syslog UDP pode perder
  eventos quando o Alloy ou a rede interna estiverem indisponíveis, mas a partida
  e a recarga do proxy não dependem do coletor.
