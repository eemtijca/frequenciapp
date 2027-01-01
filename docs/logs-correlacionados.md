# Logs correlacionados da API

Guia da stack opcional de Grafana Alloy, Loki e Grafana Explore para localizar
uma requisição da API pelo identificador `X-Request-ID`. A decisão está na
[ADR-115](adr/115-logs-correlacionados-com-grafana-loki-alloy.md). O recurso fica
desligado por padrão e não altera Prometheus, alertas ou a sonda HTTPS.

## O que é registrado

Cada chamada sob `/api/*` gera um evento JSON delimitado por linha com apenas os
campos permitidos:

| Campo        | Uso                                                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `ts`         | horário UTC em RFC 3339                                                                                                       |
| `origem`     | `proxy` ou `aplicacao`                                                                                                        |
| `request_id` | identificador opaco gerado na borda confiável                                                                                 |
| `metodo`     | `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS` ou `OUTRO`                                                         |
| `rota`       | padrão estático da rota, `desconhecida` ou `fora-da-api`                                                                      |
| `status`     | inteiro HTTP                                                                                                                  |
| `duracao_s`  | duração em segundos, com unidade explícita no nome                                                                            |
| `etapa`      | opcional em falhas: `proxy`, `roteamento`, `validacao`, `autenticacao`, `aplicacao`, `persistencia`, `dependencia` ou `banco` |
| `categoria`  | opcional em falhas: categoria diagnóstica do catálogo controlado                                                              |
| `codigo`     | opcional em falhas: código técnico permitido                                                                                  |

Categorias de falha permitidas: `requisicao_invalida`, `nao_autenticado`,
`sem_permissao`, `nao_encontrado`, `conflito`, `limite_excedido`,
`dependencia_indisponivel`, `servico_indisponivel`, `erro_interno` e
`rota_bloqueada`.

Nunca entram no evento: mensagem ou stack de exceção, corpo de requisição ou
resposta, cookie, cabeçalho de autenticação, token, IP, SQL, parâmetro de URL,
URI bruta ou identificadores de alunos, turmas, contas e escolas. O `stdout` e o
`stderr` existentes da aplicação não são coletados; apenas o arquivo dedicado de
eventos e o syslog interno do Nginx chegam ao Alloy.

## Cobertura das camadas

- **Caddy e Nginx:** registram todas as chamadas sob `/api/*`, inclusive
  `/api/saude`, `/api/metricas` bloqueado com 404, rota desconhecida e respostas
  geradas pelo próprio proxy. O ID escolhido pelo cliente é ignorado e
  sobrescrito. O cabeçalho `X-Request-ID` volta em todas as respostas, inclusive
  403 de CSRF, 404, 502, 503 e 504.
- **Aplicação:** as rotas que usam `executarRota` registram sucesso, erros
  traduzidos e o diagnóstico fechado. As rotas sem esse adaptador, incluindo
  `/api/metricas`, `/api/saude`, documentação e retorno OAuth, usam um invólucro
  somente de evento, sem alterar respostas ou métricas Prometheus.
- **Antes do adaptador:** bloqueio CSRF em `src/proxy.ts`, método ou rota
  desconhecidos aparecem apenas no evento da borda. Não é criado evento de
  backend nesses casos.
- **Upstream indisponível:** um 502 ou 504 gerado pelo proxy aparece com origem
  `proxy` e não gera evento falso da aplicação. Um 500 ou 502 devolvido pela
  aplicação gera os dois eventos com o mesmo ID; a categoria de backend aparece
  somente no evento `aplicacao`.
- **Tráfego interno de `/api/metricas`:** a raspagem do Prometheus chega direto à
  aplicação pela rede interna, sem passar pela borda. Ela gera somente o evento da
  aplicação, com status 200, 401 ou 503, sem token. O acesso público à rota é
  bloqueado no proxy e gera somente o evento de borda com 404.

## Formato e rótulos no Loki

O evento é enviado como linha JSON. Os únicos rótulos de fluxo são
`servico="frequenciapp"` e `origem="proxy"` ou `origem="aplicacao"`. `filename`,
`request_id`, rota, status e duração não são rótulos. O Alloy valida os formatos,
descarta linhas inválidas com o contador `loki_process_dropped_lines_total` e
reconstrói o JSON a partir da lista permitida antes de enviar ao Loki.

