# Auto-hospedagem

Guia para executar o FrequenciApp em um servidor Linux próprio, como VPS, servidor dedicado ou máquina on-premises. A aplicação continua sendo um processo Next.js com PostgreSQL 17; o repositório entrega referências de proxy, backup, agenda e atualização que podem ser substituídas.

O contrato portátil e as decisões estão na [ADR-064](adr/064-auto-hospedagem-servidor.md), na [ADR-065](adr/065-atualizacao-e-recuperacao-verificaveis.md) e na [ADR-100](adr/100-manutencao-minima-em-tres-modulos.md). O backup do banco e a restauração estão em [backup-servidor.md](backup-servidor.md). Para Kubernetes, consultar [kubernetes.md](kubernetes.md).

Os logs correlacionados opcionais da API com Alloy, Loki e Grafana estão em [logs-correlacionados.md](logs-correlacionados.md). O perfil não é ativado por padrão.

## Contrato portátil

A aplicação exige apenas:

| Item      | Contrato                                                                        |
| --------- | ------------------------------------------------------------------------------- |
| Runtime   | Imagem OCI compatível com Docker, Podman ou Kubernetes                          |
| Banco     | PostgreSQL 17 acessível por `DATABASE_URL`                                      |
| Sessão    | `AUTH_SECRET` com pelo menos 32 caracteres                                      |
| Fuso      | `TZ_APP` com fuso IANA                                                          |
| Porta     | HTTP em `3000`                                                                  |
| Saúde     | `GET /api/saude`                                                                |
| Proxy     | HTTPS à frente, com `X-Forwarded-For`, `X-Forwarded-Proto` e `X-Forwarded-Host` |
| Migrações | `node ./docker/app/migrar.mjs` ou `prisma migrate deploy`                       |
| Agenda    | Endpoints autenticados com `CRON_SECRET`                                        |
| Fila      | Opcional: Redis compatível, worker e `FILA_DRIVER=redis`                        |
| Backup    | `pg_dump` formato custom e `pg_restore`                                         |

Caddy, Nginx, cron, rclone, GPG e age são escolhas de referência. Outra infraestrutura pode usar o mesmo contrato sem os arquivos de `infra/servidor`.

## Pré-requisitos

- Linux com utilitários GNU, Bash 4 ou superior, Docker Engine e Docker Compose v2.24 ou superior. A sobreposição usa `!reset`.
- `git`, `flock`, `curl`, `openssl`, `gnupg`, `age`, `rclone`, `sha256sum`, `node` e `jq` no host para as rotinas de operação.
- `pg_restore` 17 e `psql` no host somente para o procedimento manual de [restauração histórica](restauracao-legado.md). O executor Go usa o cliente do contêiner do banco no Compose.
- Cron compatível com o fuso do daemon. O cronie do RHEL e derivados aceita `CRON_TZ`; o cron do Debian e do Ubuntu não aceita. O instalador confere essa condição.
- Domínio público com registros DNS adequados, ou IPv4 público roteável com Caddy, e portas 80 e 443 liberadas, para TLS público.
- Ou nome interno e certificado de uma CA da escola, para TLS interno.
- Conta de implantação dedicada, com acesso ao Docker e ao checkout.
- Diretório de backup fora do volume do banco, de preferência em disco separado.
- Espaço para a worktree de build e, na restauração Compose, para o banco anterior mantido durante a conferência.

Sistemas testados: Linux com Docker Compose v2.24 ou superior. O script não substitui runtime de Kubernetes, ECS, Cloud Run ou App Service.

O host não precisa de Node nem pnpm para executar a aplicação. A imagem da aplicação contém o runtime e os scripts.

## Instalador e perfil simples

O `instalar.sh` é o caminho recomendado para preparar o host. Ele segue o contrato de [instalador.md](instalador.md), com `planejar`, `aplicar`, `situacao`, `diagnosticar`, `desinstalar`, `executor`, `agendador`, `versao` e `esquema`. O único perfil disponível é `simples`, com Docker, nome DNS ou IPv4 público, contas iniciais e cron em `/etc/cron.d/frequenciapp`.

O instalador pode gerar o cron final já na instalação limpa: publica primeiro o par versionado do executor Go, produz e confere o primeiro backup, e depois grava a agenda com `backup` e `atualizar automatico`. A atualização automática começa desligada na configuração do par. O gerenciamento posterior do banco usa a CLI `frequenciapp-manutencao`, descrita em [manutencao/README.md](../manutencao/README.md).

## Arquivos de referência

```text
compose.servidor.yml
compose.servidor-caddy.yml
compose.servidor-nginx.yml
compose.servidor-proxy-host.yml
compose.observabilidade.yml
infra/servidor/
  Caddyfile
  Caddyfile.ipv4
  Caddyfile.interno
  nginx/
    Dockerfile
    docker-entrypoint.d/50-frequenciapp.sh
    frequenciapp-http.conf
    frequenciapp-https.conf
    certificados/
  backup/
    Dockerfile
  servidor.env.example
infra/observabilidade/
  prometheus/
    prometheus.yml
    regras.yml
    regras.test.yml
    entrypoint.sh
  blackbox/
    blackbox.yml
    entrypoint.sh
  alertmanager/
    alertmanager.yml
    entrypoint.sh
scripts/servidor/
  comum.sh
  compose.sh
  identidade.sh
  identidade.mjs
  agenda.sh
  backup-planilhas.sh
  renovar-certificado.sh
```

O banco não publica portas em nenhum modo. No padrão `container`, a aplicação também não publica portas e apenas o proxy publica as portas públicas. No modo `sistema`, a aplicação publica apenas no loopback, para o proxy do host. Com a observabilidade ligada, a ponte do painel publica 9090 somente no loopback, pelas redes `interna` e `painel`, sem `publica`. Nenhum outro serviço entra em `painel`.

## Preparar o servidor

1. Criar a conta de implantação, por exemplo `frequenciapp`, e adicioná-la ao grupo `docker`.
2. Instalar Docker, Compose, git, cron, rclone, gnupg, age, curl e openssl.
3. Clonar o repositório em `/opt/frequenciapp`, com a conta de implantação como proprietária.
4. Criar `/etc/frequenciapp` com permissão restrita.
5. Copiar `.env.example` para `/etc/frequenciapp/app.env` e preencher os segredos da aplicação.
6. Copiar `infra/servidor/servidor.env.example` para `/etc/frequenciapp/ops.env` e ajustar a operação.
7. Proteger os dois arquivos com permissão 600 ou 640.
8. Configurar o `rclone.conf` em `/etc/frequenciapp/rclone.conf`, com permissão 600.
9. Importar a chave pública de backup ou criar a chave age.
10. Configurar o proxy e o TLS.
11. Conferir a identidade inicial com `scripts/servidor/identidade.sh --iniciar`.
12. Subir a pilha e conferir a saúde.
13. Adotar a identidade com `scripts/servidor/identidade.sh --adotar --confirmar`.
14. Instalar o cron e testar backup e restauração.

Os arquivos de ambiente não entram no Git. O `app.env` contém `AUTH_SECRET`, credenciais do banco e opcionais do Google, push, feriados e o token de métricas. O `ops.env` contém domínio, TLS, backup, atualização e observabilidade.

## Variáveis principais

### Aplicação e banco

| Variável            | Obrigatória | Uso                                                               |
| ------------------- | ----------- | ----------------------------------------------------------------- |
| `DATABASE_URL`      | sim         | Conexão de runtime                                                |
| `DIRECT_URL`        | não         | Migrações e administração                                         |
| `DATABASE_SCHEMA`   | não         | Schema explícito, padrão `public`                                 |
| `AUTH_SECRET`       | sim         | Sessões e chaves derivadas                                        |
| `TZ_APP`            | não         | Fuso da escola                                                    |
| `PERMITIR_HTTP`     | não         | Mantenha `false` com TLS                                          |
| `POSTGRES_USER`     | não         | Usuário do Compose                                                |
| `POSTGRES_PASSWORD` | não         | Senha do Compose, apenas desenvolvimento                          |
| `POSTGRES_DB`       | não         | Banco do Compose                                                  |
| `POSTGRES_IMAGEM`   | não         | Pino da imagem do banco do Compose; padrão `postgres:17-alpine`   |
| `MIGRAR_NA_PARTIDA` | não         | `true` no Compose, `false` em migração separada                   |
| `COMMIT_SHA`        | não         | Revisão exibida em `/api/saude`                                   |
| `METRICAS_TOKEN`    | não         | Token da coleta Prometheus; sem ele, `/api/metricas` responde 404 |

