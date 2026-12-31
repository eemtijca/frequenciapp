# Segurança

Detalhamento das decisões de segurança. O resumo para reportar falhas está em [SECURITY.md](../SECURITY.md).

## Autenticação

- Senhas com scrypt (N 16384, r 8, p 1, chave de 64 bytes, sal de 16 bytes por conta), comparação em tempo constante. Formato do hash versionado em texto, o que permite trocar parâmetros no futuro sem quebrar contas existentes.
- O administrador inicial é criado pelo comando `pnpm run criar-admin` com credenciais do `.env` (idempotente) ou, no Compose, pelo entrypoint na partida (modo `--somente-criar`, que preserva uma conta existente); as contas de coordenação nascem pelo comando `pnpm run criar-coordenacao` ou pela área de Gestão, sem cadastro público.
- Política de senha em toda criação e redefinição: mínimo de 8 caracteres com ao menos uma letra e um número, verificada também por regra pura testada em unidade.
- Contas desativadas não entram; a sessão de uma conta desativada é encerrada na primeira requisição seguinte. A entrada relê a conta e a credencial do diretor na transação serializável que grava a sessão, de modo que uma desativação ou revogação concorrente não deixa uma sessão nova válida.
- Tentativas de entrada limitadas por origem e por login, na janela dos parâmetros de acesso (padrão: 10, 30 e 15 minutos), contadas na tabela `tentativas_entrada` com um upsert atômico. A chave por origem não inclui o login: tentativas contra contas diferentes no mesmo dispositivo consomem o mesmo teto, e o teto por login vale entre dispositivos. O contador é limpo no sucesso das duas chaves e as chaves paradas há mais de um dia saem num expurgo ocasional. O dispositivo é o último endereço de `X-Forwarded-For`, o único escrito pelo proxy diante do aplicativo; os anteriores vêm do cliente e não contam. Sem proxy que escreva esse cabeçalho, o cliente pode variá-lo e só o limite por login vale, por isso o aplicativo não fica exposto diretamente na internet. Quando o login não existe, uma verificação descartável iguala o tempo de resposta e não revela contas. Os limites operacionais da planilha usam o mesmo armazenamento.
- O contador fica no banco e vale entre instâncias que compartilham o mesmo banco. A origem só é confiável quando todas as instâncias estão atrás do mesmo proxy, que substitui `X-Forwarded-For`. Com CDN, balanceador adicional, instâncias com bancos separados ou cabeçalho repassado sem substituição, o limite por origem pode reunir clientes distintos ou deixar de agregar tentativas; nesse cenário, o limite por login continua valendo.
- O diretor de turma entra pelo identificador (sem arroba, na mesma coluna do e-mail da equipe) e pela palavra-chave, gerada no servidor com cerca de 59 bits e guardada só como hash scrypt. O estado da palavra (vencida ou revogada) só é revelado depois de a palavra conferir. A sessão do diretor usa cookie de sessão, com validade no servidor limitada pelas horas dos parâmetros e pela validade da palavra.
- Desbloquear uma chamada salva ou liberar sábado letivo exige confirmação na interface, sem nova senha. Essa confirmação não substitui a sessão nem as capacidades exigidas pelas rotas de frequência; a revisão otimista continua protegendo o salvamento contra conflitos.
- O diretor só tem `verEstatisticasDasTurmas` e `alterarPropriaSenha`. Enquanto a troca da palavra-chave for obrigatória, a rota de estatísticas responde 403. A turma pedida é conferida contra os vínculos vigentes lidos do banco na própria requisição, o período é recortado ao vínculo e a resposta traz só agregados por aluno e por semana das categorias liberadas, sem observação, justificativa escrita ou dado de outra turma. Cada consulta fica na auditoria (`diretor.consultar`).

## Sessões

