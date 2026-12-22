# AGENTS.md

FrequenciApp: aplicativo de frequência escolar para a coordenação de uma escola brasileira. Um único processo Next.js 16 (App Router), PostgreSQL 17 com Prisma 7 e adaptador `pg`, autenticação própria com scrypt e service worker de PWA escrito à mão. Código, comentários, documentação, testes e commits são em português.

## Diretrizes do repositório

- Leia o `CONTRIBUTING.md`: ele reúne todas as diretrizes do repositório (ambiente, issues, etiquetas, branches, commits, pull requests, padrões de código, banco, formatação e testes).
- `tests/unidade/interface/texto-editorial.test.ts` varre código, documentação, configuração, scripts e os markdown da raiz (incluindo este arquivo). Ele reprova travessão, meia-risca, reticências tipográficas, aspas curvas, setas, entidades HTML de aspas, pronomes de segunda pessoa e plural escrito como o substantivo seguido de parênteses. Rode `pnpm exec vitest run tests/unidade/interface/texto-editorial.test.ts` depois de escrever texto de interface ou documentação.
- Todo arquivo próprio começa com um cabeçalho de uma a duas linhas em português descrevendo seu papel.
- Commits seguem Conventional Commits em português, no presente do indicativo (3ª pessoa), descrevendo o que a mudança faz: `fix(api): corrige ...`; evite o imperativo (`corrija`). Branches usam `tipo/descricao-curta`, inclusive as criadas por agentes de IA; a autoria assistida fica no rodapé `Assisted-by` do commit.
- TypeScript é estrito e ainda tem `noUncheckedIndexedAccess`; o ESLint reprova `any`, asserções não nulas e `console` fora de `warn`/`error` (`scripts/` e `docker/` são isentos). Nenhuma regra é desativada sem justificativa registrada em ADR.
- Nomes de domínio em português (`frequencias`, `faltas`, `turmas`), termos de infraestrutura em inglês (`prisma`, `middleware`). Artefatos de migração do Prisma mantêm os marcadores em inglês e nunca são editados à mão.

## Skills de manutenção

A skill `frequenciapp-backup-restauracao` orienta a CLI nova
`frequenciapp-manutencao` para backup, verificação e restauração em banco
scratch. A skill `frequenciapp-manutencao` e a referência de comandos orientam o plano
de atualização, o preparo da imagem candidata, a qualificação de migrações em
banco descartável, a aplicação manual e automática, a conciliação de estado
bloqueado e a recuperação vinculada à transação. A promoção manual do banco
restaurado ao banco vivo segue o runbook de
`manutencao/README.md#restaurar-em-produção-manual` e não é comando da CLI. O
executor Go é o caminho canônico de backup e atualização; a restauração
histórica de conjuntos anteriores ao executor está documentada como
procedimento manual em `docs/restauracao-legado.md`. A decisão vigente está na
[ADR-100](docs/adr/100-manutencao-minima-em-tres-modulos.md).
As skills não concedem privilégio; as guardas da CLI e as permissões do sistema
operacional continuam valendo sem elas.

## Padrões de código

- Rotas de API seguem o padrão de `src/infra/http.ts`: corpo envolvido por `executarRota`, guarda `exigirSessao` ou `exigirAdmin`, resposta por `json` sem cache e erros traduzidos por `src/infra/erros.ts`. Nenhuma rota expõe stack trace, SQL ou termo técnico; tudo vira frase curta em português.
- No cliente, use `pedir` de `src/lib/api-cliente.ts`, os avisos padrão de `src/lib/avisos.ts` e `useAcaoUnica` em ações de rede, para o toque duplo não duplicar chamadas. Reutilize os componentes de `src/components/ui` antes de criar outro ou adicionar dependência de interface.
- Arquivos de interface usam kebab-case em português com prefixo de papel (`vista-`, `aba-`, `dialogo-`, `seletor-`); o alias `@/*` aponta para `src/*`.
- O schema Prisma mantém nomes em português: modelos e enums em PascalCase com `@@map` para tabela em snake_case plural, campos camelCase com `@map` para coluna em snake_case, ids UUID com `gen_random_uuid()` e `criadoEm`/`atualizadoEm` em `Timestamptz`. Restrições e índices funcionais (por exemplo unicidade em `lower()`) vivem no SQL das migrações e são preservados.

## Comandos

Pré-requisitos: Node.js 22.12 ou superior e PostgreSQL 17 (ou Docker Compose). O CI e a imagem Docker usam Node 26. O bootstrap independente do instalador mantém o runtime Node 24.