## Ativação

O recurso usa `compose.logs.yml`, com o perfil `logs`, mais uma sobreposição de
borda. A escolha depende do proxy realmente usado; editar um exemplo do
repositório não altera um proxy externo já em execução.

### Segredos do Grafana

Criar os dois arquivos no host, fora do Git, legíveis pelo grupo `0` do
contêiner (o processo do Grafana usa UID 472 e GID 0), por exemplo com dono
`root:root` e modo `0640`. A senha administrativa é aplicada apenas na primeira
inicialização do banco do Grafana; a chave de segredo precisa ser estável.

```bash
sudo install -o root -g root -m 0640 /dev/null /etc/frequenciapp/grafana-admin.password
sudo sh -c 'openssl rand -base64 24 > /etc/frequenciapp/grafana-admin.password'
sudo install -o root -g root -m 0640 /dev/null /etc/frequenciapp/grafana-secret.key
sudo sh -c 'openssl rand -hex 32 > /etc/frequenciapp/grafana-secret.key'
```

Definir no `ops.env` privado os caminhos e, quando a porta for diferente de
3001, a porta e a URL pública local:

```text
GRAFANA_ADMIN_SENHA_ARQUIVO=/etc/frequenciapp/grafana-admin.password
GRAFANA_SECRET_KEY_ARQUIVO=/etc/frequenciapp/grafana-secret.key
GRAFANA_PORTA=3001
GRAFANA_URL=http://127.0.0.1:3001
LOGS_RETENCAO=168h
```

### Escolha da borda

Incluir na lista efetiva, além da pilha base e do proxy atual:

- `compose.logs.yml`;
- `compose.logs-caddy.yml` para Caddy em contêiner;
- `compose.logs-nginx.yml` para Nginx em contêiner, após reconstruir a imagem do
  Nginx;
- `compose.logs-proxy-host.yml` para proxy no host, definindo também
  `LOGS_PROXY_EXTERNO_DIR` com o diretório de arquivos JSON do proxy.

Com lista explícita em `COMPOSE_ARQUIVOS`, os arquivos precisam ser citados. No
modo de proxy no host (`PROXY_MODO=sistema`), a lista começa por `compose.yml`,
`compose.servidor.yml` e `compose.servidor-proxy-host.yml`, nessa ordem, seguida
de `compose.observabilidade.yml` quando a observabilidade estiver ativa e de
`compose.logs.yml` e `compose.logs-proxy-host.yml`. Nesse modo, `GRAFANA_PORTA`
precisa ser uma porta decimal válida diferente de `PROXY_HOST_PORTA`; o validador
aceita apenas a ponte em `127.0.0.1` para `grafana:3000`, do mesmo modo que
`prometheus-ui`.

O perfil `logs` precisa estar ativo, por exemplo com `COMPOSE_PROFILES=logs` ou
`--profile logs`. A ativação muda montagens, ambiente e configuração de aplicação
e proxy; os serviços envolvidos precisam ser recriados:

```bash
COMPOSE_PROFILES=logs scripts/servidor/compose.sh up -d --force-recreate
```

Se a instalação usa o par versionado do executor de manutenção, os mesmos
overlays precisam constar de `manutencao.json`. Depois de recriar os serviços com
a nova lista, conferir e publicar somente a configuração do par; em instalação
adotada, acrescentar `--config` com o descritor usado na adoção:

```bash
sudo ./instalar.sh executor --somente-config --simular
sudo ./instalar.sh executor --somente-config --sim
```

A publicação grava os overlays em `arquivosCompose`. No modo sistema, ela confere
o modelo com `--profile '*'` antes de publicar. Sem essa etapa, a próxima
atualização do executor recria o serviço `app` sem `LOGS_API_ARQUIVO` e sem a
montagem do volume `logs_app`.

Para o Nginx de referência, reconstruir a imagem antes de subir para incorporar os
modelos com log e cabeçalho:

```bash
scripts/servidor/compose.sh --profile logs build nginx
```

O perfil sobe `loki`, `alloy`, `grafana` e `grafana-ui`. Loki e Alloy não publicam
portas; o Grafana só responde em `127.0.0.1:${GRAFANA_PORTA:-3001}`. As redes
`logs_interna` e `logs_ingestao` são internas. Nenhum serviço recebe o socket do
Docker.