- Token aleatório de 32 bytes gerado no servidor; o navegador recebe apenas o valor assinado com HMAC-SHA256 derivado de `AUTH_SECRET` no cookie `frequenciapp_sessao`, comparado em tempo constante.
- O banco guarda o hash SHA-256 do token, nunca o token; roubo do banco não permite reusar sessões diretamente.
- Cookie HttpOnly, SameSite=Lax, path `/`, Secure em produção, exceto quando `PERMITIR_HTTP=true` libera a implantação sem TLS ([ambiente.md](ambiente.md)). Com a opção "Manter conectado neste dispositivo", a validade é de 30 dias com expiração registrada; sem ela, o cookie é de sessão (some ao fechar o navegador) e a validade no servidor é de 12 horas.
- Sessões vencidas são apagadas no primeiro uso detectado e podem ser purgadas em rotina (ver [operacao.md](operacao.md)).
- A sessão nova é gravada na transação serializável que relê a conta e a credencial; o cookie só é definido depois do commit. Falha de banco no logout responde 500 e não limpa o cookie, para não anunciar uma revogação que não aconteceu.
- Trocar a senha encerra as sessões dos outros dispositivos; o dispositivo corrente continua válido. A senha atual é conferida com até cinco tentativas em 15 minutos por conta, para uma sessão roubada não servir de oráculo.
- Redefinir a senha pela Gestão encerra todas as sessões e assinaturas de aviso da conta alvo, como a desativação, e serve de resposta a uma conta comprometida. A administração não redefine a própria senha pela Gestão: isso dispensaria a senha atual que a cópia completa, as chaves do BI e o modo completo voltam a pedir.
- A identidade de sessão carrega o papel, e as rotas exigem capacidades, não papéis (`exigirCapacidade`, com `exigirSessao` para a operação escolar e `exigirAdmin` para a gestão). A matriz de papel para capacidades fica em `src/domain/usuarios.ts` e recusa por padrão; ver [ADR-021](adr/021-acesso-de-leitura-dos-diretores-de-turma.md).

## CSRF

Camadas combinadas:

1. `src/proxy.ts` bloqueia mutações com `sec-fetch-site` diferente de same-origin/none e valida a origem quando o cabeçalho existe.
2. Toda rota mutante confere o cabeçalho `Origin` contra o host do pedido.
3. Cookie SameSite=Lax impede o envio em POST cross-site.

A combinação cobre navegadores modernos sem tokens por formulário.

## Cabeçalhos e CSP

- CSP por nonce em cada requisição, montada por URL em `src/infra/csp.ts`: scripts limitados ao próprio servidor com `strict-dynamic`; estilos externos com `'unsafe-inline'` para as posições dinâmicas dos componentes; `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`. Em produção, a única exceção é a documentação interativa, que recebe `'unsafe-eval'` para a validação do "Try it out" (ver [ADR-043](adr/043-documentacao-interativa-e-csp.md)). Ela não guarda no navegador as credenciais digitadas em Authorize.
- `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` sem câmera nem microfone e com geolocalização só para a própria origem, usada no botão Usar minha localização do mapa de locais de prova ([ADR-086](adr/086-mapa-openstreetmap-para-locais-de-prova.md)). O CSP libera imagens de `https://tile.openstreetmap.org` e nenhum outro destino externo de mapa; o aplicativo não envia coordenada a terceiros, e o navegador pede só os tiles da área exibida.
- Sem `X-Powered-By`. HSTS é adicionado no caminho self-hosted pelo `next.config.ts` apenas quando o tráfego é TLS (produção sem `PERMITIR_HTTP`); em plataforma gerenciada, o cabeçalho vem da plataforma. O CSP só inclui `upgrade-insecure-requests` quando a requisição chega por HTTPS.

Em desenvolvimento, a CSP abre `unsafe-eval` para as ferramentas do Next, o que não vale em produção, exceto na rota da documentação interativa (ADR-043).

## Papéis e isolamento