- Gerenciador é pnpm, com `pnpm-lock.yaml` versionado; não use bun, yarn nem npm nos comandos.
- Ambiente local: `pnpm install --frozen-lockfile`; `cp .env.example .env` com `AUTH_SECRET` de 32 caracteres ou mais; `pnpm exec prisma migrate deploy`; depois `pnpm run criar-admin`, `pnpm run criar-coordenacao` e `pnpm run seed` com as variáveis `ADMIN_*`, `CONTA_*` e `SEED_*`. A semente simula um ano letivo com nove turmas e 35 a 50 alunos por turma; parâmetros e limpeza em `docs/ambiente.md`.
- Docker (recomendado): `docker compose up --build` sobe banco e aplicativo; as migrações rodam na partida. Comando administrativo dentro do contêiner: `docker compose exec app pnpm run criar-admin`.
- Ordem de verificação antes do pull request: `pnpm run format:check`, `pnpm run lint`, `pnpm run tsc`, `pnpm run test:unit`. `pnpm run format` corrige a formatação.
- `pnpm test` não é autossuficiente: depois da suíte de unidade ele roda os contratos de API, que exigem o aplicativo no ar (padrão `APP_URL=http://localhost:3000`), banco migrado, contas de teste e `DATABASE_URL` exportada para a limpeza da massa. O CI separa: o `qualidade.yml` roda apenas formatação, lint, tipos e unidade; o `testes.yml` sobe o Compose e roda API, ponta a ponta no Chromium e PWA.
- Contratos de API: crie o admin `direcao@escola.exemplo` / `DirecaoFrequencia2026` e a coordenação `demo@escola.exemplo` / `DemoFrequencia2026`, suba `pnpm run dev` e rode `DATABASE_URL=postgresql://frequencia:frequencia@localhost:5432/frequencia pnpm run test:api`. Passos exatos em `tests/README.md`.
- Ponta a ponta: rode na imagem oficial da Microsoft com o aplicativo no ar (`pnpm run test:e2e:docker`, ou `pnpm run test:e2e:docker:chromium`), conforme "Ferramentas externas". Alternativa no host: `pnpm exec playwright install --with-deps chromium webkit` e depois `pnpm run test:e2e`. Defina `E2E_BANCO_SINTETICO=true`, `DATABASE_URL` e `DIRECT_URL` idênticas e um host local (`localhost`, `127.0.0.1`, `::1` ou `db`); a suíte recusa outro destino antes de conectar. Roda em série (`workers: 1`) contra um banco compartilhado; o setup global cria as contas de teste e grava as sessões em `tests/ponta-a-ponta/.auth/`. Sobe `pnpm run dev` a menos que `PLAYWRIGHT_SKIP_WEBSERVER=1` com `TEST_BASE_URL`. Spec único: `pnpm exec playwright test tests/ponta-a-ponta/chamada/frequencia.spec.ts --project=chromium`.
- `pnpm run test:pwa` roda o próprio `pnpm run build && pnpm start`, porque o service worker precisa ser o de produção.
- Banco: `pnpm run db:migrate` em desenvolvimento, `pnpm run db:deploy` em produção. Nunca edite uma migração aplicada; crie uma nova com `pnpm exec prisma migrate dev --name ajuste`. O cliente Prisma em `generated/` fica fora do Git; `pnpm run db:generate` ou o `postinstall` o regenera.
- Etiquetas: `pnpm run etiquetas:sync` cria ou atualiza as etiquetas do GitHub conforme `.github/labels.json`.
- Ícones: o desenho mestre é `design/icone/mestre.svg` e os PNGs de `public/` saem dele por `pnpm run icones:gerar`; não edite os PNGs à mão. Ao trocar qualquer ícone, suba a `VERSAO` em `public/sw.js`.
- Capturas do README: `pnpm run capturas:readme` ou `pnpm run capturas:readme:docker`, com o aplicativo no ar e a semente aplicada. Os PNGs ficam em `docs/imagens/` e não são editados à mão; capturas locais vão para `docs/imagens/locais/`.
- Servidor auto-hospedado: `pnpm run servidor:validar` confere ShellCheck, sintaxe dos scripts, Compose, Caddy, Nginx e Prometheus. O guia está em `docs/auto-hospedagem.md`, a observabilidade em `docs/observabilidade.md` e o backup em `docs/backup-servidor.md`.
- Kubernetes: `helm lint infra/kubernetes/frequenciapp`, `helm template` e `kubeconform -strict` validam o chart. O guia está em `docs/kubernetes.md` e o chart em `infra/kubernetes/frequenciapp`.
- Manutenção: o executor Go fica em `manutencao/` e roda `go test ./...` dentro do módulo; os ensaios reais estão em `tests/servidor/manutencao/` e o workflow em `manutencao.yml`. O contrato de backup, atualização, conciliação e recuperação está em `manutencao/README.md` e nas skills de manutenção; o executor Go é o caminho canônico, e a restauração histórica manual está em `docs/restauracao-legado.md`.