### Observabilidade

A coleta e o painel são opcionais e não sobem em instalações existentes sem decisão explícita. O guia completo está em [observabilidade.md](observabilidade.md).

| Variável                     | Padrão                                             | Uso                                                      |
| ---------------------------- | -------------------------------------------------- | -------------------------------------------------------- |
| `OBSERVABILIDADE_HABILITADA` | `false` em instalações existentes, `true` em novas | Inclui `compose.observabilidade.yml` no projeto Compose. |
| `PROMETHEUS_PORTA`           | `9090`                                             | Porta do painel no loopback do host.                     |
| `ALERTA_WEBHOOK_URL`         | vazio                                              | Receptor webhook do Alertmanager. Segredo.               |
| `ALERTA_WEBHOOK_TOKEN`       | vazio                                              | Token Bearer opcional do webhook. Segredo.               |
| `ALERTA_EMAIL_PARA`          | vazio                                              | Destinatário do receptor de e-mail.                      |
| `ALERTA_EMAIL_DE`            | vazio                                              | Remetente do receptor de e-mail.                         |
| `ALERTA_SMTP_SMARTHOST`      | vazio                                              | Servidor SMTP no formato `host:porta`.                   |
| `ALERTA_SMTP_USUARIO`        | vazio                                              | Usuário de autenticação do SMTP.                         |
| `ALERTA_SMTP_SENHA`          | vazio                                              | Senha de autenticação do SMTP. Segredo.                  |