- Três papéis da equipe: `ADMIN` gerencia séries, turmas, aulas, alunos e contas; `COORDENACAO` registra a frequência e consulta o histórico e a grade do mês; `SECRETARIA` só consulta o Painel e, em Relatórios, a Grade e o Por aluno. Os três veem os dados escolares que essas telas mostram, que são o objeto do serviço; o diretor de turma tem cadastro e tela próprios.
- Capacidades: `operar` (chamada normal e parcial, confirmação manual da Seduc, saídas, relatórios e envio à planilha), `consultar` (leitura do Painel, da Grade e do Por aluno: frequências, acumulado, saídas, configurações e retrato da Grade, o registro de preparação do download da Grade, e a consulta das provas específicas), `administrar` (gestão, contas, catálogos, integrações e cópia de segurança), `alterarPropriaSenha` e `receberNotificacoes`. `ADMIN` tem todas as da equipe; `COORDENACAO`, `operar`, `consultar`, `alterarPropriaSenha` e `receberNotificacoes`; `SECRETARIA`, só `consultar` e `alterarPropriaSenha`. Um teste fixa que administrar implica operar e que operar implica consultar. Papel sem a capacidade recebe 403 mesmo com sessão válida; a página inicial abre o aplicativo completo com `operar`, o aplicativo reduzido (Painel e Relatórios, e Provas em leitura quando a área está ligada) só com `consultar`, e volta à entrada nos demais casos ([ADR-087](adr/087-perfil-secretaria-e-capacidade-consultar.md)). A lista de quem libera saídas e os destinatários dos avisos saem da capacidade, não de papéis fixos. Todo manipulador da API passa por uma guarda que devolve a recusa antes do restante do corpo, conferido em teste; as exceções públicas (entrada, saída, estado da sessão, saúde e documentação) e as de credencial própria (FrequenciBI por chave e agendas por Bearer) ficam listadas no próprio teste, que também recusa rotas fora de `route.ts`, manipuladores exportados de outra forma e server actions.
- Guardas intransponíveis: nunca remover o último administrador ativo, nunca rebaixar nem desativar a própria conta. A frequência é dado da escola: excluir uma conta preserva o histórico e anula a autoria.
- A guarda do último administrador roda dentro da transação serializável, junto da escrita, para duas alterações simultâneas não deixarem a escola sem acesso de configuração.
- A frequência é única por turma e dia, com revisão; a checagem de duplicata e de revisão acontece no banco, e o salvamento revalida alunos e aulas dentro da transação. A saída antecipada é única por aluno e dia, e o registro separado não altera a chamada. Os contratos de API testam os casos diretamente.

O gerador de horários exige administração ou coordenação liberada em `geradorParaCoordenacao`. O servidor verifica a condição nas rotas de planejamento e no preparo da exportação. Apenas a administração pode conferir e confirmar a publicação. Os nomes e a disponibilidade dos professores ficam fora da consulta de turmas. As operações `horario.planejar` e `horario.publicar` registram revisão, quantidades e, na publicação, início da vigência.

## Trilha de auditoria

Ações administrativas (criar, atualizar e excluir entidades escolares, gerenciar contas) e trocas de senha são registradas em `auditoria` na mesma transação da ação: quem, o quê e quando, sem nomes de alunos. Salvar frequência não gera linha na trilha: a própria frequência guarda revisão, autoria e momento da atualização. A trilha serve de insumo para apuração interna e políticas de retenção (ver [lgpd.md](lgpd.md)).

## Exportações

Grade, relação, horários semanais, PDF da Grade e cópia oferecem ZIP AES-256 com senha confirmada, gerado no navegador. A senha do ZIP não é transmitida nem persistida, e o app nunca baixa o formato original como alternativa automática a uma falha de criptografia. Nomes do ZIP são genéricos, sem turma ou aluno. O formato original permanece uma escolha explícita.

O relatório detalhado e a folha de frequência cobrem o período exibido até hoje e são desenhados no navegador a partir de um retrato JSON do servidor. O retrato lê turma, horários, alunos, frequências, faltas, aulas, justificativas e o resumo histórico em uma única transação `RepeatableRead`, com `SELECT now()` no mesmo `tx`; a transação é somente de leitura e não bloqueia gravadores. O servidor não desenha PDF, não devolve PDF em base64 e não recebe a senha do ZIP.

A cópia completa exige novamente a senha atual da administração por `POST /api/backup/exportar`, com CSRF, corpo estrito e até cinco tentativas em 15 minutos por conta. O antigo GET não exporta dados. CSV e PDF da Grade registram `download.preparar` com conta, tipo, formato e, no relatório, o hash do retrato, sem nomes de alunos, conteúdo ou senha; o registro acompanha a capacidade `consultar` e a relação de alunos continua restrita à administração. O registro indica preparação, não confirmação de salvamento pelo navegador. Detalhes em [downloads.md](downloads.md) e [ADR-031](adr/031-downloads-protegidos.md).

## Entrada e erros

- Corpo JSON validado por zod com limites de tamanho e comprimento; datas e meses conferidos contra o calendário real antes de tocar o banco.
- Mensagens de erro em português claro e acionável ao cliente (ADR-009); detalhes técnicos apenas no log do servidor.
- Falhas de banco não vazam SQL nem connection string: códigos Prisma viram frases como "Este registro está em uso por outros dados" e status adequado.
- Corpos acima de 200 kB em bytes são recusados com 413 antes do parse; hashes de senha com parâmetros fora de faixa são recusados sem executar o scrypt.

## Segredos