## Ferramentas externas

- GitHub: opere issues, pull requests, execuções de workflow e releases pelo GitHub CLI (`gh`), não pela interface web. Antes de operar, confirme a sessão com `gh auth status` (ou `gh status`) e, se não houver conexão, rode `gh auth login`. Exemplos: `gh issue create`, `gh pr create`, `gh pr checks --watch`, `gh run watch` e `gh release create`. Nunca inclua segredos ou dados de alunos em comandos, títulos ou corpos.
- Playwright: rode a suíte de ponta a ponta na imagem oficial da Microsoft, sem instalar navegadores no host, com o aplicativo no ar. Use `pnpm run test:e2e:docker` (ou `pnpm run test:e2e:docker:chromium`) ou o comando direto `docker run --rm --ipc=host --network host -v "$PWD":/work -w /work -e HOME=/tmp -e PLAYWRIGHT_SKIP_WEBSERVER=1 -e TEST_BASE_URL=http://localhost:3000 mcr.microsoft.com/playwright:v1.65.1-noble npx playwright test --project=chromium` (a imagem não expõe um binário global; npx resolve o pacote embutido). O script `tests/playwright-container.sh` monta o repositório e aceita `PLAYWRIGHT_IMAGE`, `PLAYWRIGHT_DOCKER_NETWORK` e `PLAYWRIGHT_DOCKER_USER`. A instalação de navegadores no host (`pnpm exec playwright install --with-deps chromium webkit`) fica como alternativa.
- Floci: todo comando de AWS, Azure, GCP e Terraform usa os wrappers de `scripts/cloud/` e endpoints locais. Nunca use credencial ou endpoint real. O guia está em `docs/floci.md`. Para os ensaios de Terraform, use as versões pinadas de `infra/floci/compose.floci.yml`; o Floci Azure precisa de Container Apps real e o GCP validado é 0.9.0.

## Fluxo de issues e pull requests

- Aplique etiquetas em toda issue e todo pull request: uma de tipo e, fora do tipo `docs`, uma de área. Use `gh issue create --label "bug" --label "area: chamada"` e `gh pr edit <número> --add-label "area: planilhas"`. O catálogo fica em `.github/labels.json` e é sincronizado com `pnpm run etiquetas:sync`. Pull requests do Dependabot recebem `dependencies` e dispensam as demais.
- Faça apenas commits atômicos: uma mudança lógica completa por commit, sem trabalho em andamento nem correção de revisão. Use `git commit --fixup` durante o desenvolvimento e `git rebase -i --autosquash` antes de publicar.
- Durante a implementação, faça um commit ao final de cada conjunto de mudanças concluído, em vez de acumular tudo para o final. Se o conjunto for correção de um commit anterior, use `git commit --fixup` e limpe com `git rebase -i --autosquash` antes de publicar.
- Organize todos os commits do assunto em uma única branch e um único pull request. Abra o pull request somente quando estiver finalizado, com título em Conventional Commits, verificações locais, documentação e CHANGELOG prontos. Não use `gh pr create --fill`.
- Todo pull request precisa da aprovação de um mantenedor do `.github/CODEOWNERS` antes do merge; quem abriu pode mesclar depois da aprovação. Agentes não mesclam sem essa aprovação.
- Se o CI falhar ou surgir algo novo depois de aberto, converta para rascunho com `gh pr ready --undo`, faça os commits e só marque como pronto com `gh pr ready` quando tudo estiver verde.
- Nunca peça revisão com o pull request em rascunho nem abra pull request incompleto.
- Commits com geração relevante por IA levam o rodapé `Assisted-by: ferramenta:modelo`; a autoria e a responsabilidade são humanas.

## Arquitetura

- A dependência aponta para dentro: `src/domain` é puro (só módulos de domínio, compartilhado com componentes de cliente), `src/application` reúne os casos de uso (validação com zod, transações serializáveis), `src/infra` isola Prisma, autenticação, HTTP e tradução de erros, `src/app` e `src/components` são apresentação. As rotas em `src/app/api/**` são adaptadores finos.
- O aplicativo inteiro vive em `/`. `src/app/page.tsx` resolve a sessão e pré-busca o escopo; `src/components/aplicacao.tsx` troca as visões localmente (Painel, Chamada, Saídas, Relatórios, Alunos, Gestão). Não crie navegação de página por visão.
- O bloqueio de CSRF e o CSP por nonce ficam em `src/proxy.ts` (o Next 16 renomeou middleware para proxy), não em um `middleware.ts`. Os cabeçalhos de segurança vêm do `next.config.ts`. Verificação de saúde: `/api/saude`.
- O ambiente é validado na partida em `src/infra/ambiente.ts`. O runtime usa apenas `DATABASE_URL`; `DIRECT_URL` é a conexão de sessão do Prisma CLI, das migrações e dos scripts administrativos. `TZ_APP` (padrão `America/Fortaleza`) resolve o dia corrente; datas civis trafegam como `YYYY-MM-DD` e são gravadas como `date` ao meio-dia UTC.
- A frequência guarda apenas as faltas, com presença implícita: uma linha em `frequencias` por turma e dia, com revisão otimista. O salvamento roda em transação serializável e conflito de revisão responde 409 com a versão vigente, nunca sobrescreve.