A rede `logs_ingestao` usa endereços fixos somente quando
`compose.logs-nginx.yml` está ativo: o Alloy em `LOGS_ALLOY_IP` (padrão
`10.240.0.2`), o Nginx em `LOGS_NGINX_IP` (padrão `10.240.0.3`) e a sub-rede em
`LOGS_INGESTAO_SUBREDE` (padrão `10.240.0.0/24`). O template `logs-api.conf`
recebe `LOGS_ALLOY_IP` e envia para esse IP. Os endereços fixos evitam resolução
DNS na partida e na recarga, então o Nginx sobe e recarrega mesmo com o Alloy
parado, sem ocupar o IP reservado ao coletor. Caddy e proxy no host não usam esse
IPAM, permitindo outro projeto com logs na mesma máquina. Se a sub-rede padrão
conflitar, altere as três variáveis juntas. Quem subiu a versão anterior desta
branch com a rede fixa em `compose.logs.yml` precisa remover a rede antiga antes
de reativar:

```bash
docker network rm "${COMPOSE_PROJECT_NAME}_logs_ingestao"
```

A imagem da aplicação cria `/var/log/frequenciapp/api` com dono `node` antes de
trocar o usuário. O volume `logs_app` recebe essa posse no primeiro uso. Se um
volume anterior tiver arquivos criados por root, recrie o volume ou corrija a
posse antes de reativar.

### Acesso ao Grafana

Abrir um túnel SSH e acessar o endereço local no navegador:

```bash
ssh -N -L 3001:127.0.0.1:3001 usuario@servidor.exemplo.br
```

Entrar com o usuário `admin` e a senha de
`/etc/frequenciapp/grafana-admin.password`. O cadastro de contas, o acesso anônimo,
a telemetria, a busca de atualizações e o download automático de plugins estão
desligados. A fonte `Loki` (`frequenciapp-logs`) é provisionada como padrão e não
editável.

## Consulta no Explore

No menu Explore, escolher a fonte Loki e o intervalo desejado. Exemplos de
consultas:

```logql
{servico="frequenciapp"} | json | request_id="IDENTIFICADOR"
```

```logql
{servico="frequenciapp"} | json | status >= 500
```

```logql
{servico="frequenciapp"} | json | rota="/api/alunos/:id" | status=500
```

```logql
{servico="frequenciapp", origem="proxy"} | json | status=502
```

O rótulo `origem` filtra a camada; o campo homônimo no JSON é mantido no evento
para leitura isolada da fonte. `request_id` é filtrado depois de `| json` e não
vira rótulo.

## Retenção, disco e perda de eventos

- Retenção do Loki: `LOGS_RETENCAO`, padrão `168h`. O compactor apaga de forma
  assíncrona; `LOGS_RETENCAO_REMOCAO_DELAY` controla a carência antes da remoção
  dos blocos. Alterações de retenção valem para a coleta e a consulta seguintes,
  não reescrevem o histórico já compactado.
- Limites de ingestão: `LOGS_TAXA_MB` e `LOGS_RAJADA_MB` evitam crescimento
  ilimitado em picos. Ao receber recusa, o Alloy tenta novamente com espera
  crescente, até cinco tentativas; depois descarta o lote.
- Fontes de arquivo: a aplicação e o Caddy rotacionam por tamanho e mantêm quatro
  arquivos por padrão. O Caddy usa `LOGS_FONTE_TAMANHO` (`16MiB` por padrão); a
  aplicação usa `LOGS_FONTE_TAMANHO_BYTES` (`16777216` por padrão) e
  `LOGS_FONTE_ARQUIVOS`. A fila curta da aplicação é limitada por
  `LOGS_API_FILA_MAXIMA` (`500` por padrão). O arquivo mais antigo é apagado
  quando o limite de arquivos é atingido.
- Alloy: a fila de envio fica em memória e é limitada pelo cliente remoto. Não há
  WAL durável. As posições ficam no volume `alloy_data`; reinício normal retoma do
  ponto salvo. Se o volume de posições for apagado, os arquivos ainda presentes
  são relidos e podem gerar duplicatas. Se o Alloy ficar parado além da rotação
  das fontes, os eventos mais antigos são perdidos.