- `DATABASE_URL` e `AUTH_SECRET` são validados na partida; em produção, o valor de exemplo do `.env.example` é recusado; `DIRECT_URL` fica restrita ao Prisma CLI, às migrations e às operações administrativas.
- O runtime usa somente `DATABASE_URL`; opcionais de script são consumidos pelos comandos operacionais.
- `.env` fora do controle de versão; `.env.example` documenta sem valores.
- A integração OAuth com Google Planilhas guarda o token de atualização cifrado no banco, fora da cópia JSON. O segredo do cliente OAuth fica no servidor; a chave pública do Picker é restrita a sites e à API no projeto Cloud. As três finalidades usam somente OAuth e Sheets API.
- `FERIADOS_API_TOKEN` é opcional e fica somente no servidor. A sincronização envia o ano e, se configurados, a UF ou o código IBGE. Não envia alunos, frequências nem senhas, não segue redirecionamento e não registra o token. Repetir a gravação exige a senha do administrador e uma prova de dez minutos ligada à conta e ao ano.

## Integração com Google Planilhas

- Desligada por padrão. Na conexão OAuth de frequência, saídas ou chamadas parciais, o navegador abre o Google Picker com um token de acesso breve. O token de atualização fica cifrado no servidor com uma chave derivada de `AUTH_SECRET`, e as chamadas da Sheets API saem do servidor.
- OAuth usa estado assinado, PKCE, escopo `drive.file` e seleção explícita da planilha. Só a administração pode conectar a conta e escolher a planilha. A página `/privacidade` descreve esse escopo, o uso limitado aos arquivos escolhidos e a política de dados de usuário do Google, e abre sem sessão.
- Cada finalidade tem seleção e estrutura próprias. Frequência e saídas têm janela de modo completo; chamadas parciais têm atualização explícita na prévia de linhas criadas pela integração. O arquivo de chamadas parciais é distinto dos outros dois. Somente OAuth e Sheets API atendem as integrações; nenhuma configuração aceita URL arbitrária ou token de script. O simulador HTTP é carregado apenas no servidor de testes, com tokens sintéticos e destino limitado ao loopback.
- Destravar o modo completo e restaurar cópia exigem a senha do administrador, com limite de tentativas por usuário.
- O modo completo expira sozinho e só remove linha, coluna ou aba com marcador de Developer Metadata da integração. Nenhuma finalidade cria abas de backup.
- Fórmulas e células ocupadas encontradas na última leitura são preservadas e relatadas. A Sheets API não oferece escrita condicionada ao conteúdo anterior; uma edição manual feita entre leitura e gravação pode conflitar com o lote.
- Toda ação é auditada sem nomes de alunos: conexão, esquema, mapa, envios, destrave e restauração.
- A Chamada Parcial exige sessão com `operar`, validação de origem nas mutações e revisão vigente para corrigir, confirmar ou remover. Sua confirmação manual guarda data e nome da conta responsável, é limpa após correção e não dispara requisição à Seduc. O envio Google não altera essa confirmação; registros e histórico entram somente na cópia administrativa, sem credenciais.

## Auto-hospedagem

- A aplicação e o banco não publicam portas no host. Apenas Caddy ou Nginx expõe 80 e 443.
- O proxy repassa `X-Forwarded-For`, `X-Forwarded-Proto` e `X-Forwarded-Host`; a aplicação usa o último item do encaminhamento para o limite de tentativas por origem.
- Com CDN ou balanceador à frente, configurar proxies confiáveis no proxy de borda. Sem isso, o limite por origem pode enxergar o endereço do CDN.
- Os Caddyfiles público e interno redigem `code` e `state` da URI nos logs de acesso e de erro. Outro proxy, CDN ou balanceador à frente precisa da mesma redação ou do log de consulta desabilitado; sem isso, o retorno OAuth pode registrar os valores.
- O TLS pode usar ACME público ou CA interna. No modo interno, a raiz da CA precisa ser instalada nos dispositivos da escola para o PWA e o cookie Secure funcionarem.
- `PERMITIR_HTTP=false` é o padrão e deve ser mantido com TLS.
- O backup do banco é cifrado com GPG de chave pública ou age. A chave privada fica fora do servidor, com dois custodiantes.
- O `app.env` cifrado contém `AUTH_SECRET`, credenciais Google e senha do banco. O inventário de chaves está em [backup-servidor.md](backup-servidor.md).
- O arquivo `rclone.conf` fica com permissão 600 e não entra no Git.
- A conta de implantação no grupo `docker` tem privilégio equivalente a root. Usar conta dedicada, chave SSH e acesso restrito.
- `MIGRAR_NA_PARTIDA=false` não dispensa a migração: ela precisa ocorrer em Job ou etapa anterior à aplicação.