## Armadilhas

- A validação local de formatação, lint, tipos, unidade, API, E2E e PWA roda em contêiner Linux com worktree de terminações LF. O checkout Windows com CRLF reprova `format:check` e os testes de symlink por motivo de ambiente, não por regressão.
- O estágio `execucao` do Dockerfile usa as dependências de produção do pnpm, que cobrem o migrador e os scripts administrativos fora da árvore do standalone. Dependência nova usada por esses scripts precisa ser declarada em `dependencies`.
- Ao adicionar variável de ambiente, atualize o `.env.example`, o `compose.yml` e espelhe no `compose.ci.yml` e nos blocos `env:` dos workflows quando fizer sentido.
- A produção fica na VPS. O antigo caminho Vercel foi retirado do repositório; não reative workflows ou credenciais daquele caminho. Na auto-hospedagem, o entrypoint do contêiner aplica na partida (`docker/app/migrar.mjs`, com trava consultiva e conferência de checksum) e a CLI `frequenciapp-manutencao` exige backup verificado antes de atualizar.
- Ao mudar assets pré-cacheados (`offline.html`, ícones ou `manifest.webmanifest`), suba a `VERSAO` em `public/sw.js`; sem isso o cache antigo continua servindo o conteúdo.
- Nenhum teste usa dados reais. As suítes criam e limpam a própria massa: prefixo `QA` na suíte de API e `E2E` no Playwright. Dados reais de alunos nunca entram no Git nem em issue.
- As chamadas usam OAuth e Sheets API; o índice separado usa a Google Docs API com o mesmo escopo drive.file (ADR-063). Os testes de API e navegador simulam respostas HTTP do Google com `tests/helpers/google-falso.ts`; o redirecionamento de transporte é carregado somente pelo servidor de testes. `public/sw.js` é o service worker de verdade, coberto por `pnpm run test:pwa`.
- O `apporiginal.html` na raiz é uma referência local do aplicativo original, ignorada pelo Git. Não faz parte do entregável; não faça commit, formatação nem porte cego dele.
- Os arquivos de servidor ficam em `infra/servidor` e `scripts/servidor`; as sobreposições são `compose.servidor*.yml`. No modo padrão `container`, apenas Caddy ou Nginx expõe 80 e 443; o app não publica porta no host. No modo explícito `sistema`, o Compose publica apenas a porta do app em `127.0.0.1`, e o proxy do host atende as portas públicas. O banco nunca publica porta, e a ponte do painel do Prometheus usa 9090 somente no loopback. O backup usa GPG ou age e exige a chave privada fora do servidor; nunca coloque chaves, `rclone.conf` ou `app.env` no Git.
- `/api/metricas` é a rota interna da coleta Prometheus: exige `METRICAS_TOKEN`, responde 404 sem o token e 401 com token errado, e Caddy e Nginx respondem 404 antes do proxy. Nenhum label recebe nome, matrícula, identificador de aluno, turma ou escola. O painel do Prometheus escuta apenas no loopback; não publicar 9090 no firewall, no proxy ou na CDN.
- O `.gitignore` libera apenas `infra/servidor/Caddyfile`; o `Caddyfile` da raiz continua ignorado. Certificados internos do Nginx ficam em `infra/servidor/nginx/certificados/` e não são versionados.
- O chart Helm não instala PostgreSQL nem controlador de Ingress. O initContainer executa a migração e o contêiner principal usa `MIGRAR_NA_PARTIDA=false`. O CronJob de backup das planilhas exige `backup.filesSecret` com `rclone.conf` e os Secrets das planilhas; o backup do banco é operado fora do chart.
- Referência profunda: o índice `docs/README.md` aponta arquitetura, banco, api, interface, testes, segurança e operação; as decisões estão em `docs/adr/`, e a integração com a planilha tem `docs/planilha.md`. Atualize a documentação correspondente e os testes quando o comportamento mudar.