O node exporter e o blackbox exporter sobem com a observabilidade. O Alertmanager é opt-in pelo perfil Compose `alertas` e aceita apenas um receptor por vez: o webhook ou o conjunto completo de e-mail. As variáveis `ALERTA_*` ficam no `ops.env`, e o webhook, o token opcional e a senha SMTP são segredos. O entrypoint grava esses valores em arquivos com modo 600 em `/tmp` e usa os campos nativos `url_file`, `http_config.authorization.credentials_file` e `smtp_auth_password_file`, sem segredo em argumento de processo. O detalhamento está em [observabilidade.md](observabilidade.md#segredos-e-conteúdo-dos-alertas).

Com `COMPOSE_ARQUIVOS` definida, a lista é autoritativa. Com `OBSERVABILIDADE_HABILITADA=true`, `compose.observabilidade.yml` precisa estar citado nela, ou a operação é recusada antes de qualquer mutação. Com a flag desligada, citar o overlay mantém uma escolha explícita revisada. Sem `COMPOSE_ARQUIVOS`, a lista padrão inclui o overlay quando a flag está ligada.

### Proxy e TLS

| Variável            | Padrão                                | Uso                                 |
| ------------------- | ------------------------------------- | ----------------------------------- |
| `PROXY_TIPO`        | `caddy`                               | `caddy` ou `nginx`                  |
| `PROXY_MODO`        | `container`                           | `container` ou `sistema`            |
| `PROXY_HOST_PORTA`  | sem padrão                            | Porta de loopback, só em `sistema`  |
| `TLS_MODO`          | `acme`                                | `acme` ou `interno`                 |
| `DOMINIO`           | vazio                                 | Nome público, interno ou IPv4       |
| `ACME_EMAIL`        | vazio                                 | Contato da autoridade certificadora |
| `ACME_CA`           | Let's Encrypt                         | Diretório ACME                      |
| `PROXY_HTTP_PORTA`  | `80`                                  | Porta HTTP no host                  |
| `PROXY_HTTPS_PORTA` | `443`                                 | Porta HTTPS no host                 |
| `CADDYFILE`         | `infra/servidor/Caddyfile`            | Caddyfile para DNS, IPv4 ou interno |
| `CERTBOT_CERTS_DIR` | `./infra/servidor/nginx/certificados` | Certificados do Nginx               |

### Instalação Compose e serviços

| Variável                            | Padrão                                 | Uso                                                                      |
| ----------------------------------- | -------------------------------------- | ------------------------------------------------------------------------ |
| `COMPOSE_PROJECT_NAME`              | obrigatório                            | Nome explícito do projeto Compose                                        |
| `SERVIDOR_IDENTIDADE_ARQUIVO`       | `$SERVIDOR_CONFIG_DIR/identidade.json` | Registro privado da identidade adotada                                   |
| `SERVIDOR_LOCK_DIR`                 | `/var/lock/frequenciapp`               | Diretório 0700 das travas por projeto                                    |
| `COMPOSE_ARQUIVOS`                  | arquivos de referência                 | Lista separada por `:`. Com a observabilidade ligada, incluir o overlay. |
| `SERVIDOR_SERVICO_APP`              | `app`                                  | Serviço da aplicação                                                     |
| `SERVIDOR_SERVICO_DB`               | `db`                                   | Serviço do banco                                                         |
| `SERVIDOR_SERVICO_PROXY`            | `caddy` ou `nginx`                     | Serviço do proxy, só no modo `container`                                 |
| `SERVIDOR_SERVICO_BACKUP_PLANILHAS` | `backup-planilhas`                     | Serviço opcional de backup de planilhas                                  |

### Backup e atualização

A lista de referência está em `infra/servidor/servidor.env.example`; o executor Go usa o `manutencao.json` descrito em [manutencao/README.md](../manutencao/README.md).

## Subir com Caddy

Para TLS público com domínio DNS:

```text
PROXY_TIPO=caddy
TLS_MODO=acme
CADDYFILE=infra/servidor/Caddyfile
DOMINIO=frequencia.exemplo.br
ACME_EMAIL=administracao@escola.exemplo.br
ACME_CA=https://acme-v02.api.letsencrypt.org/directory
```

Para HTTPS público por IPv4, o instalador usa `--dominio` com o endereço público e seleciona o arquivo específico automaticamente. Na preparação manual, usar o fragmento abaixo no `ops.env`, substituindo `IPV4_PUBLICO` pelo endereço real do servidor:

```text
PROXY_TIPO=caddy
TLS_MODO=acme
CADDYFILE=infra/servidor/Caddyfile.ipv4
DOMINIO=IPV4_PUBLICO
ACME_EMAIL=administracao@escola.exemplo.br
ACME_CA=https://acme-v02.api.letsencrypt.org/directory
```

O arquivo para IPv4 declara o emissor ACME com perfil `shortlived` e `default_sni`, sem depender apenas das opções ACME globais. A autoridade precisa suportar esse perfil para IP, e o servidor precisa estar acessível nas portas 80 e 443. A opção de staging serve para ensaio e não produz uma cadeia publicamente confiável. O caminho IPv4 com Nginx e TLS ACME é recusado pelo instalador; não substituir por TLS interno para contornar essa recusa.

Os arquivos versionados e o `CADDYFILE` persistido são usados nas operações seguintes. Não depender de um override de teste não registrado. Depois da implantação autorizada, conferir o certificado e o acesso por um cliente externo, sem desativar a validação TLS, incluindo um cliente que não envie SNI. A configuração da renovação automática não comprova que uma renovação já ocorreu.

Ao reaplicar pelo instalador, o estado saudável da pilha não substitui a comparação entre o serviço Compose desejado e o proxy existente. Uma divergência de configuração reconcilia somente o proxy com `up -d --no-deps`, inclusive na retomada depois de persistir o ambiente. Essa comparação não detecta conteúdo editado manualmente em um arquivo cujo caminho de montagem permaneceu igual.

Para TLS interno:

```text
PROXY_TIPO=caddy
TLS_MODO=interno
CADDYFILE=infra/servidor/Caddyfile.interno
DOMINIO=frequencia.escola.local
```

Subir:

```bash
scripts/servidor/compose.sh up -d --build
```

Conferir:

```bash
curl -fsS https://frequencia.exemplo.br/api/saude
scripts/servidor/compose.sh ps
```

No modo interno, exportar o certificado raiz do Caddy e instalá-lo nos dispositivos:

```bash
scripts/servidor/compose.sh cp caddy:/data/caddy/pki/authorities/local/root.crt ./caddy-root.crt
```

O arquivo `caddy-root.crt` não entra no Git. Sem a raiz confiável, o PWA não instala e o navegador mostra aviso de certificado.

## Subir com Nginx

Para TLS público:

```text
PROXY_TIPO=nginx
TLS_MODO=acme
DOMINIO=frequencia.exemplo.br
ACME_EMAIL=administracao@escola.exemplo.br
ACME_CA=https://acme-v02.api.letsencrypt.org/directory
```

Subir o Nginx no modo HTTP inicial:

```bash
scripts/servidor/compose.sh up -d --build nginx
scripts/servidor/renovar-certificado.sh --inicial
```

O script emite o certificado com Certbot, recria o Nginx e ele passa a usar a configuração HTTPS. A porta 80 continua atendendo ao desafio HTTP-01 e redireciona as demais requisições para HTTPS. A renovação é agendada pelo cron:

```bash
scripts/servidor/renovar-certificado.sh --dry-run
```

Para TLS interno, não usar Certbot. Colocar `fullchain.pem` e `privkey.pem` em:

```text
infra/servidor/nginx/certificados/live/frequenciapp/
```

O diretório padrão é ignorado pelo Git e pelos contextos de build. Para outro `CERTBOT_CERTS_DIR`, prefira um diretório absoluto fora do checkout e dos contextos de build; as regras de exclusão cobrem nomes e extensões comuns, não todos os possíveis segredos. O Nginx escolhe HTTPS quando os dois arquivos existem. A renovação do certificado interno é responsabilidade da CA da escola.

## Escolher entre Caddy e Nginx

Caddy é o padrão: HTTPS automático, renovação sem cron e configuração curta. Nginx é útil quando a escola já opera Nginx ou exige Certbot e configuração TLS própria.

As duas pilhas:

- publicam apenas 80 e 443;
- aguardam a aplicação saudável;
- repassam os cabeçalhos de proxy;
- mantêm HSTS e CSP vindos da aplicação;
- usam logs com rotação do Docker.

Não publique Caddy e Nginx em contêiner nas mesmas portas. No modo `container`, `PROXY_TIPO` escolhe uma sobreposição. No modo `sistema`, o tipo identifica o proxy externo à pilha.

## Proxy do host

O modo `sistema` usa um Caddy ou Nginx operado fora do Compose, no mesmo host Linux. É uma escolha explícita e independe do perfil de instalação. O instalador apenas observa as escutas: um proxy reconhecido pode motivar uma recomendação; porta ocupada por terceiro, mais de um candidato ou dono não confirmado bloqueia o uso conflitante. O instalador não comprova a autoridade sobre o domínio, não altera a configuração do proxy nativo, não inicia o serviço e não agenda sua renovação. A ausência ou queda do proxy não seleciona outro modo.

Para planejar com Nginx do host, por exemplo, somar as opções de proxy às demais flags da instalação:

```bash
./instalar.sh planejar --dominio frequencia.example.org \
  --proxy nginx --proxy-modo sistema --proxy-host-porta 18080
```

Escolher uma porta TCP livre, distinta das portas públicas e da do painel. `18080` serve apenas de exemplo. Para configuração manual, declarar as escolhas no `ops.env`:

```dotenv
DOMINIO=frequencia.example.org
PROXY_TIPO=nginx
PROXY_MODO=sistema
PROXY_HOST_PORTA=18080
```

Em `COMPOSE_ARQUIVOS` explícita, usar `compose.yml:compose.servidor.yml:compose.servidor-proxy-host.yml` nessa ordem, seguida dos overlays opcionais já usados. Não incluir `compose.servidor-caddy.yml` nem `compose.servidor-nginx.yml`. Sem lista explícita, o lançador escolhe a mesma base pelo modo. A sobreposição publica somente `127.0.0.1:PROXY_HOST_PORTA` para `app:3000`; não conecta o proxy do host às redes Docker. O instalador e `scripts/servidor/compose.sh up` exigem Docker Engine local 28 ou superior antes de subir. A prévia e `config --quiet` não atestam a versão nem o daemon. Não encaminhe a porta do app no firewall, proxy adicional ou CDN.

O instalador também fixa o daemon local na [instalação limpa com cron final](instalador.md#instalação-limpa-com-cron-final), inclusive com proxy em contêiner e na retomada. Os arquivos de ambiente não podem redirecionar o cliente ou trocar o daemon entre o inventário, a subida, o banco, as migrações e a saúde.

Antes de subir, rodar `scripts/servidor/compose.sh config --quiet`. Para uma instalação existente, mudança de borda é uma operação separada, não uma reaplicação do instalador. Comparar `scripts/servidor/compose.sh config --hash db` nas duas composições e com a label `com.docker.compose.config-hash` do contêiner de banco em execução. Manter o mesmo projeto, volume, mounts, ambiente e imagem do banco. O banco existente precisa estar em estado `running`, saudável e com o hash esperado; o instalador não despausa, inicia nem recria o banco para fazer a comparação passar. `POSTGRES_IMAGEM` pode preservar o pino já usado, sem mudar outros campos. Se o hash divergir, interromper e investigar; não recriar ou restaurar o banco para fazer a comparação passar. Não usar `down`, `--remove-orphans` ou uma subida da pilha inteira para trocar a borda de uma instalação existente.

### Vhost Caddy

Adicionar só o vhost do aplicativo a uma configuração administrada pelo responsável pelo proxy. Substituir domínio e porta pelos mesmos do `ops.env`. O Caddy gerencia o HTTPS conforme a política já aprovada no host. Para CA interna, configurar a confiança dos clientes e da sonda.

```caddyfile
frequencia.example.org {
    @metricas path /api/metricas /api/metricas/*
    respond @metricas 404

    reverse_proxy 127.0.0.1:18080 {
        header_up Host {http.request.hostport}
        header_up X-Forwarded-Host {http.request.hostport}
        header_up X-Forwarded-Proto https
        header_up X-Forwarded-For {remote_host}
    }
}
```

### Vhost Nginx

Usar arquivos de certificado e chave sob custódia do serviço Nginx, fora do checkout. Adaptar a escuta HTTP à política de renovação do host; o exemplo só redireciona para HTTPS e pressupõe certificado já emitido.

```nginx
server {
    listen 80;
    server_name frequencia.example.org;
    return 308 https://frequencia.example.org$request_uri;
}

server {
    listen 443 ssl;
    server_name frequencia.example.org;
    ssl_certificate /caminho/tls/frequencia/fullchain.pem;
    ssl_certificate_key /caminho/tls/frequencia/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;

    location = /api/metricas { return 404; }
    location ^~ /api/metricas/ { return 404; }

    location / {
        proxy_pass http://127.0.0.1:18080;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $remote_addr;
    }
}
```

Os exemplos pressupõem que o proxy é a borda direta. Não confiar em `X-Forwarded-*` fornecidos pelo cliente. Quando houver CDN ou balanceador anterior, confiar apenas nos endereços e cabeçalhos do intermediário autenticado, sem expor o backend e sem remover o bloqueio de métricas.

Após a validação da configuração pelo binário nativo e uma recarga autorizada, conferir o bind local e a saúde, e testar de outra máquina o domínio com TLS verificado. Para isolar o IP da borda sem perder o SNI, substituir o endereço reservado `192.0.2.10` pelo IP autorizado e preservar o nome na URL:

```bash
curl --noproxy '*' --resolve frequencia.example.org:443:192.0.2.10 \
  -fsS https://frequencia.example.org/api/saude
curl --noproxy '*' --resolve frequencia.example.org:443:192.0.2.10 \
  -sS -o /dev/null -w '%{http_code}\n' https://frequencia.example.org/api/metricas
```

Esperam-se saúde `200` no domínio correto e métricas públicas `404` sem chegar ao app. Com CA privada, usar `--cacert` com a raiz confiável, sem desabilitar a validação. A prova com `--resolve` não verifica o DNS público; conferir também a URL normal no cliente externo. Para validar a sonda e a coleta autenticada da rede interna, seguir [Observabilidade](observabilidade.md#proxy-reverso-gerenciado-fora-do-projeto).

## Proxy reverso externo

O guia padrão usa Caddy ou Nginx deste projeto. Quando o TLS e o roteamento ficam em um proxy do host, uma CDN ou um balanceador fora do projeto, a sonda e o bloqueio de `/api/metricas` mudam de responsável. `sistema` é o modo para um proxy no mesmo host; ele não torna o backend alcançável de outra máquina. O detalhamento está em [observabilidade.md](observabilidade.md#proxy-reverso-gerenciado-fora-do-projeto).

### Ajustar a sonda

O alvo `https://proxy:443/api/saude` é específico da receita Compose, na qual o proxy do projeto ocupa o alias `proxy` na rede `publica`. Com proxy externo:

1. No modo `sistema`, o alvo padrão já é `https://DOMINIO/api/saude`, com `PROXY_HTTPS_PORTA` quando diferente de 443. Se o caminho de rede exigir destino diferente, usar uma cópia de `prometheus.yml` em `PROMETHEUS_CONFIG` e definir um hostname ou IP alcançável pela rede `publica` do exporter. O caminho continua `/api/saude`.
2. Manter a autoridade pública em `headers.Host`: domínio e, se diferente de 443, porta HTTPS pública. Em `tls_config.server_name`, usar só o domínio. Ambos permanecem os mesmos quando o alvo for um IP.
3. Com CA privada, montar `BLACKBOX_CONFIG_DIR` com a configuração e a raiz, e apontar `tls_config.ca_file` para a cópia montada. Com CA pública, manter o conjunto de CAs do sistema. Nunca desativar a validação TLS.
4. Recriar o blackbox exporter e o Prometheus, porque os arquivos são montados na partida.
5. Conferir o alvo `blackbox` em `/targets` e consultar `probe_success{job="blackbox"}` e `probe_ssl_earliest_cert_expiry` no Prometheus. A coleta do exporter e o sucesso da sonda são verificações distintas.

O arquivo do repositório é uma referência. A configuração aplicada ao proxy gerenciado não é versionada aqui e precisa ser conferida no painel ou no repositório do provedor.

### Conferir o bloqueio efetivo

O bloqueio de `/api/metricas` pertence ao proxy que atende o domínio. O `Caddyfile` e o `nginx.conf` do repositório só provam o bloqueio quando são a configuração aplicada.

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://dominio/api/metricas
```

O resultado precisa ser `404`. Conferir também na configuração efetiva do provedor que a regra vem antes do encaminhamento e que não existe rota alternativa por outro hostname, IP ou caminho equivalente. A coleta interna continua exigindo o token, então um `200` público indica falha de borda mesmo que o backend recuse a requisição sem credencial.

### Roteiro manual do proxy externo

1. Confirmar que o domínio resolve para o proxy e que o hostname ou IP do alvo é alcançável pela rede `publica` do blackbox exporter.
2. Conferir o certificado com SNI e CA corretos, sem `-k`:

   ```bash
   openssl s_client -connect proxy.example.org:443 -servername frequencia.example.org \
     -verify_hostname frequencia.example.org -verify_return_error \
     -CAfile /caminho/ca-interna.pem </dev/null
   ```

3. Confirmar a saúde do domínio com `Host` e SNI iguais ao domínio. O resultado esperado é `200` em `/api/saude`.
4. Confirmar o bloqueio de `/api/metricas` no proxy efetivo e que a rota não chega ao backend.
5. Confirmar o backend privado e autenticado: aplicação sem publicação ou restrita ao loopback no modo `sistema`; coleta interna sem token responde `401` ou `404`; coleta com `METRICAS_TOKEN` responde `200`.
6. Registrar a evidência da configuração do proxy, sem token, sem dado de aluno e sem caminho de host.

O ensaio sintético do repositório reproduz esse roteiro com um proxy separado, vhosts sintéticos e uma CA de fixture:

```bash
setpriv --no-new-privs node tests/servidor/proxy-externo.mjs
```

Ele prova o padrão, não a configuração do provedor. Nenhuma porta é publicada e nenhum serviço real é reiniciado. O ensaio usa as imagens fixadas do repositório e espera que elas já estejam presentes; `pnpm run servidor:validar` prepara o ambiente.

### Diagnóstico com proxy externo

- `probe_success` em `0` e `probe_http_status_code` em `0` indicam falha de resolução, conexão ou TLS antes do HTTP.
- Certificado recusado indica SNI, `ca_file` ou cadeia divergente. Conferir o SAN do certificado e a CA do proxy, sem desativar a validação.
- `/api/saude` com `404` ou `421` indica `Host`, SNI ou vhost errado no proxy externo.
- `/api/saude` com `502` ou `503` indica que o proxy alcançou a borda, mas não o backend.
- `probe_success` em `1` e `/api/metricas` público em `200` indicam bloqueio ausente no proxy efetivo.
- Conferir os logs do exporter com `scripts/servidor/compose.sh logs --tail 200 blackbox-exporter`.

### Retorno ao proxy do projeto

Para voltar ao Caddy ou ao Nginx deste projeto:

1. Preparar `PROXY_MODO=container` e `PROXY_TIPO=caddy` ou `PROXY_TIPO=nginx` no `ops.env`. Retirar `PROXY_HOST_PORTA` e substituir a camada do host pela camada do tipo escolhido na lista explícita, quando houver.
2. Remover o proxy externo da frente do domínio ou manter apenas o encaminhamento de TCP para as portas 80 e 443 do host, sem duplicar TLS e sem deixar dois proxies terminando TLS ao mesmo tempo.
3. Restaurar o alvo `https://proxy:443/api/saude`, com `Host` e `server_name` iguais ao `DOMINIO`, e retirar os overrides de observabilidade que não forem mais necessários. Manter `ca_file` apenas se a cadeia efetiva exigir CA privada.
4. Em operação autorizada, reconciliar somente o backend, o proxy e as sondas. Não reiniciar o banco. Conferir `/api/saude`, `/api/metricas` público com `404`, o painel no loopback e os alvos em `/targets`.
5. Registrar a decisão e conferir a configuração efetiva do proxy e das sondas antes de reabrir o tráfego.

### O que informar ao pedir ajuda

Ao relatar um problema com proxy externo, incluir apenas dados operacionais:

- domínio público e o alvo configurado no blackbox, como hostname ou IP e porta;
- rede pela qual o exporter alcança o proxy e o alias usado, quando existir;
- valores de `Host`, `server_name` e tipo de CA, sem o conteúdo de chaves ou tokens;
- saída de `probe_success`, `probe_http_status_code` e `probe_ssl_earliest_cert_expiry`;
- código HTTP de `/api/saude` e `/api/metricas` no domínio público;
- trecho da regra do proxy efetivo, sem credenciais;
- a versão do instalador e o estágio do cron em uso.

Não informar `METRICAS_TOKEN`, senha SMTP, URL de webhook, dado de aluno, turma, escola ou caminho de host.

## Alertas externos

O Alertmanager é opt-in e não publica portas. Para receber notificações por webhook ou e-mail, configurar apenas um receptor no `ops.env` e subir o serviço com o perfil `alertas`:

```bash
scripts/servidor/compose.sh --profile alertas up -d alertmanager
```

O Prometheus já envia alertas para `alertmanager:9093`. Sem o perfil, os alertas aparecem apenas no painel. O detalhamento dos receptores, do teste com `amtool` e do desligamento está em [observabilidade.md](observabilidade.md#alertas).

## Serviços geográficos opcionais

O [guia de geografia auto-hospedada](geografia-auto-hospedada.md) descreve a pilha privada de OSRM e Nominatim. A instalação padrão não carrega essa pilha.

## Fila de processamento

A fila é opt-in. No `ops.env`, definir `FILA_HABILITADA=true`; no `app.env`, definir `REDIS_PASSWORD` com um valor longo. O `compose.fila.yml` entra automaticamente na lista efetiva quando a flag está ligada. Com `COMPOSE_ARQUIVOS` explícita, incluir o overlay na lista.

O overlay sobe `redis` e `worker`, sem portas publicadas. O Redis fica apenas na rede interna; o worker entra também na rede pública porque precisa alcançar o OAuth e a Sheets API. O worker usa a mesma imagem da aplicação, executa `node dist/worker.mjs` e encerra em até 60 segundos. O Redis usa AOF, `maxmemory-policy noeviction` e senha.

A fila não substitui o backup do banco. O PostgreSQL continua sendo a fonte da verdade. Se o volume do Redis for perdido, recriar o volume e reiniciar o worker; o pump e o reconciliador reconstroem a fila. O guia completo está em [fila-processamento.md](fila-processamento.md).

Para desligar a fila, definir `FILA_HABILITADA=false` no `ops.env` e subir sem o overlay. Como rollback parcial, manter o overlay e usar `FILA_PLANILHA_TRANSPORTE=direto` com `FILA_TRABALHOS_HABILITADA=false`; o worker fica ocioso e a agenda volta a processar. As duas formas precisam passar por `scripts/servidor/compose.sh config` antes da subida.

A agenda de cinco minutos continua como fallback da fila de planilhas e dos indicadores.

## Agenda

A agenda do servidor substitui os workflows de cinco minutos do GitHub Actions:

```bash
scripts/servidor/agenda.sh
```

O wrapper do host confere a instalação e chama `node scripts/servidor/agenda.mjs` na imagem da aplicação. O Helm usa o mesmo comando. Na imagem nova, ele apenas inicia a agenda em Go, que chama:

- `/api/notificacoes/agenda`;
- `/api/planilha/fila/agenda`;
- `/api/indicadores/agenda`.

Todas as chamadas enviam `CRON_SECRET` como token Bearer. O instalador cria a linha a cada cinco minutos.

Cada rotina pode ser desligada de forma independente:

```text
AGENDA_URL=http://127.0.0.1:3000
AGENDA_TIMEOUT=300
AGENDA_NOTIFICACOES=true
AGENDA_PLANILHAS=true
AGENDA_INDICADORES=true
```

Os seletores aceitam apenas `true` ou `false`; ausência conserva `true` e qualquer outro valor encerra antes das chamadas. `AGENDA_TIMEOUT` é um inteiro positivo de até 2147483 segundos, aplicado a cada requisição. Uma falha ou timeout em uma rotina não impede as seguintes, e todas desligadas encerram sem exigir `CRON_SECRET`. O wrapper passa URL, timeout e seletores por `compose exec -e` ao serviço de aplicação configurado. Desligar uma função não remove dados nem itens de fila, e o backup de planilhas tem controle separado. `AGENDA_URL` é uma base HTTP ou HTTPS, com caminho opcional, sem credenciais, consulta ou fragmento. O executável calcula uma única janela UTC de cinco minutos e a envia somente aos indicadores.

**Atualização e retorno da versão:** durante a transição, o comando é o mesmo nas duas imagens. A imagem antiga mantém seu comportamento. A nova exige o binário Go: se ele estiver ausente ou não puder ser executado, a agenda falha sem tentar a implementação anterior. Não é necessário trocar o lançador junto com a imagem para esta mudança. O critério para remover a entrada histórica está na [ADR-071](adr/071-agendas-independentes-e-timeout.md#transição-da-imagem).

## VPS único como destino de produção

O VPS Ubuntu 26.04 LTS é o único destino de produção. O caminho Vercel foi retirado do repositório. Manter dois caminhos ativos criaria dois bancos, duas agendas e duas origens de dados para o mesmo domínio, com divergência crescente de schema e de dados.

O instalador não autentica no GitHub, não define variáveis de repositório e não altera projeto externo. O corte é executado pelo operador, conferido item a item e registrado conforme o checklist deste guia.

### Variáveis do repositório

Com o GitHub CLI autenticado e permissão de administração no repositório, executar:

```bash
gh variable set AGENDA_EXTERNA --body servidor
gh variable list
```

As variáveis ficam no nível do repositório e valem para todos os workflows. Elas são texto comum, não segredo, e não substituem `CRON_SECRET`.

| Variável                  | Efeito esperado                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENDA_EXTERNA=servidor` | Os jobs de `notificacoes.yml` e `fila-planilha.yml` são pulados; a agenda do servidor assume notificações, fila de planilhas e indicadores. |

Os workflows de implantação e migração Vercel foram removidos. Em `notificacoes.yml` e `fila-planilha.yml`, a condição é a ausência de `servidor`; remover a variável reativa o job.

Com a variável, a nuvem deixa de agendar notificações e fila. O backup das planilhas é operado no servidor ou por executor próprio. O VPS precisa estar com DNS, TLS, backup verificado, agenda ativa e notificações funcionando antes do corte.

### Retirada da Vercel

O caminho versionado da Vercel foi removido do repositório. Antes de integrar essa retirada, confirmar no painel da Vercel que a integração de Git e o deploy automático da branch `main` estão desligados. A exclusão de `vercel.json` não substitui essa confirmação externa; se a integração continuar ativa, o merge pode disparar um deployment nativo.

A retirada de integrações, webhooks e credenciais externas é ação administrativa separada e exige inventário do projeto. Nenhum workflow versionado deve voltar a implantar ou migrar em produção por push ou release.

### Checklist de conferência

| Item                  | Conferência                                                                                                           |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Variáveis             | `gh variable list` mostra `AGENDA_EXTERNA` com `servidor`.                                                            |
| Workflows de produção | Os workflows de implantação e migração Vercel foram removidos do repositório.                                         |
| Agendas do GitHub     | `notificacoes.yml` e `fila-planilha.yml` aparecem como pulados; o agendador do servidor executa a cada cinco minutos. |
| Backup das planilhas  | O contêiner `backup-planilhas` e o cron do host confirmam o pacote e o comprovante no destino.                        |
| DNS                   | O domínio de produção aponta para o VPS.                                                                              |
| TLS                   | O certificado cobre o domínio de produção e a renovação está agendada.                                                |
| Agenda                | As rotas de notificações, fila de planilhas e indicadores respondem `200` a partir do VPS.                            |
| Notificações          | Os dispositivos recebem um único aviso, sem duplicidade entre VPS e nuvem.                                            |
| Banco único           | Só o VPS usa a `DATABASE_URL` de produção; previews e nuvem usam banco descartável ou nenhum banco.                   |
| Saúde                 | `https://frequencia.exemplo.br/api/saude` responde com o commit esperado.                                             |

### Riscos dos dois caminhos ativos

- Dois bancos de produção recebem escritas e divergem; a restauração de um não recupera o outro.
- Duas agendas consultam as mesmas rotas e duplicam notificações, fila de planilhas e indicadores.
- Uma migração aplicada pela nuvem deixa o schema do VPS atrás ou à frente do código em execução.
- Dois backups externos gravam conjuntos diferentes e dão falsa cobertura sobre o mesmo banco.
- O operador perde a referência de qual endereço é produção, o que atrasa o diagnóstico e a restauração.

### Reversão

Não existe retorno automático ao caminho Vercel. A retirada é versionada e a
reativação exigiria decisão administrativa própria, revisão de credenciais e
novo contrato de implantação, fora deste guia.

- Manter um único banco de produção.
- Não reativar agendadores duplicados.
- Registrar a decisão, a data e o efeito no histórico operacional da escola,
  sem dados de aluno.

## Atualização

A aplicação e o banco são atualizados pela CLI `frequenciapp-manutencao`, publicada pelo instalador em um par versionado. O `instalar.sh executor` compila a revisão conferida do checkout com a imagem Go pinada por digest e publica binário, `manutencao.json` e manifesto em `/opt/frequenciapp-executor/versoes/`, com a referência atômica `atual`. O detalhamento dos comandos está em [manutencao/README.md](../manutencao/README.md).

O fluxo cobre:

- `atualizar plano`: resolve a versão alvo nos canais `release` e `main` sem alterar o host;
- `atualizar preparar`: materializa a imagem candidata no daemon local;
- `atualizar qualificar`: ensaia as migrações novas em PostgreSQL 17 descartável e grava a evidência vinculada à imagem e ao histórico do banco;
- `atualizar aplicar`: cria backup verificado, grava o journal, executa o migrador avulso quando necessário, sobe a candidata com `--no-build --pull never` e confere imagem, saúde, worker e ledger;
- `atualizar automatico`: respeita `automacao` (`manual`, `preparo` ou `completa`), a autorização de migrações, a qualificação e o bloqueio;
- `atualizar conciliar`: libera uma transação bloqueada somente depois de comprovar o término dos efeitos.

O canal `release` usa a tag estável `vX.Y.Z`; o canal `main` exige autorização explícita e é instável. A configuração de atualização pertence ao `manutencao.json`, não a um script Bash do host. O campo `automacao` define o comportamento do cron: `manual` mantém o contrato anterior, sem busca nem qualificação automática; `preparo` busca uma vez a ponta configurada quando os objetos ainda não estão locais, prepara a imagem candidata e aplica candidatas sem migração; `completa` faz o mesmo e, com `permitirMigracoes`, qualifica migrações em banco descartável e grava `aguardando_aplicacao` para a invocação seguinte aplicar. Par antigo sem o campo equivale a `manual`. `ATUALIZAR_AUTOMACAO=manual|preparo|completa` é a semente em `ops.env` lida pelo instalador ao gerar ou migrar o par; o executor não lê a variável em tempo de execução. `ATUALIZAR_HABILITADO`, `ATUALIZAR_MODO`, `ATUALIZAR_REF` e `ATUALIZAR_PERMITIR_MIGRACOES` continuam sendo lidos pelo instalador, e `ATUALIZAR_APROVAR_MIGRACOES_AUTOMATICAMENTE` pertence ao modelo legado de aprovação de migrações, sem relação com `automacao`. A atualização automática começa desligada em instalações novas.

No modo `completa`, o estágio final do agendador instala uma segunda chamada de `atualizar automatico` cerca de 40 minutos depois da chamada principal, no mesmo log privado e com `root` e `umask 077`, para que a aplicação ocorra na mesma janela noturna sem qualificar e aplicar no mesmo processo. A segunda linha só é gerada para `ATUALIZAR_HORARIO` diário representável, como `30 4 * * *`; a linha é removida quando o par volta a `manual` ou `preparo`. Como o `instalar.sh executor` não altera o cron, depois de `--somente-config --automacao` reconcilie a agenda pelo `agendador` ou pelo estágio `agendador` de `aplicar`; o comando avisa quando o modo muda. O `fetch` automático é único, restrito ao remoto e ramo de `atualizacao.referenciaMain`, ocorre sob a trava e antes de qualquer rede são conferidos backup, Compose, ledger e estado incerto. `manutencao/**` alterado continua exigindo um par novo pelo instalador, e o executor nunca se autoatualiza.

Antes de habilitar a atualização automática, observe um disparo real, confira a saúde e o ledger e ensaie a restauração do conjunto gerado em banco descartável. Um rollback de imagem não desfaz migração aplicada; em estado incerto, preserve o journal e use `atualizar conciliar`.

## Backup e restauração

O backup do banco é produzido pelo executor Go: dump lógico em streaming pelo serviço do banco no Compose, cifrado em GPG ou age, manifesto imutável v1, evidência de origem e confirmação remota separada. O contrato completo, a verificação, a restauração em banco scratch e a promoção manual estão em [backup-servidor.md](backup-servidor.md) e em [manutencao/README.md](../manutencao/README.md).

O backup das planilhas continua no módulo `backup-planilhas/`, com contêiner e CronJob próprios, pacote ZIP AES-256, manifesto, comprovante de releitura e retenção local configurável. O banco e as planilhas são independentes: o pacote de planilhas não substitui o backup do PostgreSQL.

Conjuntos históricos anteriores ao executor Go, com o antigo produtor Bash, não têm mais scripts de execução no repositório; o procedimento manual com `age` ou `gpg`, `pg_restore -l` e banco PostgreSQL 17 descartável está em [restauracao-legado.md](restauracao-legado.md).

## Cron e logrotate

O instalador grava:

- `/etc/cron.d/frequenciapp`, com as rotinas habilitadas;
- `/etc/logrotate.d/frequenciapp`, com a rotação dos logs;
- diretórios de estado, backup e log com o proprietário da conta de implantação.

As rotinas podem ser:

- agenda da aplicação (`scripts/servidor/agenda.sh`);
- backup do banco (`frequenciapp-manutencao backup`) pelo binário do par ativo;
- backup das planilhas (`scripts/servidor/backup-planilhas.sh`), quando habilitado;
- renovação de certificado do Nginx com TLS ACME (`scripts/servidor/renovar-certificado.sh`);
- atualização automática (`frequenciapp-manutencao atualizar automatico`), no estágio final, com uma segunda chamada no modo `completa`.

Horários configuráveis:

```text
AGENDA_HORARIO='*/5 * * * *'
BACKUP_HORARIO='30 2 * * *'
BACKUP_PLANILHAS_HORARIO='0 3 * * *'
ATUALIZAR_HORARIO='30 4 * * *'
CERTBOT_RENOVAR_HORARIO='15 2 * * *'
```

No arquivo `ops.env`, mantenha as aspas nos valores com espaços. Corrija os horários sem aspas em instalações existentes antes de carregar as rotinas.

O cron agenda no fuso do daemon. O fuso da aplicação continua em `TZ_APP`.

- O instalador compara o fuso do daemon com `TZ_APP` e recusa a instalação quando os dois diferem sem suporte comprovado a `CRON_TZ`.
- `CRON_TZ` só deve ser definido em implementações que o respeitam, como o cronie do RHEL e derivados. O cron do Debian e do Ubuntu não respeita `CRON_TZ` e usa o fuso do daemon.
- Para manter o horário esperado no Debian ou no Ubuntu, ajuste o fuso do sistema com `timedatectl set-timezone America/Fortaleza`, usando o fuso IANA da escola.
- O modelo `infra/servidor/cron/servidor.template` é a fonte das linhas instaladas. Caminhos com espaços são citados.

## Kubernetes

O chart Helm aceita `agenda.timeZone`, `agenda.timeoutSeconds` e `backup.spreadsheets.timeZone`. A agenda tem seletores próprios para notificações, planilhas e indicadores. O campo `timeZone` dos CronJobs exige Kubernetes 1.27 ou superior. Sem o valor, o agendador usa o fuso do cluster. O chart mantém o backup das planilhas; o backup do banco em Kubernetes não é fornecido pelo chart e deve ser operado fora dele. O detalhamento está em [kubernetes.md](kubernetes.md).

## Monitoramento

- Monitorar `https://dominio/api/saude` de fora da máquina.
- Acompanhar falhas do cron por `MAILTO` e pelos logs das rotinas.
- Conferir `estado.json` da instalação e `ultimo-backup.json` no diretório de estado do executor.
- Conferir periodicamente `frequenciapp-manutencao situacao --json` e os logs do backup; não há alerta Prometheus automático de idade do backup.
- Alertar quando o certificado estiver próximo do vencimento, pela regra `FrequenciappCertificadoExpirando`.
- Monitorar espaço em disco do banco, dos logs e do backup, pela regra `FrequenciappDiscoBaixo`.
- Revisar a agenda do GitHub quando ela for usada na nuvem.
- Com a observabilidade ligada, seguir [observabilidade.md](observabilidade.md). O painel do Prometheus reúne `/targets`, `/alerts` e `/rules`.
- Conferir `up{job="frequenciapp"}`, `up{job="node-exporter"}` e `up{job="blackbox"}` em `1` e, com o perfil `alertas`, `up{job="alertmanager"}` em `1`.
- Conferir `probe_success{job="blackbox"}` em `1` e os dias restantes em `probe_ssl_earliest_cert_expiry`.
- Separar a falha da sonda do estado do site: `up{job="blackbox"}` fora do ar, `probe_success` ausente e `probe_success` igual a `0` têm regras e janelas próprias.
- Com proxy externo, ajustar o alvo, o Host, o SNI e a CA no exporter e conferir o bloqueio de `/api/metricas` no proxy efetivo, conforme [Proxy reverso externo](#proxy-reverso-externo).
- Conferir a idade do item aberto mais antigo da fila.

As doze regras cobrem indisponibilidade, erros 5xx, latência, pool, fila, disco, memória, sonda HTTPS, coletor da sonda, ausência de amostra, certificado e falha de notificação. Sem o perfil `alertas`, o alerta aparece apenas no painel. A tabela completa está em [observabilidade.md](observabilidade.md#alertas).

### Validar a observabilidade

1. `curl -s -o /dev/null -w '%{http_code}\n' https://dominio/api/metricas` deve devolver `404`.
2. O acesso local ao painel, ou o túnel administrativo temporário de [observabilidade.md](observabilidade.md#painel-e-acesso), deve abrir `http://localhost:9090` e mostrar os alvos `frequenciapp`, `node-exporter` e `blackbox` em `/targets`.
3. Com o perfil `alertas`, o alvo `alertmanager` também deve aparecer em `/targets`. Sem o perfil, ele aparece fora do ar e nenhuma regra dispara por isso.
4. `ss -lntp | grep 9090` deve mostrar `127.0.0.1:9090`, nunca `0.0.0.0:9090`.
5. A coleta com o token do ambiente deve devolver `200` e linhas `frequenciapp_`, conforme o comando do guia.
6. As consultas `up{job="blackbox"}` e `probe_success{job="blackbox"}` devem devolver `1`, e `probe_ssl_earliest_cert_expiry` deve estar presente.
7. Conferir o backup pelo estado do executor e pelos logs; não há série Prometheus de idade do backup.
8. Com o perfil `alertas`, `alertmanager_notifications_failed_total` deve estar disponível e o teste com `amtool alert add` deve chegar ao receptor.
9. `pnpm run servidor:validar` deve passar, incluindo `promtool test rules` com as séries sintéticas de sonda e coletor.
10. Com proxy externo, seguir o [roteiro manual](#roteiro-manual-do-proxy-externo), executar `setpriv --no-new-privs node tests/servidor/proxy-externo.mjs` e registrar que o ensaio sintético não comprova a configuração do provedor.

A matriz de respostas de `/api/metricas` é: borda pública, Caddy ou Nginx, 404 antes do proxy; rota interna sem `METRICAS_TOKEN` configurado, 404; token ausente ou errado, 401; token correto, 200 com `text/plain; version=0.0.4; charset=utf-8` e `Cache-Control: no-store`; falha de coleta, 503 com corpo JSON curto. O detalhamento está em [observabilidade.md](observabilidade.md#respostas-da-rota). A rota continua fora do OpenAPI público.

## Segurança

- Manter `PERMITIR_HTTP=false` com TLS.
- Não publicar as portas 3000 e 5432.
- Proteger `app.env`, `ops.env` e `rclone.conf` com permissão 600 ou 640.
- O receptor do Alertmanager usa arquivos com modo 600 em `/tmp` e campos nativos `url_file`, `credentials_file` e `smtp_auth_password_file`. Nenhum segredo vai para argumento de processo externo.
- Guardar a chave privada GPG ou age fora do servidor.
- Não usar a senha padrão `frequencia` em produção.
- O cron do backup do banco usa a linha de `root` com `umask 077` e chama o binário do par ativo; proteja o checkout, o estado e as chaves fora do alcance de contas comuns.
- Manter o Docker e o sistema atualizados.
- Revisar acessos ao grupo `docker`, que equivale a privilégio de root.
- Ativar firewall com apenas 22, 80 e 443 abertos.
- Usar autenticação por chave SSH e desativar login de senha.
- Testar a restauração periodicamente.

## Diagnóstico

### Certificado não emitido

- Conferir DNS e propagação.
- Conferir portas 80 e 443 no firewall e no provedor.
- Conferir CAA do domínio.
- Conferir se o provedor de CDN está encaminhando o desafio HTTP.
- Ver logs: `scripts/servidor/compose.sh logs caddy` ou `scripts/servidor/compose.sh logs nginx`.
- Testar com a AC de staging antes da produção.

### Aplicação com 502

- Conferir `scripts/servidor/compose.sh ps`.
- Conferir `curl -fsS http://127.0.0.1:3000/api/saude` dentro da rede.
- Conferir logs da aplicação e do banco.
- Conferir se `PERMITIR_HTTP` está `false` e se o proxy envia `X-Forwarded-Proto`.

### Banco não aceita conexão

- Conferir `POSTGRES_PASSWORD` e a codificação da URL.
- Confirmar que o volume `pgdata` existe.
- Confirmar que a aplicação está na rede `interna`.
- Conferir `scripts/servidor/compose.sh logs db`.

### Migração incompleta ou checksum divergente

O migrador encerra com código 4 e não aplica migrações novas quando encontra um registro sem `finished_at` e sem `rolled_back_at` em `_prisma_migrations` ou quando o checksum de uma migração já aplicada difere do arquivo em `prisma/migrations`. A aplicação não inicia. O banco e os dados devem ser preservados; a recuperação começa pela leitura do histórico, não pela remoção de tabelas, do schema ou do volume.

1. Ler os logs do contêiner da aplicação e localizar a mensagem `[migrar]`:

   ```bash
   scripts/servidor/compose.sh logs --tail 200 app
   ```

2. Conferir o estado das migrações com `prisma migrate status`. A partir do checkout, em uma estação com Node e pnpm instalados e `DIRECT_URL` apontando para a conexão de sessão:

   ```bash
   DIRECT_URL='postgresql://usuario:senha@host:5432/frequencia' pnpm exec prisma migrate status
   ```

   No servidor, o mesmo comando roda em um contêiner descartável da imagem da aplicação, com o `prisma.config.ts` do checkout montado:

   ```bash
   scripts/servidor/compose.sh run --rm --no-deps \
     -v "${APP_DIR:-/opt/frequenciapp}/prisma.config.ts:/app/prisma.config.ts:ro" \
     --entrypoint ./node_modules/.bin/prisma app migrate status
   ```

3. Inspecionar `_prisma_migrations` no schema configurado. A consulta é somente leitura:

   ```bash
   scripts/servidor/compose.sh exec db psql \
     -U "${POSTGRES_USER:-frequencia}" -d "${POSTGRES_DB:-frequencia}" \
     -c "select migration_name, started_at, finished_at, rolled_back_at, applied_steps_count, logs from \"${DATABASE_SCHEMA:-public}\"._prisma_migrations order by started_at;"
   ```

Um registro com `finished_at` nulo e `rolled_back_at` nulo é o caso de migração incompleta. A coluna `logs` traz o erro registrado pelo Prisma CLI, quando existir. A mensagem `[migrar]` também informa o nome da migração bloqueada.

#### Recuperar uma migração incompleta

A decisão depende do que a migração já alterou no banco. `prisma migrate resolve --rolled-back` apenas registra que a migração deve ser reaplicada; ele não desfaz SQL executado. Antes de usá-lo, conferir cada objeto criado ou alterado pela migração e confirmar que não restou efeito parcial. Se houver efeito parcial que não possa ser desfeito com segurança, restaurar o backup anterior.

Para marcar a migração como revertida depois da revisão:

```bash
scripts/servidor/compose.sh run --rm --no-deps \
  -v "${APP_DIR:-/opt/frequenciapp}/prisma.config.ts:/app/prisma.config.ts:ro" \
  --entrypoint ./node_modules/.bin/prisma app migrate resolve --rolled-back 20260101000000_exemplo
```

Depois, subir a aplicação para o migrador reaplicar a migração:

```bash
scripts/servidor/compose.sh up -d app
scripts/servidor/compose.sh logs --tail 100 app
```

Se for necessário usar um conjunto histórico anterior ao executor Go, siga o [procedimento manual de restauração histórica](restauracao-legado.md): baixe e confira o arquivo, decifre em estação autorizada e restaure primeiro em banco PostgreSQL 17 descartável. Para conjuntos atuais, use `frequenciapp-manutencao restaurar` em banco scratch e o runbook de [restauração em produção](../manutencao/README.md#restaurar-em-produção-manual). A decisão sobre um dump anterior ao checkout precisa ser administrativa e registrada.

#### Corrigir checksum divergente

O checksum divergente indica que o arquivo `prisma/migrations/<nome>/migration.sql` não é o mesmo que foi aplicado. A migração já está registrada no banco e não deve ser reaplicada nem apagada. As opções, em ordem de preferência:

1. Restaurar o arquivo original a partir do commit ou da tag implantada:

   ```bash
   git show <commit>:prisma/migrations/<nome>/migration.sql > prisma/migrations/<nome>/migration.sql
   ```

   Conferir `git diff` e subir a aplicação. O checksum volta a coincidir sem alterar dados. A alteração local resolve a subida imediata, mas deixa a árvore Git suja, o que bloqueia a próxima atualização; a correção definitiva precisa entrar em um commit ou release.

2. Se a alteração do arquivo for intencional, criar uma migração nova com a diferença e manter o arquivo já aplicado intacto. Migração aplicada nunca é editada.

3. Se o banco recebeu um dump de outra origem ou o histórico não corresponde ao checkout, restaurar um backup compatível com o código implantado.

Não editar o checksum em `_prisma_migrations`, não remover linhas do histórico e não apagar tabelas, o schema ou o volume para contornar a divergência. O comando `prisma migrate reset` nunca deve ser executado em produção: ele apaga o schema e os dados. Quando a recuperação não puder ser feita sem perda, abrir uma decisão administrativa com a coordenação, registrar o backup usado e seguir o roteiro de restauração.

### Backup falhou

- Conferir permissões de `rclone.conf`.
- Conferir a chave pública GPG ou o arquivo de destinatários age.
- Conferir espaço em disco e a reserva de `BACKUP_ESPACO_MINIMO_MB`.
- Conferir se a origem e o destino do rclone estão acessíveis.
- Conferir o log do cron, o manifesto local e `frequenciapp-manutencao situacao --json`.

### Atualização bloqueada

- Confira o motivo com `frequenciapp-manutencao atualizar plano --json` e `situacao --json`.
- Migrações novas exigem qualificação registrada e autorização explícita.
- Uma tentativa incerta ou pendência de manutenção bloqueia novas mutações; preserve o journal e use `atualizar conciliar` somente com prova de término.
- Imagem alvo indisponível no registro ou espaço insuficiente para o preparo impedem a continuidade.

### Observabilidade sem coleta

- Conferir `scripts/servidor/compose.sh ps` e os serviços `prometheus`, `prometheus-ui`, `node-exporter` e `blackbox-exporter`.
- Conferir `up{job="frequenciapp"}` e o último erro em `/targets`.
- Um 404 no alvo indica `METRICAS_TOKEN` ausente na aplicação. Um 401 indica token divergente entre a aplicação e o Prometheus. Um 503 indica falha de coleta ou de serialização do registro; conferir os logs da aplicação.
- Conferir a rede `interna` e o alvo `app:3000`.
- Conferir os logs com `scripts/servidor/compose.sh logs --tail 200 prometheus`.
- Validar configuração e regras com `promtool`, conforme [observabilidade.md](observabilidade.md#validar-configuração-e-regras).

### Coletor da sonda indisponível

- Quando `up{job="blackbox"}` vale `0` por 5 minutos, o alerta `FrequenciappSondaColetorIndisponivel` dispara com gravidade `critical`.
- Conferir `scripts/servidor/compose.sh ps` e os logs com `scripts/servidor/compose.sh logs --tail 200 blackbox-exporter`.
- Conferir o alvo `blackbox-exporter:9115` na rede `interna` e o último erro em `/targets`.
- Enquanto o coletor estiver fora do ar, `probe_success` não é atualizado e o estado do site não pode ser confirmado.

### Sonda sem amostra

- Quando `up{job="blackbox"}` vale `1`, mas `probe_success{job="blackbox"}` não existe por 10 minutos, o alerta `FrequenciappSondaSemAmostra` dispara com gravidade `warning`.
- Conferir em `/targets` se o alvo `blackbox` está saudável e se a coleta tem sucesso.
- Conferir `probe_success{job="blackbox"}` em `/graph` e a última amostra recebida.
- Conferir `DOMINIO`, o alias `proxy` e o alvo `https://proxy:443/api/saude` no `prometheus.yml`.

### Sonda sem resposta 200

- Quando `probe_success{job="blackbox"}` vale `0` por 5 minutos, o alerta `FrequenciappSondaHttps` dispara com gravidade `critical`. A mensagem não afirma que o site está fora do ar: a falha pode ser do serviço, do proxy ou da sonda.
- Conferir `probe_success{job="blackbox"}` e o último erro do alvo `blackbox` em `/targets`.
- Conferir o `DOMINIO` em `/etc/frequenciapp/ops.env` e, na receita Compose, o alias `proxy` na rede `publica` do Caddy ou do Nginx.
- Com proxy externo, conferir o alvo alcançável pela rede `publica`, o Host, o SNI e a CA, além do bloqueio de `/api/metricas` na configuração efetiva, em [Proxy reverso externo](#proxy-reverso-externo).
- Conferir `probe_http_status_code` para separar recusa, tempo limite e status inesperado.
- Em TLS interno ou com CA privada, conferir a CA montada e o `ca_file` no `blackbox.yml`.
- Conferir os logs com `scripts/servidor/compose.sh logs --tail 200 blackbox-exporter`.

### Certificado TLS expirando

- Conferir `probe_ssl_earliest_cert_expiry` e os dias restantes em `/graph`.
- No Caddy, conferir a renovação automática e os logs do proxy.
- No Nginx, executar `scripts/servidor/renovar-certificado.sh --dry-run` e conferir o cron da renovação.
- Em TLS interno, renovar na CA da escola e substituir os arquivos do proxy.

### Disco ou memória

- Conferir `node_filesystem_avail_bytes` e `node_memory_MemAvailable_bytes` em `/graph`.
- Conferir `df -h` e `free -m` no host.
- Conferir o crescimento de `/var/lib/docker`, dos volumes, dos logs e do backup.
- Revisar as exclusões da regra antes de concluir que o alerta é falso positivo.

### Backup atrasado

Não há alerta Prometheus de idade do backup. Siga a conferência operacional de
[backup atrasado](observabilidade.md#backup-atrasado) e o estado do executor.
Para conjuntos históricos, consulte a [restauração histórica](restauracao-legado.md).

### Alertmanager sem entrega

- Conferir se o perfil `alertas` está ativo e se `up{job="alertmanager"}` vale `1`.
- Conferir `scripts/servidor/compose.sh --profile alertas exec alertmanager amtool alert query` e os silêncios.
- Conferir `scripts/servidor/compose.sh --profile alertas exec alertmanager amtool check-config /tmp/alertmanager.yml`.
- Conferir `rate(alertmanager_notifications_failed_total{job="alertmanager"}[10m])` e os rótulos `integration` e `reason`.
- Conferir os logs com `scripts/servidor/compose.sh --profile alertas logs --tail 200 alertmanager`.
- Conferir o webhook ou o SMTP, a autenticação, a porta e a saída pela rede `publica`.
- Conferir `url_file`, `credentials_file` e `smtp_auth_password_file` na configuração gerada em `/tmp/alertmanager.yml` e os arquivos de segredo com modo 600.
- Um alerta silenciado não é notificado. Conferir a lista de silêncios antes de concluir que a entrega falhou.

## Identidade operacional

As rotinas exigem Node.js e `jq` no host. O `COMPOSE_PROJECT_NAME` é obrigatório e deve ser definido em `/etc/frequenciapp/ops.env`; sem ele, as rotinas recusam a operação. A identidade reúne o ID do daemon, o projeto, os serviços `app` e `db`, os labels do Compose e as montagens persistentes do banco.

O fluxo tem dois modos:

1. Antes da primeira subida, o modo inicial confere projeto, daemon, serviços e volumes declarados sem exigir containers:

   ```bash
   scripts/servidor/identidade.sh --iniciar
   ```

2. Depois da subida e antes de backup, restauração, atualização, agenda ou cron, a adoção grava a identidade dos recursos existentes:

   ```bash
   scripts/servidor/identidade.sh --adotar --confirmar
   ```

O arquivo `SERVIDOR_IDENTIDADE_ARQUIVO`, padrão `/etc/frequenciapp/identidade.json`, guarda a identidade adotada com modo 600. Ele não é sobrescrito automaticamente. Divergência de projeto, daemon, serviço ou montagem é recusada; a correção exige revisão manual do registro. O modo `scripts/servidor/identidade.sh --conferir` apenas compara o registro com os recursos atuais.

A trava deriva da chave da identidade. Operações do mesmo projeto são serializadas, inclusive backup, restauração, atualização, agenda e cron. Projetos independentes usam arquivos de trava diferentes e progridem em paralelo. `SERVIDOR_LOCK_DIR` deve pertencer ao operador e ter modo 0700. O descritor 9 pode ser herdado por um processo filho legítimo, e a revalidação confere se ele aponta para a trava do mesmo projeto. A trava é local ao host, não distribuída.

O executor Go valida o backup remoto conforme a política do par (`BACKUP_EXIGIR_REMOTO` e `BACKUP_VERIFICAR_REMOTO`) e registra a confirmação separada para cada conjunto. O ponteiro histórico `ultimo-backup.json` não autoriza sozinho uma restauração nem a promoção do banco.

## Referências

- [ADR-064](adr/064-auto-hospedagem-servidor.md)
- [ADR-071](adr/071-agendas-independentes-e-timeout.md)
- [Backup do servidor](backup-servidor.md)
- [Operação](operacao.md)
- [Ambiente](ambiente.md)
- [Segurança](seguranca.md)
- [Observabilidade](observabilidade.md)
- [Caddy: HTTPS automático](https://caddyserver.com/docs/automatic-https)
- [Caddy: opções globais](https://caddyserver.com/docs/caddyfile/options)
- [Nginx: imagem oficial](https://hub.docker.com/_/nginx)
- [Certbot: imagem oficial](https://hub.docker.com/r/certbot/certbot)