### Métricas Prometheus

- `/api/metricas` é uma rota interna. Sem `METRICAS_TOKEN`, responde 404; com token errado, 401; com o token válido, 200 com `text/plain; version=0.0.4; charset=utf-8` e `Cache-Control: no-store`. Falha de coleta responde 503 com corpo JSON curto. A borda pública responde 404 antes do proxy. A comparação usa `timingSafeEqual` e não depende de cabeçalhos de encaminhamento.
- O token tem de 32 a 200 caracteres, fica no `app.env` com modo 600 e não aparece no `prometheus.yml`, em labels, em logs ou em mensagens do instalador. O Prometheus o grava em `/tmp/metricas-token`, com permissão restrita.
- O Prometheus fica apenas na rede `interna`, sem portas publicadas e sem saída para a internet. A ponte `prometheus-ui` publica o painel somente em `127.0.0.1:${PROMETHEUS_PORTA:-9090}` e encaminha apenas para `prometheus:9090`. A ponte usa `interna` e `painel`, sem `publica`.
- A rede `publica` alcança o proxy e os exporters que precisam de saída, mas não o painel. A rede `interna` é a rede de confiança da coleta e do aplicativo, e nenhum outro serviço entra na rede `painel`.
- Caddy e Nginx respondem 404 para `/api/metricas` antes do proxy. O bloqueio público não depende do token.
- O painel não tem autenticação própria. O acesso fica restrito ao loopback, por console local ou túnel administrativo temporário. O Prometheus inicia sem lifecycle e sem admin API.
- Nenhum label recebe nome, matrícula, e-mail, identificador de aluno, identificador de turma, código de escola, SQL ou conteúdo de requisição. O label de rota vem do registro estático de `src/infra/metricas-rotas.ts`, o método vem do catálogo fixo e a fila publica apenas contagens por estado.
- O volume `prometheus_data` não entra no backup. O `app.env` cifrado pode conter o token e precisa do mesmo cuidado de um segredo.

O guia operacional está em [observabilidade.md](observabilidade.md).

## Superfície de dependências

Distribuição enxuta: framework, UI, Prisma 7 com adaptador pg, zod, Motion, dotenv para o CLI e BullMQ com ioredis apenas na fila opcional. O Redis fica na rede interna, sem porta pública, com senha e AOF. Ele não é fonte da verdade e não recebe dado de aluno. O service worker é código próprio, auditável em um arquivo.

## Chaves do FrequenciBI

O acesso ao BI é independente do cookie e exclusivamente de leitura. Chaves de 256 bits aparecem uma vez e somente o hash fica no banco. Todas as ações administrativas exigem senha e auditoria transacional. Escopos intersectam séries, turmas, período e bases, inclusive quando a URL pede um recorte maior. Uma lista vazia de séries ou turmas recusa também os catálogos (justificativas, liberadores e feriados). Revogação e rotação impedem novas leituras com o segredo antigo. Consulte a ADR-042 para limites compartilhados e contratos.

Distribua chaves apenas à equipe autorizada, com rótulo por pessoa ou dispositivo, escopo mínimo e validade quando aplicável. Ao desligamento ou perda de dispositivo, revogue a chave; em incidente abrangente, revogue todas. Dados já baixados e exportados não são apagados remotamente. O segredo não pode aparecer em links, logs, auditoria ou configuração exportada. A cópia escolar não exporta nem restaura chaves; após restauração, confira as chaves existentes e gere novas quando necessário.

A casca pública de `/bi` pode ser cacheada pelo service worker para reabertura offline; nenhuma sessão ou dado escolar é renderizado no HTML. GET `/api/bi` permanece fora de CacheStorage, com `no-store` e credenciais de sessão omitidas pelo cliente. Recusa de chave e mudança de escopo eliminam os retratos associados no dispositivo online. CSV neutraliza fórmulas e exportações pessoais exigem confirmação local. Importação de configurações é estrita e não aceita campos de segredo.

## Logs correlacionados opcionais

O fluxo pesquisável de logs da API registra somente identificador de requisição, método, rota estática, status, duração e diagnóstico de catálogo fechado, sem corpo, cabeçalhos sensíveis, IP, SQL ou stack. O `stdout` com stack traces não é coletado. A ativação, o isolamento de redes e a retenção estão em [logs-correlacionados.md](logs-correlacionados.md).