- Nginx: o envio é syslog UDP interno para o IP configurado do Alloy
  (`LOGS_ALLOY_IP`), sem arquivo local. Com Alloy indisponível, o Nginx continua
  iniciando e recarregando; a mensagem é descartada sem bloquear a API e sem
  crescer em disco.
- Proxy externo: o diretório `LOGS_PROXY_EXTERNO_DIR` é montado somente para
  leitura no Alloy. A rotação e o limite de disco são responsabilidade do proxy
  externo. Se o proxy gerenciado não conseguir gravar arquivos no formato
  documentado, somente os eventos da aplicação serão pesquisáveis.
- Loki: o armazenamento em arquivos não aplica cota de disco. A retenção e a taxa
  limitam o uso normal, mas o volume `loki_data` deve ficar em sistema de
  arquivos monitorado e, para limite rígido, em sistema com cota de projeto. Disco
  cheio interrompe a coleta e pode derrubar o Loki; a API e o proxy não dependem
  dele e continuam respondendo. O volume do Loki não entra no backup.

## Diagnóstico

Os logs dos serviços mostram falhas de configuração, compilação e envio:

```bash
scripts/servidor/compose.sh --profile logs logs --tail 200 alloy loki grafana
```

O Alloy expõe saúde e métricas apenas no endereço interno `http://alloy:12345`.
Em uma rede Compose isolada, um contêiner temporário pode consultar os contadores
sem publicar porta:

```bash
docker run --rm --network "${COMPOSE_PROJECT_NAME}_logs_interna" node:22-alpine \
  node -e "fetch('http://alloy:12345/metrics').then(r=>r.text()).then(t=>console.log(t.split('\n').filter(l=>/dropped|syslog|read_lines/.test(l)).join('\n')))"
```

Contadores úteis: `loki_process_dropped_lines_total{reason="evento_invalido"}`,
`loki_source_syslog_parsing_errors_total`, `loki_source_file_read_lines_total` e
`loki_write_dropped_entries_total`. Linhas inválidas são descartadas sem imprimir
o conteúdo. Para conferir a retenção, usar uma janela curta em ambiente
descartável e observar a consulta após a execução do compactor.

## Proxy fora do Compose

O proxy gerenciado à parte precisa sobrescrever `X-Request-ID` e gravar eventos
JSON com os campos permitidos em arquivos rotacionados dentro de um diretório
dedicado. Para Caddy no host, usar como referência
`infra/observabilidade/logs/caddy/log-api.caddy` e
`infra/observabilidade/logs/rotas.caddy`, ajustando o caminho absoluto do arquivo
e mantendo `roll_size`, `roll_keep` e `roll_uncompressed`. O diretório é montado
com `compose.logs-proxy-host.yml`. O ensaio `tests/servidor/logs-correlacionados.mjs`
cobre a correlação; o ensaio de proxy separado continua conferindo que outros
sites e regras de autenticação não são alterados. Copiar um exemplo do repositório
não modifica o proxy em uso.

## Desativação e reversão

1. Remover `compose.logs.yml` e a sobreposição da borda da lista efetiva.
2. Remover o trecho de log e o cabeçalho do proxy efetivo, voltando à configuração
   anterior. No Nginx, retirar `LOGS_API_HABILITADOS` e a montagem de
   `00-logs-api.conf`.
3. Recriar aplicação e proxy sem as montagens e variáveis de log. Confirmar que
   `compose config` não contém os serviços `loki`, `alloy`, `grafana` e
   `grafana-ui`.
4. Parar e remover os serviços do perfil:

```bash
COMPOSE_PROFILES=logs scripts/servidor/compose.sh --profile logs rm -sf grafana-ui grafana alloy loki
```

5. Os volumes `loki_data`, `alloy_data`, `grafana_data`, `logs_app`, `logs_caddy`
   e `logs_externos` permanecem até remoção explícita. Apagar somente após
   confirmar que o histórico de logs não é mais necessário.

O Prometheus, o token de métricas, a sonda HTTPS e as rotas públicas permanecem
como antes. Reativar depois de mudar a topologia exige repetir a escolha da borda
e a recriação dos serviços.
