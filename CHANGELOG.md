# Changelog

Todas as mudanças relevantes deste projeto são registradas neste arquivo.

O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o projeto adota [Versionamento Semântico](https://semver.org/lang/pt-BR/).

Enquanto a primeira versão pública não é lançada, a versão do projeto permanece fixada em `0.1.0`. A primeira release será a `v1.0.0`.

## [Não publicado]

### Adicionado

- A atualização noturna ganha a política `automacao` (`manual`, `preparo` ou `completa`, padrão `manual` em par antigo) no `manutencao.json`, com semente `ATUALIZAR_AUTOMACAO` em `ops.env` e flag `--automacao` no instalador, inclusive com `--somente-config`. Em `preparo` e `completa`, `atualizar automatico` faz um `fetch` único com timeout após as verificações locais e de backup e prepara a candidata; em `completa` com `permitirMigracoes`, qualifica em banco descartável, grava `aguardando_aplicacao` e aplica na invocação seguinte após revalidar plano, configuração e evidência. O instalador agenda a segunda chamada cerca de 40 minutos depois e a remove fora de `completa`. A inspeção de imagem passa a ler o JSON bruto e tolera `Config` e `Labels` ausentes, corrigindo o ensaio da imagem PostgreSQL 17 fixada. A decisão está na [ADR-112](docs/adr/112-automacao-da-atualizacao-noturna.md).

- Logs correlacionados opcionais da API com `X-Request-ID`, Grafana Alloy, Loki e Grafana Explore, por perfil Compose desligado por padrão. Caddy e Nginx normalizam rotas antes de gravar, a aplicação valida o identificador e os eventos mínimos não carregam corpos, cabeçalhos sensíveis, IPs, SQL ou stack traces. Inclui retenção configurável de sete dias, limites de ingestão, rotação das fontes, diagnóstico de descarte e roteiro de ativação, proxy externo e reversão. O volume da aplicação nasce gravável pelo usuário `node` e o Nginx usa IP fixo do Alloy para iniciar e recarregar mesmo com o coletor parado. A decisão está na [ADR-115](docs/adr/115-logs-correlacionados-com-grafana-loki-alloy.md).

- A folha de frequência do modo Mês segue o modelo mensal da escola, só com os dias de chamada, e pode ser baixada de uma turma ou de todas, em um ZIP. Inclui quem foi desativado depois de estar em alguma chamada do mês, avisa dia letivo sem chamada e pede confirmação para mês aberto. A decisão está na [ADR-109](docs/adr/109-folha-mensal-sob-demanda.md).

- No celular, cada aparelho pode trocar a barra inferior pelo menu lateral do computador, em Navegação, no menu da conta. A barra inferior continua como padrão. A decisão está na [ADR-116](docs/adr/116-menu-lateral-opcional-no-celular.md).

- O menu da conta ganha Tamanho do conteúdo, com quatro escalas e preferência guardada no navegador, e reúne também tema e animações. No celular ele abre como janela. Em Minhas turmas, essas opções ficam no menu Aparência.

- O [Gerador de horários](docs/operacao.md#gerador-de-horários) em Mais distribui as aulas por turma e professor, respeita disponibilidades e cargas, aceita aulas fixas e exporta a grade. A administração pode liberar o rascunho à coordenação e publicar com data de início, preservando o histórico da Chamada. A decisão está na [ADR-110](docs/adr/110-gerador-de-horarios.md).
- O gerador [importa a disponibilidade dos professores](docs/operacao.md#importar-disponibilidade-pelo-google-forms) pela planilha de um único Google Forms. A equipe confere as respostas por e-mail e escolhe quais bloqueios aplicar ao rascunho.

- A administração pode escolher e ordenar até 4 botões da barra inferior móvel para cada classe da equipe (Administração, Coordenação e Secretaria) em Gestão, Configurações, Escola, Geral, seção Barra inferior. O botão Mais permanece fixo ao final, e telas diárias retiradas da barra ficam acessíveis no grupo Diário da folha Mais. A decisão está na [ADR-107](docs/adr/107-barra-inferior-configuravel.md).

- A Gestão passa a definir, em Calendário letivo, o primeiro e o último dia letivo de cada ano. Fora do período não há chamada nova, regular ou parcial; correções do que já foi salvo continuam. A decisão está na [ADR-108](docs/adr/108-periodo-letivo.md).

- A Grade passa a oferecer a folha de frequência em A4 paisagem, com o brasão da escola, uma marca por dia e o mesmo retrato do relatório detalhado. O relatório em A4 retrato permanece. A decisão está na [ADR-105](docs/adr/105-folha-de-frequencia-paisagem.md).

- O servidor oferece `PROXY_MODO=sistema` para Caddy ou Nginx gerenciado pelo host. A camada Compose publica apenas o app em loopback, não publica o banco e preserva o modo `container` como padrão. A sonda HTTPS e a coleta de métricas distinguem os dois modos.
- O perfil `simples` pode iniciar com cron final explícito: publica o primeiro par Go, confere o conjunto gerado e só então publica a agenda. `executor` e `agendador` também aceitam um alvo de adoção explícito, com caminhos por projeto, sem reinstalar a pilha. A montagem de backup dedicada pode ser vinculada a um UUID e conferida a cada produção. Sem adoção explícita, os perfis e o cron de transição são mantidos.

- O instalador ganha o comando `executor` (alias `manutencao`) para gerar o `manutencao.json`, compilar a revisão conferida com a imagem Go pinada por digest e publicar binário e configuração como par versionado atrás da referência atômica `atual`. O comando valida o alvo do backup e preserva versões anteriores. `--somente-config` reaproveita o binário. Publicar o par não altera a aplicação, o banco nem a agenda. O cron padrão continua com o produtor legado; `par-ativo` é restrito ao laboratório e não agenda atualizações. O estágio `final`, aceito somente com um par que oferece `atualizar automatico`, inclui a linha de atualização automática no horário de `ATUALIZAR_HORARIO`, ainda desligada pela configuração até o corte.

- O módulo `manutencao/` entrega a CLI `frequenciapp-manutencao` com `situacao`, `backup`, `verificar`, `confirmar-remoto`, `restaurar`, `atualizar plano`, `atualizar preparar`, `atualizar qualificar`, `atualizar aplicar`, `atualizar automatico`, `atualizar conciliar`, `validar-config` e `versao`. O backup usa dump cifrado em streaming, manifesto imutável, confirmação remota separada e restauração apenas em banco scratch; sob bloqueio, `backup --recuperacao` e `restaurar --recuperacao` exigem a transação, escritores drenados e anexam eventos sem apagar o journal. O plano resolve os canais `release` e `main` sem escrita, compara a ancestralidade com a ponta remota, observa pendência sem trava, confere o histórico vivo, usa o serviço efetivo da aplicação definido por `SERVIDOR_SERVICO_APP`, o serviço efetivo de backup definido por `SERVIDOR_SERVICO_BACKUP_PLANILHAS`, a precedência de `DATABASE_SCHEMA` e a consulta estrita do schema da URL; o preparo materializa as imagens exatas do app e do backup, inclusive em checkout raso, com as consultas e escritas Git sob a conta operacional do checkout, recusadas também na descoberta se a autoridade não for confirmável ou a origem não for acessível a essa conta. A qualificação ensaia o intervalo de migrações em PostgreSQL 17 descartável com prontidão TCP, `--pull=never` nas imagens do migrador, limpeza por rótulo e evidência vinculada ao ledger vivo. A aplicação manual cria backup verificado, grava journal durável antes da troca, usa tarefa avulsa de migração destacada com `--restart no`, sobe com `--no-build --pull never`, confere imagem, saúde, worker esperado e ledger, faz rollback somente com prova de não-início e bloqueia com `estado_incerto` depois de iniciar o candidato; o automático respeita `habilitada`, autorização, qualificação, manutenção desatualizada e bloqueio, e a conciliação só libera com quiescência e classificação comprovadas, inclusive o desfecho `recuperada`. A referência persistente de `APP_IMAGEM` e `APP_IMAGEM_BACKUP` é atualizada nos env-files e no `estado.json` do lançador. O produtor agendado em produção continua no caminho legado até o corte único.

- A compatibilidade de leitura do backup separa `legado` e `go` em um arquivo protegido, com prova de recibos e sem fallback. Atualizador e controlador legados mantêm as recusas de Go. A instalação limpa com cron final usa a CLI Go para produzir e conferir o primeiro conjunto; o cron de transição continua usando o produtor legado.
- Download, restauração, Dropbox e retenção remota recusam o formato `go` até os PRs 08/09/11; o instalador não recria o agendador de backup legado quando o formato configurado é `go`. O pin guarda o conjunto e o hash do recibo validados e é conferido contra os artefatos declarados; o marcador de formato é entregue à conta de serviço. Consumidores legados recusam Go antes de executar a CLI, e a prova Go desce para o dono do binário. Controlador e recuperação de migrações recusam Go até comprovar identidade, destino e origem física.

- Pacote Compose opcional para OSRM e Nominatim privados, com importação de extrato local e configuração explícita no FrequenciApp.

- A fila de processamento ganha Redis com BullMQ, um worker dedicado, a tabela `trabalhos` e o overlay `compose.fila.yml`. A fila FIFO de planilhas mantém a tabela, a ordem, a reserva e a conferência; o PostgreSQL continua sendo a fonte da verdade. A Vercel e os previews permanecem no caminho PostgreSQL mais cron.

### Alterado

- O ícone do aplicativo passa a ser o quadro de lista com marca de verificação, em branco sobre o verde #008241. O traçado escolhido fica em `design/icone/mestre.svg` e no favicon `src/app/icon.svg`; os PNGs `any`, `maskable` e o ícone do iOS saem de `pnpm run icones:gerar`, e os `maskable` reduzem o desenho para caber no círculo seguro do Android. O tema e as demais cores da interface não mudam. A versão do service worker sobe para renovar o cache.
- A Chamada mostra mais alunos por tela: turma e data dividem uma linha e a lista vem logo abaixo, sem o passo Iniciar, sem setas de dia e sem o cartão de resumo. A confirmação lista quem está com falta e a justificativa, e depois de salvar um botão leva à próxima turma sem chamada. Tocar de novo no nome abre a justificativa; só o P desfaz a falta. A decisão está na [ADR-114](docs/adr/114-telas-com-menos-passos.md).
- O Painel abre a próxima turma sem chamada com um toque e mostra a semana em dois modos: um dia, com a situação de cada turma, ou uma tabela de turmas por dias, inclusive na semana em andamento. O carrossel e as roscas do dia saem, e a infrequência por período fica recolhida no fim da tela.
- Na Grade, o botão Exportar reúne a folha mensal, o relatório, o CSV e o envio à planilha em uma janela, cada saída com nome e descrição. Tocar em um aluno abre uma janela com as faltas do período, e dia sem aula e sem chamada deixa de ocupar coluna.
- Por aluno mostra uma turma por vez e abre, para cada aluno, um calendário do mês com as marcas, as faltas, as saídas e o acumulado. O botão Emitir relatório, que só avisava que a função viria depois, sai.
- Botões, campos e seletores têm forma de pílula, com duas alturas e uma sombra curta nos botões e seletores. A barra do topo mostra o nome da tela, e as janelas abrem junto à borda inferior no celular. As fontes, as cores e os ícones não mudam. A decisão está na [ADR-113](docs/adr/113-forma-dos-controles-e-barra-do-topo.md).
- A Chamada e as Configurações usam a mesma barra de salvar, encostada na navegação inferior no celular, e os avisos aparecem acima dela.
- A lista da Chamada numera os alunos. A marcação fica só com P e F: tocar na F marca a falta e mostra o campo opcional de justificativa, e a F fica azul quando há motivo. O Resumo reúne os filtros Todos, Faltas, Justificadas e Presentes, e a lista deixa de repetir o nome da turma e a contagem de alunos.
- A turma da Chamada é escolhida em uma janela, com as turmas agrupadas por série, nome completo e situação escrita, para qualquer quantidade de séries e de turmas.
- A folha Mais do celular oferece os layouts Lista e Grade, com 2 ou 3 colunas na grade e preferência guardada no aparelho. O padrão é a lista; na grade, os cartões têm contorno, largura igual e colunas alinhadas entre as seções. Cada item mostra ícone, título e subtítulo, Gestão reúne só os cadastros e as Configurações ganham uma seção por categoria.
- Os ícones da navegação deixam de se repetir e passam a ser os mesmos no menu lateral e na folha Mais.
- A lista de alunos da prova usa o desenho da Chamada: cartão com cabeçalho, linhas numeradas na ordem completa, nome em caixa alta, P discreto para presente e F vermelho para ausência. A busca e o filtro de local conservam o número da lista completa.

- A área de Provas fica oculta na navegação até a administração ligar Provas na navegação em Gestão, Configurações, Escola, Geral, Recursos da escola. As provas, os locais, a frequência, a rota e as permissões permanecem. A decisão está na [ADR-106](docs/adr/106-provas-na-navegacao.md).

- Painel, Chamada, Chamada Parcial, Entrada, Configurações e menus da conta usam a mesma escala visual nos dois temas. A navegação móvel permanece disponível abaixo de 1024 px.
- Nos diálogos de Notificações e de download, a falha aparece só no alerta dentro do próprio diálogo, sem repetir o mesmo erro num aviso flutuante.
- Diálogos modais usam a camada nativa do navegador. Seletores e avisos acompanham o diálogo ativo sem prender a rolagem da página nem remontar a fila de toasts.
- Novo sistema de design visual em todas as telas: tokens forest sobre superfícies tonais claras e escuras, tipografia Wix Madefor Display, Instrument Sans e Red Hat Mono e ícones Material Symbols em toda a interface, com remoção de `@mui/icons-material`.
- Navegação refeita: menu lateral no desktop agrupado em Diário, Acadêmico, Análise e Gestão; no celular, barra inferior adaptativa por papel e folha Mais dinâmica substituindo a gaveta lateral, com destinos de Relatórios, Gestão e Configurações achatados, contexto por papel, configuração, dia, rascunhos e conexão, foco contido e retorno ao botão Mais. No celular, o cabeçalho mantém Atualizar tela e Notificações, e o Tema passa ao menu da conta, sem repetir essas ações na folha.
- Avisos globais em React-Toastify com o visual do novo sistema, mantendo fila, durações, escopo por sessão e a ação de tentar novamente; o alerta embutido de tela continua no Material UI.
- A Entrada usa o logotipo oficial do aplicativo. Na Chamada, o Resumo da semana acompanha a largura da lista diária.
- Na consulta diária de Horários, as faixas de Intervalo e Almoço chegam às bordas do cartão.
- Em Gestão, Alunos, Novo aluno ocupa toda a largura no celular, com os outros quatro comandos em duas colunas.
- As tabelas de Gestão, a grade semanal editável de Horários e a Chamada Parcial agrupam ações múltiplas por linha no botão de três pontos. Ações únicas continuam diretas e as confirmações permanecem.
- Galeria de imagens removida do repositório: permanecem versionadas apenas as quatro capturas exibidas no README, regeneradas no novo visual.
- A limpeza do legado conclui a retirada após a Fase H e o ensaio supervisionado do gate D21: o instalador usa somente o perfil `simples`, o cron final é o padrão sem exigir `--estagio-cron final`, `par-ativo` fica restrito ao laboratório e `--nao-iniciar`/`--pular-saude` continuam recusados na instalação limpa final, mas são aceitos em reaplicação e retomada com estado instalado. O estado aceita e descarta o campo legado `controlador`, o agendador protege a substituição segura de cron legado por produtor ainda armado e a etapa `backup-inicial` publica o par Go e preenche o estado do primeiro backup.
- O ensaio supervisionado do gate D21 foi concluído com êxito. A restauração de conjuntos históricos anteriores ao executor Go passa a ser um procedimento manual com `age` ou `gpg`, `pg_restore -l` e banco PostgreSQL 17 descartável, documentado em `docs/restauracao-legado.md`.
- A imagem de backup das planilhas deixa de instalar PostgreSQL client, GnuPG e age e de definir `BACKUP_MODO=url`; passa a usar a imagem-base, rclone e `backup-planilhas/interno.sh`. A imagem de testes do instalador deixa de baixar o rclone legado e o verificador de `root_namespace`.
- O guia de backup do servidor fica curto e aponta para o contrato do módulo `manutencao` e para o runbook manual de promoção do banco restaurado; a decisão da manutenção mínima em três módulos fica registrada na [ADR-100](docs/adr/100-manutencao-minima-em-tres-modulos.md), substituindo as ADRs 092 a 097.

- O roteiro de promoção vincula a operação ao mesmo par e confere isolamento do banco, partida sem escrita e conciliação antes da liberação. A restauração legada tem guia próprio, e o diagnóstico do alerta distingue falha de publicação da métrica de falha de backup.

- A skill de backup e restauração orienta a CLI nova, e a skill de manutenção e a referência de comandos passam a orientar o plano, o preparo, a qualificação, a aplicação manual e automática, a conciliação e a recuperação vinculada à transação. O ensaio de integração do módulo sobe PostgreSQL 17, exercita `rclone` local e cobre backup, verificação, corrupção detectada, restauração local e remota, confirmação explícita, trava ocupada e interrupção do `pg_dump` em voo.

- O instalador agenda somente em cron: a etapa `agendador` gera o cron de transição (`/etc/cron.d/frequenciapp`) apenas com executáveis já existentes (agenda, backup legado do banco, planilhas e certificado), sem linha de atualização automática e sem binário novo. A opção `--agendador` foi removida e passou a erro de uso com instrução em português; os templates systemd e a compilação do notificador Go foram deletados, e a reaplicação recusa unidades antigas conhecidas sem removê-las. A troca de canal e a atualização delegada não migram mais a unidade de falha do systemd. O diagnóstico distingue agendamento ausente de inventário ou atividade inconclusivos.

- A retomada da reconfiguração do cron recusa uma agenda de backup incompatível com o formato vigente e preserva a intenção para revisão administrativa. As sondas do cron Go usam o cliente de sistema com ambiente mínimo, sem mudar a recarga do cron legado.

- A agenda periódica em Go passa a ter módulo próprio em `agenda/`, fora do módulo de manutenção Compose. A imagem, o comando e o comportamento não mudam. O transporte HTTP é copiado temporariamente para o módulo novo e a cópia antiga permanece para o notificador de falhas até a remoção do agendamento systemd.

- O backup externo das planilhas passa a ter módulo próprio em `backup-planilhas/`, com o pacote, a rotina de transporte, o entrypoint do contêiner e o adaptador de CI reunidos por responsabilidade. O formato do pacote, os destinos, a retenção local e o comportamento não mudam. A imagem de backup passa a copiar os scripts do módulo pelo contexto da raiz do repositório, sem depender dos scripts carregados pela imagem do aplicativo.

- A imagem passa a executar a agenda periódica em Go. Compose e Helm mantêm a entrada anterior para aceitar imagens das duas versões durante a atualização e o retorno. Na imagem nova, essa entrada só delega ao binário Go, sem fallback.

- **Rede do cliente Go da agenda:** não usa proxy implícito. `NODE_EXTRA_CA_CERTS`, quando definido no ambiente do serviço, é acrescentado às raízes do sistema; a CA do sistema continua valendo.

- A gaveta da administração deixa de mostrar Alunos, que já existe como cadastro dentro de Gestão; a coordenação mantém a consulta. Um link antigo com `visao=alunos` aberto pela administração leva ao cadastro de Alunos na Gestão.

- Abrir Gestão, Relatórios ou Configurações e voltar de nível atualiza apenas a gaveta. Ao escolher outro destino, a gaveta móvel fecha sem esperar, a de desktop continua operável e o esqueleto aparece imediatamente no conteúdo enquanto a nova visão é preparada.
- A entrada exibe esqueleto da navegação e do conteúdo assim que o formulário válido é enviado. Se não for possível confirmar o encerramento, um diálogo oferece nova consulta; o painel e o rascunho só voltam se a mesma sessão continuar válida.
- As telas mantêm apenas os indicadores visuais durante o carregamento. As descrições continuam disponíveis a leitores de tela, e o esqueleto da entrada não tem divisor horizontal entre as duas regiões no celular.
- A Chamada pede a confirmação histórica antes de gravar quando a composição não pode ser comprovada. Cancelar preserva o rascunho e o motivo é opcional, sem dispensar a auditoria. A primeira gravação histórica é recusada se a lista da turma tiver mudado desde a revisão.
- A revisão da Chamada mantém Continuar revisando em uma linha e usa Salvar como ação principal. Em Horários, a faixa de Almoço encosta na borda quando fecha o cartão e não tem folga extra quando abre a Tarde. O aviso Serviço indisponível alinha a nuvem ao título.

- A página sem conexão e o erro global mantêm alvo de 48 px e foco sólido de 2 px, com 3 px na cor de destaque do sistema em cores forçadas. O esqueleto de carregamento reserva a gaveta a partir de 1024 px, junto com o shell. O contrato do tema registra o foco sólido e o que foi reaproveitado dos ADRs 061 e 062, sem recuperar o CSS antigo.

- FrequenciBI nomeia os comandos de mostrar e ocultar a chave de acesso, recolhe os filtros da Visão geral no celular e alinha Meta ou limiar aos campos do editor.

- Minhas turmas compacta a barra e os indicadores no celular, distingue filtros e limite com contraste, separa barras de alunos com nomes semelhantes e mantém os valores da tabela alcançáveis por teclado. A troca de turma ou mês aguarda o resultado dos novos filtros. A legenda da tabela permanece legível durante a rolagem horizontal.

- Em Relatórios, Saídas e Entradas reúne os grupos de período e agrupamento quando há espaço, mantém seus alvos de 48 px e compacta a faixa de filtros e totais para mostrar os registros mais cedo.

- A Grade quebra nomes longos sem retirar a coluna fixa.

- O Resumo de Relatórios reúne mês, série e turma, aproxima os indicadores dos filtros e amplia a área de evolução em painéis largos. Os dados diários e os controles do ranking ganham alvos maiores, sem mudar cálculos, critérios ou ordenação.

- A interface migra para Material UI 9.6 com tema em variáveis CSS, componentes compartilhados e gráficos MUI X; o FrequenciBI mantém Recharts como exceção documentada. Tailwind, Radix, Lucide, Sonner, next-themes e Motion foram removidos. A galeria de validação fica fora do Git; somente as quatro capturas oficiais do README são versionadas.

- Abas selecionadas têm contorno distinto do foco, seletores de data e hora seguem a borda dos campos de texto, e o FrequenciBI mostra datas e dicas em português.

- Gestão e Configurações usam a folha Mais no celular e o menu lateral a partir de 1024 px. Escolher um destino final fecha a folha e leva o foco à tela; dispensá-la devolve o foco ao gatilho. A preferência Animações da interface fica no menu da conta e é lembrada no navegador.

- A Chamada Parcial reúne turma e data em um painel e integra a busca e o filtro de situação à lista de alunos. Os controles se empilham quando há pouco espaço.

- As massas dos testes de chamada alinham o cadastro das turmas e dos alunos ao dia de referência, evitando conflitos históricos artificiais no domingo. Uma regressão usa domingo fixo na geração da massa e salva o sábado pela API real, sem alterar o relógio do aplicativo nem dispensar a confirmação histórica quando necessária.

- As massas próprias de Chamada Parcial e Seduc seguem o dia de referência e preservam os alunos inativos e desistentes com situação temporal explícita. Os cenários de saída preparam chamada com participantes e retrato de aulas pela API, sem substituir referência comprovada por confirmação de histórico desconhecido. Os testes de remoção de saídas passam a criar os próprios registros e independem da ordem de execução.

- O instalador transmite ao cron do controlador o fuso realmente observado, sem fabricar confirmação a partir da escolha. A derivação inicial reconhece o alias usual de `/var/lock` para `/run/lock`, antes do produtor, sem remapear autoridades já configuradas. A ajuda local de `backup-banco` dispensa transporte e intenção, mantendo as guardas de perfil e das operações normais.

- O CI do instalador prepara uma única receita de ferramentas para unidade e regressões administrativas, com jq e rclones compatível e legado fixados por SHA-256, GnuPG real e o validador compartilhado do banco. Os runtimes permanecem sem rede ou socket, com capacidades administrativas fechadas e temporários dimensionados para o perfil completo.

- A adoção do controlador conserva também as raízes administrativas existentes de estado e backups, mantendo acessíveis o primeiro conjunto, o catálogo, o recibo e o ponteiro sem copiar ou apagar artefatos. Testes isolados usam produtor e consumidor reais com GPG e jq, mas I/O Docker e Dropbox sintético; não atestam restauração PostgreSQL.

- O perfil Dropbox consulta a capacidade `root_namespace` no rclone efetivamente selecionado antes da ativação, nas retomadas e antes de criar intenção operacional no controlador. Transporte incompatível é recusado com diagnóstico, sem upload, novo dump ou fallback de perfil.

- A adoção inicial do controlador conserva a raiz protegida de travas já existente. Processos anteriores e a entrada estável continuam disputando o mesmo caminho e inode, sem recriar o arquivo da trava. Raiz com proprietário não administrativo ou com link é recusada.

- Os perfis do instalador com controlador mantêm propriedade administrativa em root, sem conceder grupo Docker ao operador separado. O ambiente do host deixa as conexões Compose vazias e o JSON efetivo conserva os campos obrigatórios para retomada. As guardas de adoção contra conexões paralelas permanecem ativas.

- O executor dos testes administrativos fixa a execução sem shell, mesmo quando o chamador solicita essa opção. Uma regressão com processos reais confere nomes de arquivo com espaços e metacaracteres, sem executar comandos embutidos nem remover arquivos vizinhos.

- A inicialização auto-hospedada valida `app.env` e `ops.env` antes de qualquer `source`, recusando substituição de comando, crase, ponto e vírgula, CR, NUL, continuação de linha e valor sem aspas com espaços. A mensagem aponta arquivo e linha sem repetir o valor. A inicialização recusa registros de migração não revertidos com `finished_at` nulo e tem roteiro para migração incompleta e checksum divergente, sem apagar dados. Os horários do exemplo são normalizados em LF e passam a ser valores válidos em um arquivo carregado pelo shell. Os contextos de build excluem certificados, chaves SSH, keystores e arquivos sensíveis comuns. O migrador é exercitado contra PostgreSQL 17 real, inclusive nos bloqueios de migração incompleta e checksum divergente.

- A simulação da atualização deixa de buscar referências e não altera refs ou tags; usa as refs locais e orienta a buscar manualmente para considerar o remoto.

- As ferramentas do build e do CI passam a usar Node 26 e referências fixadas por SHA ou digest, com inventário e scanner que recusam referências móveis. A imagem instala Corepack em versão explícita para habilitar o pnpm, pois Node 26 não o inclui. O bootstrap independente do instalador mantém Node 24. O `esbuild` é autorizado no `allowBuilds`.
- As atualizações pendentes do Dependabot são consolidadas em um único lockfile, incluindo Next.js, Playwright, Tailwind CSS, Lucide, Motion, dotenv, resolvers de formulário, TypeScript e ferramentas de documentação. As actions e imagens são conciliadas com o inventário, e a imagem Playwright acompanha a versão do pacote de testes.

- A agenda permite selecionar notificações, planilhas e indicadores de forma independente, com timeout validado em cada chamada. O chart Helm recusa backup do banco em `emptyDir` sem destino remoto explícito e exige PVC quando a cópia local está habilitada.
- A publicação passa a conciliar versão, tag, commit, ancestralidade na `main` e `package.json` antes do registry, e o canal `latest` só avança. `implantacao.yml` centraliza a sequência de produção, `migracoes.yml` delega a mesma ordem e a trava impede migração e implantação simultâneas. A decisão está na [ADR-072](docs/adr/072-publicacao-e-implantacao-coordenadas.md).
- As implantações em nuvem separam as credenciais de runtime e de migração. O serviço principal deixa de receber `DIRECT_URL` e a conta administrativa, os jobs de migração têm identidade própria e o SQL de provisionamento concede apenas DML no schema exclusivo. A decisão está na [ADR-073](docs/adr/073-papeis-de-runtime-separados.md).

- A atualização da auto-hospedagem passa a montar e validar o Compose antes do uso, exige backup em toda execução, constrói a imagem em uma worktree do commit alvo e confere o rótulo OCI da imagem. A imagem opcional de backup de planilhas deixa de ser exigida quando a rotina está desabilitada. O rollback deixa explícito que não desfaz migrações aplicadas. A decisão está na [ADR-065](docs/adr/065-atualizacao-e-recuperacao-verificaveis.md).

- A restauração da auto-hospedagem valida o dump em banco descartável, corrige o conflito do schema `public`, troca o banco em uso por um banco validado e preserva o banco anterior. O modo URL exige uma URL de validação ou uma decisão explícita para dispensar o ensaio.

- O modo URL da restauração confere a identidade do servidor e do banco de validação e do destino, recusando a mesma base mesmo quando as URLs usam grafias diferentes.

- A troca de banco da restauração passa a ser transacional e a recuperação reconhece troca parcial, preservando o banco anterior e religando a aplicação.

- A restauração em Compose recusa um banco com schemas fora de `DATABASE_SCHEMA`, porque o dump cobre apenas esse schema e a troca do banco inteiro perderia os demais.

- O backup do banco cifra o dump em fluxo, compara a cópia remota com o hash local original e preserva um mínimo configurável de cinco cópias confirmadas. A limpeza remota passa a ser opcional.

- O instalador das rotinas valida o fuso do daemon do cron e só grava `CRON_TZ` quando a implementação comprova suporte. Os CronJobs do Helm aceitam `timeZone`.

- As colunas de situação, registro na Seduc e ações da Chamada Parcial ficam alinhadas quando há espaço no cartão. Em áreas estreitas, a disposição se adapta sem cortar as ações, inclusive com fonte ampliada.

- O contorno de foco aparece apenas na navegação por teclado. Cliques, toques e o foco devolvido por diálogos, menus, seletores e popovers abertos ou fechados por ponteiro não deixam contorno. O foco programático sem interação recente permanece visível por acessibilidade, inclusive em cores forçadas.

- A planilha de chamada organiza as abas mensais do mês mais recente para o mais antigo ao preparar ou liberar os meses. A ordem das turmas no mês, as posições finais das demais abas e os registros são preservados.

- A Chamada identifica quando ainda não foi iniciada e distingue chamada salva, correção liberada e alterações não salvas.

- Os indicadores de presença e falta na Chamada mostram apenas as letras P e F, sem ícone de confirmação ou traço ao lado.

- Os controles clicáveis passam a usar superfície quase igual à do cartão e um fio de 1 px de baixo contraste nos temas claro e escuro. O foco de teclado continua visível e os cartões estáticos preservam a borda discreta. A decisão está no [ADR-062](docs/adr/062-controles-de-superficie-suave.md).

- Os controles desabilitados passam a ter superfície, borda e texto próprios, com pelo menos 4,5:1 no texto e sem opacidade manual. O estado expandido de seletores e divulgações usa o tratamento de seleção, e a borda decorativa dos cartões fica mais discreta.

- As superfícies, os controles e os campos passam a usar um contrato único de tokens nos temas claro e escuro. Controles neutros têm fundo suave e borda de 1 px nos dois temas, campos usam a mesma borda funcional, o raio fica padronizado em 16 px e os estados desabilitados deixam de usar opacidade global. O contrato está no [ADR-061](docs/adr/061-superficies-controles-e-temas.md).

- Saídas e Entradas compartilham os mesmos campos de formulário, mantendo rótulos, ordem, validação e confirmação de cada tela.

- Os testes de componente passam a usar fixtures e navegador compartilhados, uma matriz de contraste das primitivas e um job de interface no CI. As suítes antigas de cor exata foram substituídas pelo contrato de tokens.

- O filtro dos seletores pesquisáveis mantém um indicador de foco visível em cores forçadas. O seletor de período recupera o foco ao fechar o calendário e permite a quebra de linha para preservar a leitura da data e do dia em telas estreitas.

- A navegação, a conta, os comandos do cabeçalho, os atalhos da entrada, as ações por ícone nas listas da Gestão e as ações auxiliares e de organização dos gráficos do FrequenciBI deixam de ter fundos individuais em repouso, mantendo a seleção e as ações principais em destaque. No tema claro, as ações Registrar e Editar da Chamada Parcial ganham fundos mais visíveis. Em cores forçadas, a aba selecionada mantém um contorno mesmo depois que o foco muda.

- A ação Tentar de novo da página offline volta a abrir a página solicitada quando a conexão retorna, sem depender de script inline bloqueado pela política de segurança.

- A rosca do resumo semanal identifica o total de faltas, justificadas e presenças como F + FJ + P e nomeia cada categoria corretamente na legenda acessível. As presenças parciais continuam separadas.

- O estilo Blocos suaves passa a orientar navegação, conta e demais telas, incluindo Painel, Relatórios, Alunos, Gestão, Chamada Parcial, Saídas e Entradas, Horários, Minhas turmas e FrequenciBI. Botões, filtros e abas ganham cantos arredondados e fundos discretos, com seleções suaves e ações principais em destaque.

- Na Chamada, as linhas ficam neutras e a justificativa salva aparece uma única vez, abaixo do nome do aluno.

- Gestão estende a navegação por tarefa às categorias Escola, Horários e Acesso e avisos. Cadastros, calendário, frequência, almoço, notificações e FrequenciBI ganham controles compactos com ícones e ajuda recolhida; Dados apresenta ações de cópia em destaque. Alternar as tarefas preserva os formulários e o rascunho único. Os avisos não encobrem as ações de salvar e descartar o rascunho.

- A Fila de envios automáticos, em Gestão, Configurações, Planilhas, lista só os envios que ainda não foram feitos: aguardando, em andamento ou com falha, na ordem de processamento. Os já enviados e os descartados deixam a lista e continuam nas contagens. `GET /api/planilha/fila` passa a devolver só esses itens.

- A troca do mês na prévia de entradas e saídas cancela a leitura anterior e bloqueia o envio até concluir a nova conferência, evitando exibir ou aplicar dados de outro período.

- Gestão organiza as Planilhas em ações com ícones: Enviar, Editar, Organizar e Configurar, conforme a finalidade. Conexão, histórico e fila ficam mais compactos; a liberação do modo completo fica junto da edição e as seleções são preservadas ao alternar as ações.

- O seletor de turma do editor de planilhas passa a usar busca e painel adaptado ao espaço da tela, permitindo escolher a turma por clique ou toque no fim da página.

- O editor de planilhas usa botões com ícones para adicionar alunos, corrigir dados e retirar linhas ou colunas, inclusive no celular. As explicações ficam recolhidas em Ajuda; os avisos de exclusão permanecem na confirmação.

- Gestão reúne a edição das planilhas de chamada por turma e mês, com identificação da aba e ações para adicionar alunos, corrigir dados e retirar linhas ou colunas. As ações abrem prévias com opções próprias; correções e exclusões exigem liberar o modo completo.

- A prévia da planilha identifica a aba e as linhas dos alunos que saíram da turma, explica que a exclusão afeta as frequências na planilha e preserva o cadastro e as chamadas no aplicativo. Aplicar exclusões exige conferir a prévia, com nova confirmação após alterar as opções.

- Na Chamada, a turma de origem aparece na segunda linha do aluno, só quando é diferente da turma da chamada, no lugar do círculo e do asterisco.

- Minhas turmas só registra a atualização após receber as estatísticas. O FrequenciBI informa a consulta mais antiga dos dados exibidos e não atribui uma atualização completa quando há falha ou data incompleta.

- A Chamada e o Histórico exibem a data e a hora reais do salvamento; os rótulos de atualização mostram a data e a hora da última leitura no fuso da escola. A lista de saídas também informa a data do registro.

- A Chamada mostra somente o nome da justificativa, sem sigla ou repetição. Após salvar, a linha exibe o nome; ao desbloquear, o seletor e a observação voltam a ficar disponíveis.

### Removido

- O controlador de manutenção, o perfil Dropbox, o perfil completo, o produtor Bash de backup do banco, o cron de transição e os comandos `atualizar`, `backup`, `restaurar` e `canal` saem do instalador e do servidor. Também saem os scripts `backup-banco.sh`, `atualizar.sh`, `restaurar.sh`, `baixar-backup.sh`, `instalar-rotinas.sh`, os scripts do controlador, `backup-compat.mjs`, `backup-recibos.mjs`, `validar-banco.mjs` e o modo protegido de aprovação de migrações (`MIGRACAO_AUTOMATICA` e `MIGRACAO_LOTE_APROVADO`). O backup e a atualização passam a ser responsabilidade única da CLI `frequenciapp-manutencao`; os dados, os backups existentes e a restauração histórica manual são preservados.
- Os documentos `docs/controlador-manutencao.md`, `docs/dropbox-retencao.md` e `docs/inventario-consumidores-backup.md`, os testes, fixtures e workflows de controlador, migração automática e backup legado saem do repositório.
- O chart Helm deixa de oferecer CronJob, PVC, gate de upgrade e valores de backup do banco. O backup das planilhas continua com CronJob e PVC próprios; o backup do banco em Kubernetes deve ser operado fora do chart. A retirada é incompatível com instalações que habilitavam `backup.database` ou `backupGate`.

- As pontes temporárias do backup de planilhas (`scripts/backup/` e `scripts/servidor/backup-planilhas-interno.sh`) e o backup externo pelo GitHub Actions (`backup-externo.yml` e `backup-planilhas/backup-actions.sh`) saem do repositório. Compose, imagem de backup e CronJob do Helm passam a chamar `backup-planilhas/interno.sh`; a rotina externa de planilhas continua manual ou por executor próprio.

- A regra `FrequenciappBackupAtrasado`, o coletor de textfile do node exporter e a montagem de `$ESTADO_DIR/metricas` saem da observabilidade. O executor Go grava `ultimo-backup.json` e não publica a série Prometheus; a conferência do backup atrasado passa a ser operacional por `situacao` e pelos logs, conforme a [ADR-102](docs/adr/102-retirada-do-alerta-de-backup-atrasado.md).

- O módulo Go de manutenção em `infra/servidor/manutencao`, os ensaios em `tests/servidor/manutencao-go` e os jobs correspondentes do workflow `Servidor` saem do repositório. A CLI de laboratório, os binários candidatos e o diagnóstico Go deixam de ser construídos; o produtor legado do backup e o controlador existente continuam como estavam. As ADRs 092 a 097 ficam marcadas como substituídas.

- O caminho versionado de implantação e migração Vercel sai do repositório: workflows, orquestrador, `vercel.json` e testes exclusivos. A produção fica no VPS. A publicação de imagens, os checks obrigatórios, os ensaios com PostgreSQL descartável e as agendas externas opcionais permanecem. A decisão está na [ADR-098](docs/adr/098-retirada-do-caminho-vercel.md).

### Corrigido

- Ao recarregar a página com uma chamada por salvar, a Chamada volta ao dia e à turma do rascunho, em vez de abrir na primeira turma.
- O rascunho de uma turma excluída, ou de uma conta que perdeu o acesso à Chamada, não pede mais confirmação ao fechar a página nem ao sair da conta, porque nenhuma tela consegue abri-lo.
- O ponto de alterações não salvas, em Mais, em Abrir menu e no menu lateral, não some mais quando a página é recarregada em outra tela com uma chamada por salvar.
- Nas listas com busca, como a de alunos em Saídas, o destaque e a rolagem não voltam mais ao topo sozinhos logo depois de abrir ou filtrar.
- Ao rolar a Chamada, o alerta de faltas passa por trás da contagem e da barra de salvar, em vez de cobrir os botões Resumo e Editar.
- A semente de demonstração deixa de falhar em janeiro: antes do primeiro dia letivo, ela simula o ano anterior. Rodada à noite, ela também não cria mais as chamadas do dia seguinte.
- O validador do Compose no modo `PROXY_MODO=sistema` aceita a ponte `grafana-ui` em loopback para `grafana:3000`, com porta válida diferente de `PROXY_HOST_PORTA`, e continua recusando publicações públicas, múltiplas portas e qualquer outro serviço com portas. Os overlays `compose.logs.yml` e `compose.logs-proxy-host.yml` podem ser incluídos em `COMPOSE_ARQUIVOS` e republicados com `instalar.sh executor --somente-config`, preservando os logs correlacionados nas atualizações seguintes.
- Uma resposta que não veio do aplicativo, como a página de entrada de uma rede sem fio, conta como falta de conexão e deixa de abrir a tela vazia.
- Quando outra pessoa salva a mesma chamada antes, o rascunho deste aparelho deixa de assumir a versão nova. Reabrir a turma volta a avisar do conflito, em vez de permitir salvar por cima.
- Em telas estreitas, os botões das integrações de planilhas não passam mais da borda do cartão, e os grupos que quebram linha mantêm o espaço entre as linhas.
- Sair do Gerador de horários com alterações não salvas mostra no aviso o nome dele, e não o da Chamada Parcial.
- No toque duplo, o segundo toque não aciona mais o botão da janela nem a opção da lista que surgiu no mesmo lugar, e não repete a ação enquanto a janela fecha.
- O Painel indica Fora do período letivo quando não há chamada salva nessa data, em vez de Sem alunos.
- Na lista da prova, o presente marcado deixa de sumir no tema escuro. A marca usa os tokens do tema, nos dois esquemas.

- Os menus de ações da Chamada Parcial e de Horários deixam de cobrir a barra inferior e o menu lateral.
- Abrir menus e diálogos por toque deixa de exibir o anel de foco no WebKit; o contorno continua restrito à navegação por teclado. Os diálogos de horário usam o nome do campo como rótulo acessível, em vez do título genérico do seletor.
- O primeiro registro do service worker não anuncia uma atualização nem recarrega a página; uma atualização posterior na mesma aba volta a exibir o aviso para o usuário.
- Os alertas e botões deixam de incluir o nome da ligadura do ícone no texto do DOM, preservando a cópia e a leitura do conteúdo.
- Descartar a edição de uma aula devolve o foco ao menu da aula, e as ações de Alunos cabem em uma linha com 48 px a 360 px.
- O comando `executor` aceita `--migrar-configuracao` em uma adoção com par ativo para realocar os env-files do par para o novo `diretorioConfig`, além de `arquivoRclone` e `cifra.arquivoChavePublica` quando somente o caminho mudar e o conteúdo do arquivo for o mesmo. Preserva estado, trava, backup, montagem, remoto, tipo e destinatário da cifra e política de atualização e recusa qualquer outra divergência. A publicação e a adoção também conferem a leitura dos arquivos versionados de observabilidade e de seus overrides locais pelos contêineres sem privilégio antes de publicar o par ou subir o Compose, recusando arquivos ausentes, links simbólicos ou modos sem leitura para outros; os arquivos do Alertmanager só são exigidos quando `COMPOSE_PROFILES` inclui `alertas` ou `*`.

- A adoção explícita conserva `BACKUP_BANCO_DIR` direto sem exigir a raiz padrão não usada e inclui esse destino na recusa de sobreposição de estado ou trava. A rotação de logs preserva a regra legada compatível e publica apenas os logs do executor ainda não cobertos, recusando sobreposição sem cobertura compatível na prévia e na confirmação. O modo `sistema` exige o banco em estado `running`, além de saudável e com o hash esperado, e recusa banco pausado antes de subir outros serviços. O validador do laboratório de cron exige `COMPOSE_PROJECT_NAME` antes da primeira rotina.

- Sem desfecho conhecido da subida, a recuperação e a conciliação aceitam um ID novo com início posterior à intenção ou o recibo durável e privado da tentativa, gravado pelo invólucro do comando após o término com status zero, inclusive quando o `up` reutiliza o contêiner anterior. Recibo ausente, inválido ou com status diferente de zero não libera; reinício do mesmo ID sem recibo continua recusado. A conciliação compara `(ID, StartedAt)` antes e depois das consultas ao banco sem relógio de parede e revalida ledger, quiescência, configuração e a instância depois de `SIM` antes de gravar.

- O instalador exige `--estagio-cron` antes de publicar `final` ou substituir uma agenda `final`, mesmo sem troca pendente no estado. O `instalador.json` não confirma essa escolha. O preflight recusa `ESTADO_DIR` com o componente `..` para não conferir um marcador diferente do lido pelo backup.

- A subida já despachada conserva o invólucro sob a trava para concluir o comando e registrar seu resultado, mesmo se o atualizador receber `SIGTERM` ou `SIGINT`. O atualizador cancelado não avança para outra fase. Depois de `SIM`, a conciliação como `recuperada` reconfere o OID do banco restaurado em uso e preserva o journal se não puder confirmá-lo.

- A volta do cron `final` para `transicao` confere a situação do par ativo no preflight e novamente sob a trava de manutenção na publicação. Sem prova de que o executor está livre de pendência, o cron, o logrotate e a cópia da agenda anterior permanecem intactos.

- O rollback após início da migração deixa de subir a versão anterior e preserva backup, referência e bloqueio; saída não zero do cliente não é mais confundida com término comprovado no daemon, e a prova de subida pendente distingue a instância anterior do contêiner registrada antes do despacho, inclusive no rollback. A conciliação não altera o journal sem confirmação e preserva a prova apenas no resultado confirmado; falha antes do migrador mantém `migradorNaoDespachado` sem liberar tarefa ausente de fase que admitia início. No instalador, a escolha de estágio é gravada antes das revalidações, a retomada ambígua é recusada mesmo com só firewall pendente, configuração automática não confirma troca, e o preflight confere o marcador no caminho efetivo dos consumidores JavaScript e Bash e no cron de transição após a regravação de `ambiente`.

- A subida registra a intenção antes de cada `up` de app, worker e rollback e mantém a fase em voo quando o erro é inconclusivo; a prova de término admitida na recuperação é preservada no journal, inclusive para fechar o extremo anterior como `recuperada`. A conciliação exige o backup de recuperação conferido antes do evento de restauração, restringe a dispensa de dump local ao fluxo recuperado e mantém a exigência de prova local nos desfechos ordinários. No instalador, o preflight decide a retomada antes de revalidar etapas anteriores e usa a intenção mais recente entre `preflight` e `agendador`; quando `ambiente` será executada, usa os seletores efetivos para validar horários e logs das rotinas emitidas, e lê o marcador do backup inicial na mesma fonte da etapa somente quando ela será executada ou revalidada.

- A conciliação exige `MIGRAR_NA_PARTIDA=false` no Compose efetivo, reconhece o destino anterior ou candidato após restauração autorizada e vincula o conjunto restaurado ao pré-atualização ou ao backup de recuperação, inclusive com origem remota comprovada sem dump local. A subida registra fase antes do `up` e bloqueia backup de recuperação, scratch e encerramento sem prova de partida ou término; o nome canônico do scratch é aceito na releitura do registro. No instalador, o estágio cron é persistido no primeiro estado `executando`, a retomada e o `--desde-etapa` não voltam à transição sem escolha explícita, o preflight valida logs e destinos existentes, horários apenas das rotinas emitidas e a incompatibilidade do formato Go antes de efeitos, o Compose final confere o `MIGRAR_NA_PARTIDA` efetivamente renderizado e a custódia da raiz `/` exige grupo administrativo comprovado para `/var/log`.

- A aplicação automática da manutenção fixa `--pull never` e confere imagem efetiva, início zero de `created` e identidade preparada antes do migrador; o rollback e a conciliação conferem imagem, saúde sem `sem-healthcheck`, worker, ledger, env-files com `COMMIT_SHA` e `estado.json`. A recuperação reconfere o hash real do conjunto consumido, aceita origem remota sem membro local e só classifica `recuperada` com o banco restaurado observado em uso; a quiescência considera transações ativas por `xact_start`, as guardas revalidam o bloqueio sob a trava e o automático retém ancestralidade ou intervalo não comprovado sem `fetch` nem preparo de outra ponta. O cron final valida estágio, par, política inicial desligada, horário do `ops.env` e todos os logs, funciona com raiz `/` e custódia da conta de serviço, preserva `MIGRAR_NA_PARTIDA=false` e exige estágio explícito na retomada ambígua. O ensaio focal em laboratório cobre aplicação, rollback, reuso do contêiner anterior com recibo durável e recusa do reinício autônomo sem prova, interrupções, recriação sem SQL e o disparo real do cron final, inclusive na raiz `/` e com recusa de log de escrita coletiva.

- A Chamada em telas estreitas preserva o espaço para a primeira linha de alunos sem reduzir o alvo de toque de Iniciar.

- A fila de processamento corrige a topologia do worker, a recuperação de reservas vencidas, a indisponibilidade do Redis, o rollback por flags, o contrato de Processar agora, o identificador de reserva no BullMQ, as agendas de indicadores e expurgo, o timeout, as mensagens públicas de erro, a validação de mês e o isolamento do prefixo Redis nos testes.
- A segunda revisão da fila consolida a deduplicação durável por tipo e janela, a ocorrência lida do `job.id`, o canário por tipo, o bloqueio global do preparo mensal, o preparo direto pela mesma linha durável, o fencing com `SELECT FOR UPDATE`, os resultados `aplicado`, `indeterminado` e `nao_aplicado` com evidência, o rollback com o worker parado antes do modo direto e o ambiente de teste exclusivo por rodada.
- A atualização protegida confere a estrutura do histórico antes de trocar o aplicativo e aceita a segurança por linha (RLS) legada sem desativá-la.
- A atualização manual protegida aceita o aplicativo recuperado da revisão registrada com o migrador desligado, sem liberar marcadores pendentes nem dispensar a autorização para a nova partida.
- A verificação operacional reconhece a montagem revogada da partida manual concluída quando o estado registra o contêiner, a imagem e a origem exata. Montagens inesperadas e mudanças no armazenamento do PostgreSQL continuam bloqueadas.
- O instalador do par versionado restringe o bootstrap automático do Node a mutações simples confirmadas, recusa opções contraditórias, extrai o tarball oficial sem preservar o dono dos arquivos e valida o caminho de destino e o runtime em estágio sob custódia antes de publicar; o cache `0700` da conta continua revalidado no reuso. A publicação confere a autoridade do checkout antes de consultar Git, vincula membros e bytes extraídos à árvore da revisão, compara os env-files com a sintaxe, a máscara de modo e o valor literal do produtor legado e repete a identidade legada antes de selecionar `atual`, aceitando a montagem revogada somente com prova. A reconfiguração do controlador recusa confirmação com os arquivos alterados depois da prévia, a trava das rotinas considera os caminhos efetivos, as áreas do par ativo e o `caminhoTrava` Go ainda que fora de `diretorioEstado`, as saídas revalidam o pai apresentado e o ensaio de cron limpa os volumes anônimos criados.

- O atualizador manual no perfil simples confere a origem do backup e preserva o conjunto de recuperação quando uma troca com migração na partida fica incerta, sem rollback automático após possível escrita.
- A atualização manual preserva a rede de um proxy compartilhado sem conectar o PostgreSQL à borda nem ampliar a aprovação automática de migrações.

- O FrequenciBI deixa de responder 409 quando a abertura do painel faz leituras paralelas com a mesma chave. O retrato é lido em transação serializável sem escritas e o uso é contabilizado depois do commit em uma atualização atômica. Revogação e expiração continuam valendo para novas consultas.
- A imagem da aplicação inicia como `node` mesmo quando a atualização automática cria o contexto de build com `umask 077`. A construção verifica o acesso aos arquivos de execução antes que o atualizador substitua o contêiner ativo.
- Nos avisos flutuantes, o ícone e o botão Fechar se alinham à mensagem mesmo com uma ação abaixo dela. Fechar, Tentar novamente e Atualizar no aviso da PWA têm alvos de pelo menos 48 × 48 px.
- Na Grade, os calendários dos modos diário, semanal e personalizado ocupam a largura disponível no celular. No calendário compartilhado, PageUp e PageDown mantêm o mês de destino mesmo quando o dia equivalente não pode ser selecionado.
- A gaveta móvel fecha mais rápido ao escolher um destino. As telas só montam na primeira visita e mantêm seu estado nas visitas seguintes.
- A Chamada destaca F e FJ com cores sólidas e contraste nos dois temas. O diálogo Sobre separa o cabeçalho do primeiro cartão e retira o fio abaixo dos links de ação.

- Nos horários da turma, confirmar a exclusão de uma aula leva o foco a Nova aula, e ativar ou desativar devolve o foco ao mesmo comando, sem perdê-lo para a página.
- No tema claro, o campo desabilitado ganha contorno próprio, mais claro que o do campo ativo.
- Notificações mantém texto e ações inteiros no celular ao evitar a rolagem horizontal indevida. O trilho inteiro permite alterar os avisos disponíveis. O interruptor expõe a descrição acessível quando a linha mostra um horário ou motivo de indisponibilidade.
- A Grade usa a largura do conteúdo sem esticar Aluno ou Total. Em tabelas com rolagem horizontal, o arraste responde ao inverter nos limites e termina ao soltar o botão principal. O filtro de séries do Histórico mantém seus controles sem a faixa de sombra atrás do grupo.
- O backup drena todo o fluxo após listar o catálogo PostgreSQL, sem travar a cifra nem segurar indefinidamente a trava de operações em dumps grandes.
- O primeiro backup do instalador passa a conferir o escopo a partir da identidade operacional e do banco efetivo, reutilizando a verificação oficial e preservando as recusas de artefatos, ponteiro, schema ou destino divergentes. A repetição confere novamente os arquivos e o remoto configurado sem gerar outro dump nem declarar a restauração exercitada.
- A troca de canal e o comando de backup passam a conferir o conjunto pelo verificador oficial, com alvo, banco, schema e destino resolvidos pela operação e ambiente restrito ao allowlist. O planejamento de downgrade usa a conferência somente leitura, sem trava, diretórios ou temporários na instalação, e não gera outro dump. As recusas de artefatos, escopo e remoto indisponível preservam o conjunto e não avançam a instalação; a preferência de canal e tag segue o comportamento anterior de gravação antes do backup no caminho de aplicação.
- O backup em modo URL consulta a identidade nativa do cluster antes de produzir ou conferir o recibo e recusa identidade indisponível e recibos legados sem esse vínculo. O adaptador privado preserva `+` literal e a equivalência de `ssl=true` da URI libpq. A retenção URL continua sem expurgo.
- O instalador preserva a revisão comprovada pelo Git em execução administrativa, distingue erro de acesso de distribuição sem Git e consulta o checkout da conta de serviço sob sua identidade. A seleção por branch, tag ou SHA e a retomada mantêm a rastreabilidade, sem exceção global de propriedade nem execução de hooks. A saúde exige o SHA esperado, e o CI confere a revisão da imagem construída e da resposta da aplicação.

- O instalador distingue IPv4 público de nome DNS e seleciona uma configuração Caddy com emissor ACME explícito, perfil `shortlived` e atendimento sem SNI, preservando os caminhos de domínio DNS e TLS interno. A escolha fica registrada no ambiente operacional e as combinações não suportadas são recusadas antes das etapas com efeitos, sem troca implícita para CA interna. Uma pilha já saudável também tem a configuração efetiva do proxy conferida e reconciliada quando diverge, sem recriar a aplicação ou o banco, inclusive na retomada com ambiente persistido.
- A integração de notificações usa os exports ESM do web-push 4, preserva a derivação das chaves VAPID e mantém a criptografia real nos testes. O exemplo do campo de entrada usa tamanho próprio no placeholder, preservando a fonte de 16 px do texto digitado e a área de toque de 48 px. A alteração acomoda a medição de largura do Chromium novo sem reduzir os requisitos da regressão.
- O instalador preserva controles de agenda desativados, oferece escolhas explícitas para cada rotina e não vincula o backup de planilhas ao destino remoto do banco. O plano legível e o JSON mostram os seletores efetivos, e a validação recusa valores inválidos ou duplicados antes de alterar o ambiente. A reconfiguração do controlador preserva a trava física, persiste as escolhas e admite retomada comprovada. Valores citados não gerenciados são preservados e os horários cron gerados recebem aspas. As consultas Compose usam o snapshot ativo. A decisão está na [ADR-078](docs/adr/078-reconfiguracao-restrita-das-rotinas.md).

- O fluxo da Vercel volta a publicar a `main` em cada commit e aplica a migração antes da publicação, sem o atestado de backup e recuperação da auto-hospedagem. O auto-deploy nativo da `main` fica desligado no `vercel.json`, para o workflow ser o único caminho de produção. A decisão está na [ADR-075](docs/adr/075-vercel-continuo-e-auto-hospedagem-com-backup.md).

- O build da Vercel passa a usar valores descartáveis para as variáveis de runtime, porque o `vercel pull` não devolve os segredos do projeto. A Vercel injeta os valores reais na execução e nenhum segredo é copiado para o runner.

- O `planejar --salvar-config` passa a recusar e não gravar configurações que o `aplicar` bloquearia no preflight, incluindo e-mail administrativo, fingerprint GPG, domínio, tag de release, perfil e modo de backup. A instalação rápida do README passa a declarar Node.js 24 e a incluir `--email-admin` e `--destinatario-gpg`, com valores fictícios.

### Adicionado

- Em Provas, o detalhe ganha a Rota. A partida é um campo livre, por endereço ou cidade, com busca opcional, ajuste no mapa ou posição do aparelho; nenhum município vem preenchido. A ordem usa o trajeto desde essa partida, com opção de voltar à origem, e pode ser salva na prova. Até 12 paradas a ordem é exata; acima disso a tela avisa que é aproximada. Sem serviço de ruas, a estimativa é linha reta a 50 km/h. A Secretaria consulta a rota e o diretor de turma acompanha as provas das turmas do vínculo. Novas rotas `GET` e `PUT /api/provas/{id}/rota`, `POST /api/provas/{id}/rota/calcular` e `GET /api/provas/geocodificar`. Variáveis opcionais `OSRM_URL` e `NOMINATIM_URL`. A migração só adiciona colunas anuláveis em `provas_especificas` ([ADR-090](docs/adr/090-rota-da-prova.md)).

- Em Provas, cada aluno pode ter local próprio, com texto e ponto opcional no mapa. Em branco, usa o local da prova; um texto próprio sem ponto não herda as coordenadas. O detalhe mostra o local, filtra e conta o comparecimento por lugar, aplica um local a vários alunos e cola uma lista de nome e local. Nova rota `PUT /api/provas/{id}/locais`. A migração só adiciona colunas anuláveis em `participantes_prova` ([ADR-089](docs/adr/089-local-por-aluno-na-prova.md)).

- Novo papel Secretaria, só de consulta, criado em Gestão, Equipe. A Secretaria abre o aplicativo reduzido, com o Painel e Relatórios, e em Relatórios só a Grade e o Por aluno: sem Chamada, Chamada Parcial, Horários, Saídas e Entradas, Provas, Alunos, Gestão, FrequenciBI nem notificações, e sem o envio da Grade à planilha. O acesso é por capacidade: a matriz ganha `consultar`, concedida à administração, à coordenação e à Secretaria, e as leituras do Painel, da Grade e do Por aluno (`GET /api/frequencias`, `/api/frequencias/resumo`, `/api/saidas`, `/api/configuracoes` e `/api/relatorios/grade/retrato`) passam a exigir `consultar`, e o registro de preparação do download da Grade (`POST /api/exportacoes/registro`, para grade e relatório) também; a relação de alunos continua exigindo `administrar`. Toda escrita de dado escolar segue em `operar` ou `administrar`. No resumo de domingo, a Secretaria vê só a frequência, sem movimentações nem pendências da Seduc. A lista de quem libera saídas e os destinatários dos avisos saem da capacidade, e a Secretaria fica fora de ambos ([ADR-087](docs/adr/087-perfil-secretaria-e-capacidade-consultar.md)).

- Relatórios, Grade: as colunas do período mostram F, FJ e S por aluno, a célula de presença parcial informa as aulas faltadas e a linha do aluno abre o detalhamento com datas, aulas e justificativas. O novo relatório em PDF reúne o resumo e o detalhamento das faltas da turma de origem até hoje, com retrato consistente do banco, hash completo no rodapé, download protegido e registro de auditoria com o hash do retrato.

- O marcador do mapa de local de prova ganha um selo numérico com os alunos que fazem prova naquele lugar. A conta soma os alunos distintos das provas marcadas a até 100 m do ponto, de qualquer data, e quem está em duas provas conta uma vez; a prova em edição entra com os próprios alunos antes de salvar o ponto. Abaixo do mapa, uma frase e a lista de provas com a data dão o detalhe, e o selo some quando não há aluno no lugar. Nova rota `GET /api/provas/ocupacao`, que devolve só contagens e nomes de provas ([ADR-086](docs/adr/086-mapa-openstreetmap-para-locais-de-prova.md)).

- O local de uma prova específica pode ser marcado no mapa do OpenStreetMap. Em Provas, Nova prova e Editar ganham Marcar no mapa: o toque ou o arraste do marcador escolhe o ponto, Usar minha localização lê o GPS do aparelho uma vez e informa a precisão, e latitude e longitude podem ser digitadas. O detalhe da prova mostra o ponto com o link Abrir no OpenStreetMap. A API aceita `latitude` e `longitude` em `POST /api/provas` e `PATCH /api/provas/{id}` (as duas ou nenhuma, arredondadas em seis casas), e as colunas ganham uma restrição no banco. O `Permissions-Policy` passa a liberar a geolocalização só para a própria origem, o CSP libera imagens de `tile.openstreetmap.org`, e a política de privacidade descreve o servidor de tiles e a leitura do GPS ([ADR-086](docs/adr/086-mapa-openstreetmap-para-locais-de-prova.md)).

- A gaveta ganha o botão Provas para a administração e a coordenação registrarem a frequência em provas como o Enem e vestibulares. A equipe define o nome, o local opcional e a data (passada ou no domingo), escolhe os alunos por turma e marca Presente ou Ausente por aluno, com a contagem na lista. Novas rotas `GET` e `POST /api/provas`, `GET`, `PATCH` e `DELETE /api/provas/{id}`, `PUT /api/provas/{id}/participantes` e `PUT /api/provas/{id}/frequencia`, e as tabelas `provas_especificas` e `participantes_prova` ([ADR-085](docs/adr/085-provas-especificas.md)).

- A página pública `/privacidade` descreve o tratamento de dados da EEMTI José Cláudio de Araújo, inclusive o escopo `drive.file` da integração Google, e abre sem sessão. `/politica-de-privacidade` redireciona para ela. A entrada e o diálogo Sobre apontam para a página.

- O atualizador agendado da `main` aceita migrações novas com autorização protegida, vinculada à revisão instalada, ao commit candidato, aos SHA-256 dos SQLs e a uma janela de uso único. No controlador, a política opcional e desativada por padrão aprova migrações aditivas sem manifesto por lote, após ensaio pós-merge, conferência do banco e fixação do backup recuperável.
- A aba Horários ganha o horário de provas bimestrais. Em Gestão, Configurações, Horários, a nova aba Provas cadastra a mesma prova para uma série inteira ou para turmas escolhidas, com data, início, fim e disciplina, recusa a turma que já tem prova na mesma janela do dia, remove provas e encerra o período, apagando o horário inteiro. Na consulta, o cartão Provas bimestrais mostra as provas da turma de hoje em diante, por data, e some quando a turma não tem prova. Novas rotas `GET` e `POST /api/provas-bimestrais`, `DELETE /api/provas-bimestrais/{id}` e `POST /api/provas-bimestrais/encerrar`, e a tabela `provas_bimestrais` ([ADR-080](docs/adr/080-horario-de-provas-bimestrais.md)).

- A auto-hospedagem passa a oferecer observabilidade com Prometheus na rede interna. A aplicação expõe `/api/metricas` protegido por `METRICAS_TOKEN`, com métricas de requisições, latência, pool, consultas e fila de planilhas. O painel escuta apenas no loopback e é alcançado por túnel SSH, com retenção de 15 dias e 1 GB; Caddy e Nginx bloqueiam a rota pública. As cinco regras de alerta da fase 1 aparecem no painel, sem Alertmanager. O guia está em [observabilidade.md](docs/observabilidade.md) e a decisão na [ADR-079](docs/adr/079-observabilidade-com-prometheus.md).

- A observabilidade da auto-hospedagem passa a cobrir o host, o HTTPS e a idade do último backup. O node exporter coleta CPU, memória, disco e sistemas de arquivos, o blackbox exporter sonda `https://proxy:443/api/saude` e a validade do certificado, e o Alertmanager opt-in entrega alertas por webhook ou e-mail. A regra de backup usa `frequenciapp_backup_ultimo_sucesso_timestamp_seconds`, publicado após um backup verificado, e o conjunto passa a ter onze regras. O guia está em [observabilidade.md](docs/observabilidade.md).

- A observabilidade passa a cobrir as ações de domínio e a coleta no cluster. Os contadores `frequenciapp_frequencias_salvas_total`, `frequenciapp_fila_planilha_processados_total` e `frequenciapp_notificacoes_enviadas_total` registram salvamentos e conflitos, itens processados da fila e avisos da agenda por resultado, incrementados nos adaptadores de rota. O chart Helm ganha `metrics.serviceMonitor` opcional, com token no Secret, porta `http`, caminho `/api/metricas`, autorização Bearer e dependência explícita do Prometheus Operator e da CRD `monitoring.coreos.com/v1`. O guia está em [observabilidade.md](docs/observabilidade.md) e [kubernetes.md](docs/kubernetes.md), e a decisão na [ADR-079](docs/adr/079-observabilidade-com-prometheus.md).

- A auto-hospedagem passa a oferecer um controlador de manutenção opt-in, com perfil próprio, snapshot imutável, journal durável, pins de backup e entrada estável `executar`. O caminho simples continua o padrão e ignora os artefatos do controlador, inclusive o marcador de atualização. A transição entre simples e controlador instala e remove rotinas de forma explícita, e a atualização recusa a aplicação quando o guard de migração muda, exigindo readoção administrativa. A decisão está na [ADR-065](docs/adr/065-atualizacao-e-recuperacao-verificaveis.md).

- O backup do banco passa a aceitar o perfil Dropbox opt-in, com upload sempre por rclone e verificação, listagem, download e exclusão condicional pelo cliente nativo. A retenção preserva cinco cópias por padrão, exige autorização para mínimo menor, usa journal separado em `expurgos/dropbox` e mantém o caminho rclone como padrão quando `BACKUP_DROPBOX_CONFIG` não existe. As planilhas continuam no rclone, em pasta própria, e a restauração remota usa `baixar-backup.sh`. O guia do perfil Dropbox foi retirado depois na limpeza do legado.

- O instalador auto-hospedado passa a detectar a distribuição, auditar pacotes, produzir um plano completo sem alterar o sistema, gravar estado durável com retomada e responder em JSON com códigos de erro estáveis. A matriz de `planejar` cobre 12 imagens Docker. O contrato está em [instalador.md](docs/instalador.md).

- O instalador passa a aplicar o perfil simples de ponta a ponta, com pacotes, Docker, usuário, ambiente, Compose, banco, migrações, contas, saúde e o primeiro backup verificado; a segunda execução é idempotente. A troca de canal grava tag, commit, imagem, digest, schema e hash do migrador, recusa downgrade sem autorização e delega ao `atualizar.sh`. O agendador instala timers systemd com fallback cron, valida os calendários e notifica falhas. O README descreve os métodos, as distribuições, a segurança e o uso por agentes.

- O instalador passa a aplicar os perfis `controlador`, `dropbox` e `completo`. O perfil controlador exige uma conta de operação sem privilégio, adota o snapshot, confere o hash do migrador e instala as rotinas estáveis em cron; a readoção ampla após troca de canal exige revisão administrativa e não move automaticamente o prefixo nem a trava ativa. O perfil Dropbox valida a adoção, o token e o `rclone.conf`, exige a mesma pasta no rclone e na adoção e grava a retenção no `ops.env` antes do primeiro backup, que continua com upload rclone e verificação nativa. As planilhas permanecem no caminho rclone. O perfil simples continua o padrão e não depende desses artefatos.

- O instalador passa a executar `backup`, `atualizar`, `restaurar` e `desinstalar`. O backup usa a rotina existente e confere o recibo; a atualização delega ao `atualizar.sh` com tag ou referência explícita e canal confirmado; a restauração aceita arquivo local ou cópia remota com checksum; a desinstalação remove serviços e containers, preserva dados por padrão e exige `--remover-dados --sim` para apagar volumes e diretórios locais.

- A chamada retroativa passa a ser permitida com confirmação explícita e auditoria quando a composição da turma não pode ser comprovada. A ordem das listas históricas fica estável, o retrato de aulas é usado na classificação e a exclusão de aula com histórico é recusada. A decisão está na [ADR-066](docs/adr/066-politica-retroativa.md).

- O repositório passa a ter uma referência de auto-hospedagem para VPS, servidor dedicado e máquina on-premises. O Compose de produção remove a publicação das portas da aplicação e do banco, aceita credenciais próprias e oferece Caddy ou Nginx, com TLS público por ACME ou CA interna. A aplicação aceita `MIGRAR_NA_PARTIDA=false` para plataformas que executam a migração em Job separado. O backup do banco usa `pg_dump`, GPG de chave pública ou age, rclone, conferência por SHA-256 e restauração com script. A agenda, a atualização e a renovação do certificado do Nginx são agendadas por cron. A decisão está na [ADR-064](docs/adr/064-auto-hospedagem-servidor.md).

- O chart Helm do FrequenciApp entrega Deployment com initContainer de migração, Service, Ingress opcional, ConfigMap, Secret ou `existingSecret`, agenda em CronJob e backup opcional do banco e das planilhas. O workflow de publicação passa a gerar imagens AMD64 e ARM64 para a aplicação e para o backup. Os workflows de agenda, backup externo e deploy de nuvem podem ser desativados por `AGENDA_EXTERNA`, `BACKUP_EXTERNO` e `DEPLOY_TARGET`, preservando o comportamento anterior quando as variáveis não existem.

- A Gestão cria e abre um Google Docs como índice das chamadas, com meses recentes primeiro e links diretos por turma. O preparo concluído atualiza o documento; a integração preserva texto manual, permite recuperar criações com resposta perdida sem duplicar o índice e libera o vínculo quando o documento é apagado ou não é encontrado.

- Gestão, Alunos, ganha o botão Restaurar origens, para encerrar um remanejamento temporário como o da 3ª série. Ele lista só as séries com alunos fora da turma de origem, mostra quantos alunos voltam a cada turma e de onde saem, e, depois da confirmação, devolve todos de uma vez e renumera em ordem alfabética só as turmas afetadas. Só entram alunos com turma atual e de origem na mesma série; quem mudou de série fica como está. O diálogo avisa que as turmas afetadas são reorganizadas e que as saídas já registradas passam a aparecer na turma de origem. Faltas, chamadas salvas, entradas e registros parciais continuam como estão. Nova rota `POST /api/alunos/restaurar-origens`, que recebe a prévia aluno por aluno, recusa qualquer diferença, trava a tabela de alunos durante a volta, confere o resultado antes de gravar, audita cada aluno atingido e responde `jaAplicado` ao repetir uma prévia já aplicada.

- O repositório passa a ter CITATION.cff e uma seção Como citar no README, com ABNT, APA, BibTeX e RIS.

- O seletor de turmas da Chamada e as seções recolhíveis animam discretamente a expansão e o recolhimento; folhas inferiores deslizam pela base no celular. O movimento reduzido continua respeitado e os estados são preservados.

- Painel, Chamada, Chamada Parcial e Saídas e Entradas usam calendário de segunda a domingo, com dias dos meses vizinhos, cinco ou seis semanas e domingo destacado como resumo. Qualquer domingo encerrado abre a semana de segunda a sábado anterior; as setas andam dia a dia e o atalho Hoje volta ao resumo no domingo. O Painel reúne frequência, saídas, entradas e pendências da Seduc de todas as turmas visíveis; a Chamada mostra frequência e saídas da turma; a Chamada Parcial usa os registros efetivos, com pendentes, dias sem chamada e atalho Abrir na Chamada; Saídas e Entradas mostra a aba ativa com todas as turmas. As seções são recolhíveis, a Visão geral começa aberta, os gráficos só montam na seção aberta e visível e a expansão é preservada no refresh. Os resumos atualizam a cada dois minutos sem desmontar a tela, com consultas canceláveis e sem ciclos sobrepostos. O rótulo Atualizado em DD/MM/AAAA às HH:MM passa a ficar no conteúdo de todas as telas. As decisões estão nas ADR-056 e ADR-057.
- Criar saída ou entrada com data de domingo passa a ser recusado pela interface e pela API, com a mensagem Domingo não tem aula. Escolha um dia de segunda a sábado. A regra olha a data alvo: se hoje é domingo, sábado e os dias anteriores continuam registráveis. Remover registros históricos de domingo e confirmar registros antigos na Seduc continuam permitidos. Em Saídas e Entradas, o formulário não aparece no domingo e Ver registros do domingo abre a lista de todas as turmas, sem filtro, com desbloqueio e remoção. A decisão está na ADR-058.

- Saídas antecipadas antigas e novas aparecem automaticamente na Chamada Parcial e em sua planilha, com apenas as aulas concluídas antes do horário registrado. Ajustes manuais têm prioridade; transferências usam a turma da chamada salva quando disponível. Sem horário ou grade válidos, o registro pede conferência. A confirmação manual na SEDUC é auditada e vinculada às aulas exibidas; mudanças da base exigem nova conferência. A cópia JSON preserva essa confirmação.

- O cartão de Infrequência do Painel usa os limites configurados na Gestão, com padrão de 10% e 20%. A seção Infrequência do Painel aceita dois inteiros de 0 a 100, exige atenção menor que crítica e entra no rascunho único, na revisão por seção, na auditoria e na cópia de segurança. O card e as linhas de referência do resumo semanal usam os valores; Relatórios, FrequenciBI e benefícios continuam com percentuais brutos. A barra tem nome acessível e `aria-valuetext`, e o estado sem chamada salva mostra Sem dados. A decisão está na ADR-059.

- Configurações usam um rascunho único que reúne recursos, origem, notificações globais, acesso dos diretores, ordem do almoço, benefícios, justificativas, liberadores, feriados e chaves do BI. Catálogos deixam de gravar a cada edição: o diálogo de revisão mostra as seções e o salvamento envia um único lote atômico, com revisão otimista por seção e conflito 409 sem gravar nada. Chaves do BI pedem a senha no lote e o segredo aparece uma única vez. Novas rotas `GET /api/configuracoes/completo` e `POST /api/configuracoes/lote`; a migração `20261024123045_revisoes_catalogos` acrescenta `atualizado_em` a justificativas, liberadores e chaves do BI.

- Todas as telas ganham o botão Atualizar tela no cabeçalho, que recarrega só a visão ativa e preserva filtros. Com rascunho pendente, orienta a salvar ou descartar antes de atualizar. O FrequenciBI usa o mesmo botão no desktop e Minhas turmas repete no cabeçalho do diretor.

- A barra de salvamento da Chamada passa a ocupar a largura da coluna direita no desktop, abaixo dos controles, e a flutuar no rodapé do celular. Salvar abre uma confirmação com o resumo de faltas, justificadas e presentes. O desbloqueio da chamada e a liberação do sábado letivo usam confirmação com botões.

- Saídas e Entradas, o salvamento da Chamada Parcial, as justificativas antecipadas, a desativação e reativação de aluno e a aplicação de origem em massa passam a pedir confirmação explícita antes de gravar.

- A criação de chave do FrequenciBI usa os seletores próprios de data e hora, lado a lado, no lugar do campo nativo. O escopo abre por um botão recolhível com resumo das séries, turmas e bases escolhidas.

- Ativação e envio automático das três planilhas entram no rascunho único e são gravados no lote. Estrutura, mapa, modo completo e visibilidade mensal continuam imediatos porque dependem de leitura ou ação no Google.

- A atualização global preserva os dados sem conexão e oferece Tentar novamente em falhas que chegam ao botão. Os botões locais de atualizar resumo, histórico, relatório, consulta, lista e saídas deixam de ser sempre visíveis. As barras compactas alinham à direita já a partir do layout com barra lateral, em 1024 px.

- Backup externo usa rclone fora da aplicação, com origem e destino configuráveis e sem SDK de provedor. Produz ZIP AES-256 com manifesto versionado, nomes genéricos e hashes SHA-256, relê a cópia antes de confirmar e conserva versões anteriores. Workflow diário às 02h17 de Fortaleza usa repository secrets, configuração temporária privada e limpeza final, com execução manual e concorrência sem cancelamento. Também permite executor próprio. Sem secrets, a agenda falha explicitamente; nenhum envio ocorre no deploy da aplicação. Chaves, monitoramento e retenção seguem sob controle da escola.

- Horários mostra, na consulta diária, a ordem das turmas no almoço do dia da semana, com o horário de cada turma quando definido e a turma consultada em destaque. A administração define a ordem de segunda a sábado em Gestão, Configurações, Horários, seção Ordem do almoço: adiciona, sobe, desce e tira turmas, informa o horário opcional, salva ou descarta o dia e copia a ordem para os outros dias. Nova tabela `ordens_almoco`, rotas `GET /api/ordem-almoco` e `PUT /api/ordem-almoco/{dia}` e a ordem na cópia de segurança.

- Gestão permite configurar Aulas por dia em cada benefício, com sugestão inicial de nove e campo vazio para seguir a grade. A projeção considera somente os dias com aulas, respeita feriados e desistência e preserva chamadas salvas. API, alerta e cópia JSON incluem a carga diária opcional.

- Chamada mostra um botão de alerta na linha do aluno, depois dos círculos de F e FJ do mês, quando as faltas passam do limite da regra de algum benefício ativo. O painel do botão lista cada benefício com as faltas contadas, as aulas do mês, o limite e o tratamento das faltas justificadas. As regras são configuração, sem nome de benefício nem percentual no código: a administração cria, edita, ativa, desativa e exclui benefícios em Gestão, Configurações, Benefícios e frequência mínima, com percentual mínimo de frequência e a escolha de contar ou não as faltas justificadas, e a Chamada relê os alertas na hora. Nova tabela `beneficios_frequencia`, com a regra do incentivo-frequência do Pé-de-Meia (80%, sem contar justificadas) como linha inicial editável, cópia de segurança dos benefícios e rotas `GET` e `POST /api/beneficios-frequencia`, `PATCH` e `DELETE /api/beneficios-frequencia/{id}` e `GET /api/frequencias/alertas-beneficios?mes=AAAA-MM`. A regra e a decisão estão em `docs/beneficios-frequencia.md` e na ADR-049.

- Lista de saídas do dia ganha o botão Desbloquear e Bloquear, como na Chamada. A lista abre bloqueada, sem o botão de remover, e só o desbloqueio mostra a lixeira de cada saída. Trocar de dia bloqueia de novo. O registro de novas saídas não muda. O bloqueio é só da interface e não altera a API.

- Planilha de saídas cria abas de consulta com apenas o nome da turma, com atualização automática a partir da origem, cabeçalho verde e alunos em ordem alfabética. Turmas cadastradas e presentes no histórico recebem abas sem copiar ou apagar registros; consultas existentes e abas manuais são preservadas. Consultas com o prefixo da origem são renomeadas no próximo envio.

- Planilha de saídas agrupa os registros por turma e aluno, com desempate por data. Envios manuais e automáticos movem linhas completas criadas pelo app, preservando os demais campos e as posições de linhas manuais. Um envio sem registros novos também organiza a aba existente.

- O marcador P da Chamada passa a usar verde no texto e na borda, com fundo suave, no mesmo padrão dos indicadores de presença da aplicação.

- Chamada remove a orientação repetida abaixo dos alunos e simplifica a barra de salvamento para uma linha, com status curto, botão Salvar e descarte por ícone com confirmação. O horário salvo, os avisos de falha e conflito e as áreas de toque são preservados.

- Chamada apresenta linhas com fundos alternados, sem busca ou contagem de alunos no cabeçalho. Na chamada bloqueada, faltas comuns deixam de mostrar o seletor de justificativa; faltas justificadas mantêm o motivo. O acumulado passa a considerar apenas o mês consultado, preservando o histórico dos relatórios.

- Círculos das turmas ficam menores, limitados a 64 pixels, preservando área confortável de toque. Os anéis passam a ter oito segmentos mais espessos, verdes após salvar a chamada.

- Turmas da Chamada passam a usar círculos compactos, somente com o nome e anel verde após salvar a chamada. A seleção mantém contorno azul, pendências e estados neutros continuam identificados, e os percentuais permanecem nos cabeçalhos de série e em Turmas.

- Chamada agrupa as turmas dentro de cada série em um painel recolhível chamado Turmas. O cabeçalho mantém porcentagem geral e barra em degradê; abrir e fechar preserva a seleção, os rascunhos e os percentuais por série e turma, com acesso por toque e teclado.

- Chamada reúne as séries em um único seletor fino, com extremidades arredondadas e porcentagem dentro. A escolha fecha a lista e mostra abaixo as turmas com barras de progresso, preservando seleção, cores, rascunhos e acesso por toque e teclado.

- Seletores da Chamada passam a usar retângulos com cantos arredondados, nome, porcentagem e barra de progresso, sem contagem visível de alunos. A série avança conforme as turmas são salvas; cada turma indica pendência ou conclusão. Seleção azul, temas, teclado e estados neutros permanecem acessíveis.

- Chamada Parcial agenda justificativas por início e fim com o catálogo da Chamada e calendário futuro exclusivo. Períodos de até 31 dias pulam domingos e feriados e recusam sobreposição sem gravar parte do lote. Motivos aparecem na primeira Chamada e corrigem apenas o aluno em chamadas salvas, com revisão e histórico preservados. A confirmação manual passa a se chamar Registro na SEDUC. A cópia JSON preserva os novos registros.

- A série selecionada na Chamada recebe anel externo azul de 2 pixels, com foco de teclado destacado e respeito ao alto contraste, preservando as cores dos segmentos de progresso.

- Seção Proteção de dados e LGPD em Sobre, com aprovação institucional e consentimento informados pela escola, salvaguardas existentes, orientação para solicitações e link para o tratamento dos dados.

- Configuração assistida da planilha de frequência, com diagnóstico mensal somente de leitura, acesso à conexão, revisão das turmas e do mês e situação da sincronização. A conferência distingue estrutura pronta de frequências efetivamente enviadas e mantém a prévia antes de gravar.

- FrequenciBI permite personalizar os painéis predefinidos, atualizar visões salvas, recuperar a análise do Explorador e escolher paleta, valores, legenda e dimensões. Atalhos de período usam o fuso da escola; painéis mantêm recortes independentes e a edição se adapta ao celular.

- Presenças parciais (S) visíveis no Painel, no Resumo dos Relatórios e no resumo do período personalizado, com coluna própria na tabela diária; nenhum dia volta a zerar em silêncio.

- FrequenciBI em `/bi`: painel curado, explorador com dez visualizações, painéis personalizáveis por toque e teclado, comparações, metas, notas, destaques locais e dicionário. Chave independente da sessão; preferências locais e retratos offline identificados, com importação e exportação de configurações sem segredo, CSV e PNG confirmados e limpeza por chave.

- FrequenciBI recebe leitura escolar paginada por chave independente da sessão, com escopos por série, turma, período e base. Gestão administra criação, edição, rotação, revogação e histórico das chaves, com senha e auditoria; segredo aparece uma vez e permanece fora da cópia escolar.

- Administração edita a turma selecionada diretamente em Horários, com o cadastro existente e edição rápida de disciplina ou janela pela grade. Toda gravação depende de ação explícita; edição rápida e cópia entre turmas têm conferência antes de salvar. A cópia preserva aulas ativas e desativadas, recusa ordens repetidas sem gravar parte da grade e mantém faltas e histórico. Gestão conta apenas as aulas ativas e confirma a ativação ou desativação.

- Sincronização dos feriados do ano em Gestão, Configurações, Escola, Calendário letivo. A consulta lê todas as páginas da base configurada e grava as datas no calendário. O botão fica bloqueado depois da gravação; uma nova sincronização exige a senha do administrador. Sem feriados importados, o botão permanece ativo. Datas com chamada salva e feriados cadastrados à mão são preservados.
- Horários no menu, após Chamada, com consulta semanal por turma e dia e visualização da semana completa. Gestão > Turmas configura ordem, início, fim, dias e disciplina por dia, reutilizando as aulas existentes, sem nomes de professores. A migração adiciona o mapa de disciplinas vazio às aulas; cópias JSON antigas continuam aceitas.

- Calendário letivo anual em Gestão, Configurações, Escola, com feriados por data e nome para todas as turmas. Feriados bloqueiam Chamada e Chamada Parcial, inclusive sábados liberados, deixam a cobertura neutra e suspendem avisos escolares. Datas com frequências salvas são recusadas sem alterar o histórico; a cópia JSON preserva o calendário por mesclagem. Abas mensais omitem feriados e só retiram colunas próprias após conferir ausência de valores, fórmulas e notas.

- Chamada permite desbloquear um sábado letivo por turma e data com as aulas ativas, sem alterar a grade semanal. A liberação acompanha rascunhos e chamadas salvas, mantendo justificativas, frequência parcial e travas de revisão. Sábados com chamada salva são enviados e preservados nas abas mensais; domingos e sábados sem registros continuam fora.

- Seletores circulares de séries e turmas na Chamada: pendência em vermelho, conclusão em verde e anel por série com fatias proporcionais aos alunos. O progresso acompanha a data consultada e o salvamento, trata rascunhos e conflitos como pendência e mantém estado neutro em falhas ou turmas sem participantes. Rótulos usuais de ano aparecem como série no seletor.

- Resumo dos Relatórios: três botões escolhem o ranking de alunos com mais faltas no mês, Todas as faltas (F + FJ, o padrão), Sem justificativa (só F) e Justificadas (só FJ), com os filtros de mês, série e turma e o detalhe de F e FJ por aluno.

- Painel externo aceita links privados do Zoho Analytics, além do Looker Studio, com rótulos neutros, guia de conexão à planilha de indicadores e validação restrita do endereço da visualização.

- Painel externo no Google Looker Studio: Gestão prepara uma planilha exclusiva com indicadores agregados de frequência, saídas e entradas, chamada parcial e RS, sem nomes ou textos livres; atualização manual e automática, recuperação de criação incerta e guia para conectar o relatório privado.

- Documentação interativa da API em `GET /api/docs` com Swagger UI, especificação OpenAPI 3.1 em `GET /api/docs/openapi.json` e referência em Markdown em `GET /api/docs/api.md`, com `operationId`, descrições, exemplos e erros por operação.

- Lint da especificação OpenAPI com Redocly CLI (`pnpm run lint:api`) no workflow de qualidade, com o ruleset em `redocly.yaml`.

- Índice `public/llms.txt` para agentes de IA, com o contrato, a referência e a orientação de uso seguro.

- Descoberta do índice para agentes de IA na raiz anônima: link oculto com o domínio que atendeu a requisição, `rel=alternate` no HTML e cabeçalho `Link` da resposta; o `robots.txt` libera a raiz, o `llms.txt` e a documentação da API.

- Tela de entrada com os links do repositório no GitHub e da documentação da API, e diálogo Sobre com os desenvolvedores, o repositório, a instituição e a licença, também aberto no menu lateral e na tela do diretor de turma.

- ADR-043 sobre a documentação interativa e o CSP por URL.

- Semente de demonstração ampliada para um ano letivo: nove turmas (1º ao 3º ano, A a C), 35 a 50 alunos por turma, grade de tempo integral com nove aulas, chamadas e faltas em cauda longa com crônicos, episódios e justificativas, saídas, entradas, frequências parciais, feriados e recessos do calendário e diretores de turma de exemplo. A semente é determinística, com perfis de volume (`SEED_PERFIL`), parâmetros (`SEED_ALUNOS`, `SEED_DIAS`, `SEED_ANO`, `SEED_SEMENTE`) e limpeza seletiva (`pnpm run seed:limpar`).

- Capturas do README com dados: o Painel e a Chamada passam a exigir a semente aplicada e a mostrar o último dia letivo com chamada, e entram o Resumo dos Relatórios, as Saídas e entradas e a aba Turmas da Gestão.

- Capturas do README com dados: o Painel e a Chamada passam a exigir a semente aplicada e a mostrar o último dia letivo com chamada, e entram o Resumo dos Relatórios, as Saídas e entradas e a aba Turmas da Gestão.

### Alterado

- Chamada Parcial fica mais compacta: as linhas alternam o fundo, como na Chamada, e o traço some quando a chave Registro na SEDUC não se aplica. No celular, nome e situação ficam à esquerda e Editar à direita, e a chave só ganha linha própria quando aparece, o que reduz a altura de cada aluno sem ela à metade. No desktop, as colunas continuam alinhadas.

- O desbloqueio de chamada salva e a liberação de sábado letivo usam confirmação simples, sem pedir a senha da conta. A rota `POST /api/conta/confirmar-senha` foi removida; as demais proteções por senha permanecem.

- O resumo semanal inteiro passa a usar uma superfície única, com o cabeçalho como faixa superior e as seções internas como subpainéis com borda. O cabeçalho tem ícone, título, período, descrição, selo Somente leitura e horário de atualização; no celular, os metadados ocupam a largura e alinham à esquerda, sem cortar o selo.

- O diálogo Sobre ganha folha inferior no celular, cabeçalho com marca, escola e descrição curta, cartões de Privacidade e LGPD, Projeto e Licença, com salvaguardas em linhas, ações de largura total, desenvolvedores em chips, versão no rodapé e coluna mais larga no desktop. A aprovação institucional e o consentimento deixam de ser exibidos.

- A entrada troca os três destaques por chamada em poucos toques, resumo semanal e funcionamento offline, com título e descrição. Os destaques ficam apenas no desktop.

- O `docs/lgpd.md` é corrigido para refletir o Sobre atual, as notificações push, as chaves do FrequenciBI, as entradas atrasadas e a situação do painel externo legado.

- A atualização das telas deixa de recarregar o resumo de forma visível. Os resumos semanais mantêm conteúdo, foco, rolagem e seções abertas durante a consulta, mostram carregamento apenas ao trocar de semana e preservam a frequência quando uma consulta extra falha. O Atualizar tela continua sendo o único botão, agora acompanhado do rótulo Atualizado às HH:MM no conteúdo. O Painel do dia mantém o ciclo de sessenta segundos e o resumo usa dois minutos.

- Diretórios reorganizados para reduzir listas extensas na raiz: `tests/unidade` e `tests/ponta-a-ponta` agrupam as suítes por área, `components/gestao` passa a ter `abas`, `cadastros`, `configuracoes` e `planilhas`, os adaptadores do Google ficam em `src/infra/google`, e `scripts` passa a ter `administracao`, `banco`, `backup`, `assets`, `github` e `seed`. As visões foram renomeadas para `entrada`, `chamada`, `chamada-parcial` e `movimentacoes`, com `historico` dentro de `relatorios`.

- O README deixa de exibir as capturas em tamanho natural. A entrada usa duas miniaturas com largura controlada, cada uma com link para o arquivo completo, e as demais imagens ficam na galeria em `docs/imagens/README.md`. Um teste limita largura, existência e peso dos arquivos.

- Rolagem no celular deixa de executar JavaScript a cada evento: a posição é lida uma única vez ao sair da visão. O indicador de abas passa a usar `transform` em vez de animação de layout, as listas deixam de fazer aparição com Motion, e os grupos longos usam `content-visibility` com tamanho intrínseco reservado. `scrollbar-gutter` e `overscroll-behavior` estabilizam os painéis.

- Interface revisada de ponta a ponta, com foco em consistência e uso no celular: login com favicon e conteúdo centralizado; conta em menu flutuante, com o tema no desktop; Painel com um gráfico por vez, seletor e setas, sem rolagem lateral; Chamada com alerta de benefício em popover e ações empilhadas; Chamada Parcial em tabela compacta; Saídas e Entradas com formulário em grade e envio único; Relatórios abrindo em Resumo e Grade com título; Gestão com descrições nas seções recolhíveis; FrequenciBI com título centralizado, seletor de seção e Mais ações no celular. Configurações de recursos e origem passam a usar rascunho local, confirmação explícita e revisão otimista, com `atualizadoEm` na API e resposta 409 em conflito.

- Cobertura do dia no Painel troca o anel por uma barra horizontal verde sobre fundo vermelho suave, com percentual em destaque e espaço entre os elementos. A contagem de alunos deixa de aparecer no cartão, mas segue disponível ao leitor de tela; pendências e estados sem alunos são preservados.

- Painel posiciona o cartão Cobertura do dia ao lado do cartão Infrequência no topo da tela, acompanhando a série do cartão ativo ou a escola inteira, e mostra a palavra alunos ao lado da quantidade nas legendas dos gráficos diários.

- Alerta de frequência dos benefícios fica mais compacto, com percentual estimado e mínimo em destaque, faltas em aulas, limite e excesso. Mantém a indicação resumida de justificadas e preserva o cálculo mensal.

- Envio da chamada à planilha depois de salvar fica cerca de duas vezes mais rápido e faz a metade das requisições ao Google. O servidor guarda em memória o token de acesso até perto do vencimento, em vez de renová-lo a cada ação. O envio automático monta o plano uma vez sob a trava da frequência, sem a segunda simulação que só comparava o hash, e a releitura depois de criar a coluna do dia usa uma ação só. O envio com coluna nova passa de 22 etapas sequenciais, com 7 renovações de token e 14 leituras, para 11, com 10 leituras; o teto local de 45 leituras por minuto passa a comportar cerca de quatro envios e meio, contra três. Numa medição com o Google simulado a 150 ms por requisição e sem o teto local, uma turma chega à planilha em 1,7 s, contra 3,4 s, e três turmas salvas em sequência em 5,2 s, contra 10,3 s. A releitura antes do lote, o registro `PARCIAL` antes da escrita e a recusa de plano inseguro continuam iguais. A decisão está na ADR-052.

- Ícone do aplicativo novo, em duas cores sólidas, verde da marca e branco: um aluno de mochila entra entre as duas folhas abertas de um portão em arco, e um pé de oiti de copa grande fica ao lado, sobre fundo verde uniforme. O desenho vem da conversão em SVG da imagem de referência da revisão, usada como traçado sem retoques de forma, e fica em `design/icone/mestre.svg` com fundo sangrado e tudo o que importa dentro da zona segura do recorte redondo do Android. Os PNGs `any`, `maskable` e o ícone da tela inicial do iOS saem dele por `pnpm run icones:gerar`, e o favicon vetorial em `src/app/icon.svg` usa o mesmo traçado com contorno branco mais grosso, para 16 e 32 pixels. Os ícones `any` passam a ter cantos arredondados transparentes, no lugar do canto branco. A versão do service worker sobe para renovar o cache.

- Chamada e Chamada Parcial deixam de mostrar o número do aluno à esquerda do nome, o que libera espaço para os nomes no celular. A lista continua na ordem da chamada.

- Seletores da Chamada mais compactos, com seleção discreta e anéis que mantêm os segmentos por turma mesmo em 100%. As fatias concluídas ficam verdes e as pendentes vermelhas.

- Chamada Parcial volta à barra lateral, logo abaixo de Chamada, com seleção e aviso de alterações próprios no desktop e no celular.

- Painel externo sai da Gestão, mantendo o acesso ao FrequenciBI na navegação lateral.

- Painel, gráficos no celular: duas setas acima dos cartões, à direita, voltam e avançam um gráfico, com bloqueio nos extremos e sem cobrir os textos, sem criar seletor nem botões novos. Os gráficos vizinhos ao em exibição montam em tempo ocioso e a leitura da posição durante o deslize deixa de medir o layout e de criar temporizadores a cada evento, o que reduz os picos de quadro na troca de gráfico. Em medição com o processador 4 vezes mais lento (8 passadas frias de cada versão no Chromium), as tarefas longas caíram de 15 para 6 e o tempo de script, em mediana, cerca de 21%.

- Relatórios, Por aluno: a lista se agrupa em séries e turmas recolhíveis, com a contagem de alunos e os totais do mês na turma, e os seletores de série e turma dão lugar aos botões Série e Turma, que recolhem ou expandem todos os grupos do nível. A busca mantém abertos os grupos com resultado. O novo botão Emitir relatório fica ao lado, por enquanto só com um aviso de que a geração do relatório em PDF virá em breve.

- Horários: a edição passa para Gestão, Configurações, categoria Horários, e a aba Horários fica só para consulta, inclusive para a administração. Intervalo da manhã (09:00 às 09:20), almoço (11:50 às 13:00) e intervalo da tarde (14:40 às 14:55) aparecem como linhas na ordem do horário, na consulta diária, nos cartões por dia e na tabela da semana, no lugar do cartão separado do almoço.

- Consulta diária de Horários separa Manhã e Tarde em botões, com intervalo de almoço das 11:50 às 13:00. A edição bloqueia a troca de turno sem desativar o formulário; aulas cadastradas no intervalo continuam acessíveis e a semana completa permanece disponível.

- Gerenciamento de dependências migrado de npm para pnpm, com o `packageManager` fixado, `pnpm-lock.yaml` versionado e `pnpm-workspace.yaml` autorizando os scripts de build; `pg` passa a ser declarado e o estágio de execução do Dockerfile usa as dependências de produção do pnpm.

- Buscas de Alunos, Gestão, Chamada, Chamada Parcial e Grade reutilizam nomes e agrupamentos; a Gestão preserva os controles das linhas mantidas ao filtrar, relatórios por aluno não recalculam o mês a cada tecla, e a troca do ranking mantém os indicadores já calculados. Painel e Grade suspendem consultas ocultas e retomam ao abrir, preservando filtros. Seletores de horário rolam apenas as opções, listas buscáveis agrupam ajustes do teclado por quadro e confirmações ficam roláveis em telas baixas.

- No celular, o seletor de tema passa do menu lateral para o cabeçalho, ao lado do sino de notificações, e o menu lateral fica mais estreito (15 rem no máximo, antes 20 rem). No desktop, o seletor continua no cartão da pessoa, na barra lateral.

- Menu lateral do celular abre, fecha e troca de tela sem engasgos. O estado aberto fica num componente próprio, sem renderizar as telas montadas a cada toque; o painel lateral fica opaco e sem desfoque; o véu deixa de usar a trava de rolagem do Radix, que recalculava o estilo do app inteiro; e a nova tela renderiza depois do fechamento. Num celular emulado com CPU 4× mais lenta, a maior tarefa longa ao abrir cai de cerca de 230 ms para nenhuma.

- Navegação no celular passa da barra inferior para um menu lateral aberto pelo cabeçalho, com as mesmas seções, permissões e ações de conta da barra lateral do desktop. O menu reúne perfil, tema, senha, notificações e saída, fecha ao selecionar, usar Escape, tocar fora ou ampliar para desktop, e mantém foco, áreas seguras e rolagem própria. Chamada Parcial continua acessível somente pelo ícone da Chamada.

- Chamada bloqueia todo sábado por padrão, também quando a turma tem aula no sábado na grade, e só o botão Sábado letivo libera a chamada daquela turma e data; chamada salva e rascunho recuperado mantêm a liberação. A regra é da interface: a API não muda.

- Chamada Parcial deixa de ter item na navegação e passa a abrir por um botão só de ícone na linha do Resumo da Chamada, à direita do Desbloquear. A visão, o estado e a confirmação de alterações não salvas não mudam, e o botão Chamada da navegação fica destacado enquanto ela está aberta.

- Chamada: o botão Desbloquear (ou Bloquear) passa para a linha do Resumo, à direita dele, e o quadro com "Chamada bloqueada" e a frase de apoio deixa de aparecer. A lógica do bloqueio e o rótulo acessível do botão não mudam.

- Legendas dos gráficos diários mostram apenas o total de alunos em uma caixa com cantos arredondados; a cobertura completa permanece no nome acessível e no detalhe por apontamento. Círculos de quantidade e distribuição das faltas recebem fundo vermelho do tema, também no gráfico personalizado.

- Anel de cobertura das chamadas mostra uma fatia por turma com alunos ativos, proporcional ao tamanho da turma: verde para chamada salva e vermelho para pendente. Ao concluir todas, o anel fica inteiramente verde, sem divisões; o estado de cada turma também fica disponível para leitores de tela.

- Resumo do Painel concentra a infrequência do dia em um cartão e mostra Sem dados quando não há chamadas salvas. Cabeçalhos dos gráficos da escola e das séries deixam de repetir a quantidade de faltas já exibida nas roscas.

- Relatórios e Chamada Parcial deixam de repetir títulos e explicações na tela; os títulos permanecem acessíveis a leitores de tela. Chamada Parcial remove a contagem duplicada de registros e pendências e o rodapé de conexão da planilha. A posição na faixa de gráficos passa a ser anunciada somente por leitores de tela.

- Cobertura do dia no Painel passa a usar progresso circular, contagem compacta de alunos e status com ícones; turmas pendentes ficam recolhidas e podem ser consultadas por toque. A instrução de deslizar fica exclusiva para leitores de tela, e o aviso repetido de chamada bloqueada sai do fim da lista.

- Gráficos do Painel, Relatórios e diretores carregam Recharts sob demanda quando próximos da área visível; cartões fora de exibição aguardam a visita, com espaço reservado e falhas de download isoladas do restante da tela.

- Diálogo de envio à planilha (Relatórios, Grade, e Enviar todas as turmas na Gestão) mais enxuto: escolha de alcance em duas opções lado a lado, um único bloco por aba com os totais em caixas (sem zeros e com os dias resumidos), detalhes e opções recolhidos, e remoção de linhas e colunas sempre à vista (travada fora do modo completo), com as colunas de dia em caixas marcáveis (Marcar todas e Limpar).
- Saídas e entradas, Relatórios e Gestão: as informações de cada registro (por exemplo "Luto" e "O tio faleceu.", ou turma, horário e momento) aparecem em caixas arredondadas separadas, no lugar do ponto entre elas.
- Relatórios, Saídas e entradas, agrupamento Por aluno: o campo de busca por nome virou um seletor com a relação dos alunos da turma escolhida (ou de todas as turmas), com a opção Todos os alunos e filtro por texto na lista.
- Planilha de saídas passa a se chamar "Planilha de entradas e saídas" na Gestão, e a aba Entradas tem as mesmas sete colunas de Saídas (sem Código, com Responsável no lugar de Liberado por). Preparar e organizar a aba Entradas saíram da área Saídas e entradas e ficam nessa seção; preparar realinha a aba no formato anterior, preservando os registros.

- Textos de apoio mais curtos em Gestão, Alunos, Notificações, Saídas e Entradas; Relatórios por aluno deixa de repetir a descrição dos indicadores. Limites dos campos, rótulos acessíveis e orientações de privacidade e segurança permanecem disponíveis.

- CSP passa a ser montada por URL em `src/infra/csp.ts`, com `'unsafe-eval'` apenas na documentação interativa, exigido pela validação do "Try it out".

- O `postinstall` também copia os assets do Swagger UI para `public/vendor/swagger-ui`, e `@scarf/scarf` (telemetria transitiva) fica explicitamente negado nos scripts de instalação.

### Removido

- Os últimos arquivos locais do Apps Script saem do repositório: `gas/.clasp.json.example`, `gas/appsscript.json` e `gas/exemplos/payload.json`. A integração já havia sido substituída por OAuth e Sheets API; as ADRs antigas permanecem como registro histórico.

- Acabamento de vidro em toda a interface: desfoque, reflexos, brilho interno, transparência de superfície e gradientes decorativos. Superfícies, controles, botões, estados selecionados, roscas e camadas flutuantes passam a usar preenchimento sólido, borda de 1 pixel e raio único, com sombra apenas em diálogos, popovers, menus e toasts. A decisão está na ADR-054.

- Saiu mais cedo deixa de oferecer Gerar comunicado e o texto padronizado aos responsáveis, por orientação da coordenação.

- Integração por Apps Script, publicação manual, controles de token e endereço, rotas antigas e quatro campos do banco. As conexões existentes por Entrar com Google são preservadas; configurações do provedor antigo exigem seleção de arquivo pelo Google (ADR-033).

- Gradientes da interface (superfícies, controles, botões, estado selecionado e fatias das roscas): o acabamento de vidro segue o mesmo, com preenchimentos sólidos e brilho suave por sombra interna, e a classe sem uso `grafico-vidro` saiu da rosca do Painel.
- Resumo "Saídas por turma" e relatório semanal por aluno da aba Saídas; no lugar do resumo fica a lista simples das saídas do dia, com remoção para correção.

### Corrigido

- A fila de envios automáticos passa a gravar a intenção escolar na mesma transação da frequência, da justificativa aplicada à chamada, da saída e da entrada. Um dispatcher separado retoma intenções pendentes, distingue sucesso, falha de preparo, origem não processada e conferência de escrita incerta, mostra as pendências com ação e impede que uma reserva vencida finalize o item do novo dono. A decisão está na [ADR-074](docs/adr/074-outbox-escolar-e-conferencia-da-fila.md).
- As saídas antecipadas passam a guardar a turma e o retrato de aulas do momento, com confirmação explícita e auditoria quando a referência histórica não pode ser comprovada. A Chamada Parcial e os relatórios usam a turma histórica, e a conferência é recusada sem retrato confiável. A decisão está na [ADR-069](docs/adr/069-referencia-historica-saidas.md).
- O Nginx em modo HTTPS mantém a porta 80 para o desafio HTTP-01 do Certbot e redireciona as demais requisições para HTTPS, para a renovação continuar funcionando depois da troca de configuração.
- As rotinas da auto-hospedagem passam a exigir um projeto Compose explícito, conferir a identidade do daemon, do projeto, dos serviços e das montagens persistentes e serializar operações do mesmo projeto por uma trava derivada dessa identidade. A instalação inicial é conferida antes da primeira subida e adotada explicitamente depois dela. A atualização só aceita backup remoto com `verificadoRemoto` booleano `true`. A decisão está na [ADR-067](docs/adr/067-identidade-operacional-e-travas.md).
- O chart Helm passa a exigir backup confirmado antes de upgrade e rollback, reinicia os Pods quando ConfigMap ou Secret mudam, separa os PVCs do backup do banco e das planilhas e define o fuso dos CronJobs. A decisão está na [ADR-068](docs/adr/068-kubernetes-backup-e-rollout.md).

- O botão do menu lateral deixa de manter o contorno verde ao fechar por toque ou clique. O foco retorna ao botão, com destaque preservado ao navegar ou fechar pelo teclado.

- As abas mensais da chamada mantêm os dias em ordem cronológica após envios retroativos, inclusive datas liberadas depois de feriado. Preparar o mês novamente corrige colunas já fora de ordem, preservando registros, fórmulas, notas e posições finais das colunas manuais.

- O seletor passa a limitar a lista à altura disponível e a rolá-la, para que uma opção fora da primeira tela continue alcançável. Antes, a lista era cortada e o clique não chegava nela.

- A Chamada Parcial mostra D para o aluno desistente, como a Chamada, no lugar de Presente. A rota de registros personalizados devolve a marca D com a descrição Desistente para quem segue na lista gravada da chamada, e a planilha da Chamada Parcial passa a receber Desistente em vez de Dia inteiro. O desistente também não pode mais ser editado pela Chamada Parcial.

- Um conflito de serialização numa consulta SQL direta, como em Reorganizar turmas, volta a ser repetido automaticamente. Antes, o Prisma o entregava embrulhado no código P2010, a transação não era refeita e a resposta era 500.

- O selo Somente leitura do resumo semanal deixa de ser truncado e fica alinhado à esquerda no celular, sem estouro horizontal do cabeçalho.

- Saídas e Entradas deixa de aceitar novos registros no domingo. A API responde 400 com a mensagem Domingo não tem aula, enquanto a consulta e a remoção de registros históricos de domingo continuam disponíveis. A lista do domingo mostra todas as turmas e não exibe o formulário.

- O favicon vetorial volta a usar o mesmo enquadramento do mestre e dos PNGs. A composição deixou de ser ampliada e o contorno extra do retângulo externo saiu, eliminando a linha vertical na borda direita e o deslocamento do desenho.

- Erros 4xx de catálogo deixam de mostrar "A chamada foi salva em outro aparelho" e a dica genérica de internet. Justificativa e responsável em uso ganham título próprio e a contagem de registros; a dica de rede fica restrita a falha de conexão ou de servidor.

- A busca exibe apenas o botão próprio de limpar; o X nativo do navegador deixa de aparecer ao lado.

- No celular, a marca e o título da entrada ficam centralizados no cartão, alinhados ao formulário, e o seletor de tema permanece no canto.

- Alerta de benefícios atualiza o percentual mensal ao cadastrar, remover ou sincronizar feriados do mês pela Gestão, sem recarregar o aplicativo. O cálculo usa o calendário mensal completo e os feriados já gravados pela integração existente.

- Chamada Parcial mantém Registro na SEDUC para presenças por turno ou aulas específicas e presenças parciais da Chamada, além das justificadas. Os filtros de pendências e confirmações seguem a mesma regra; corrigir o registro continua exigindo nova conferência.

- Chamada volta a marcar a falta pelo toque na marca P, ou em qualquer ponto da linha fora do nome. O efeito de pressionar encolhia a área de toque da linha até o nome no meio do toque, e o celular descartava o clique. A linha mantém a área inteira durante o toque.

- O alerta de frequência dos benefícios explica a conta em aulas e em dias: faltas, equivalente aproximado, aulas previstas, dias letivos, limite, margem até o limite e frequência projetada. Quando um dia salvo tem outra quantidade de aulas, o painel avisa que o total pode não ser os dias vezes a carga. Os contadores F e FJ continuam em dias. O cálculo permanece em horas letivas, as faltas justificadas seguem desconsideradas por padrão e a média anual do Pé-de-Meia não é verificada.

- Alerta de benefícios estima as aulas de chamadas antigas sem retrato pela grade da turma da chamada, em vez de contar zero e distorcer o limite. O painel distingue dias de falta dos contadores e aulas perdidas do cálculo, identifica a projeção mensal e o tratamento de justificadas como configuração, sem afirmar perda do benefício.

- Planilhas, envio da frequência: a prévia lê as abas do envio em lote, as leituras esperam a fila e o limite do Google com pausa crescente, e a prévia, o envio manual e a fila automática não consultam a planilha ao mesmo tempo. Célula já preenchida com a mesma marca sai das pendências. Divergência continua pendente e não é sobrescrita. Limite antes da escrita pede nova tentativa, em vez de confirmação perdida.

- Saídas: com a leitura do dia falhando, a lista deixa de exibir as saídas do dia anterior sob a data escolhida; a mensagem de falha aparece sozinha, com o dia vazio.

- Gestão, planilhas: o tempo restante do modo completo acompanha o relógio do navegador minuto a minuto e não depende mais do relógio do servidor na primeira pintura.

- Chamada Parcial exibe Registro na SEDUC somente para faltas com justificativa e aplica a mesma regra aos filtros de pendência e confirmação. A mensagem de lançamento pendente deixa de ocupar as linhas dos alunos; confirmações anteriores e observações permanecem preservadas.

- Painel, gráficos no celular: o deslize para os lados que começava sobre um campo ou botão do cartão, como no gráfico personalizado, não movia a faixa, que voltava ao cartão de origem e dava a impressão de engasgo ao tentar voltar. O arrasto horizontal passa a valer como gesto pelos eventos de toque, e o teste de navegador cobre o deslize iniciado sobre o seletor de data.

- Conferência do mapa de frequência vinculada ao arquivo, credencial, revisão e estrutura lida, impedindo salvar leituras antigas ou adulteradas. Trocar de arquivo desliga a automação e encerra o modo completo; habilitar o envio automático exige configuração válida.
- Confirmações de frequência em abas antigas passam a identificar arquivo e aba estável. Trocar de planilha ou recriar uma aba com o mesmo nome mantém os dias pendentes no destino novo; sucessos antigos sem identificação exigem nova conferência conservadora, preservando o histórico.

- Organização das abas sem mês mostra aluno, data e células das pendências, permite conferir homônimos, incluir linhas de alunos históricos e escolher marcas divergentes com nova prévia e senha administrativa. Códigos estáveis reconhecem nomes corrigidos; destinos únicos sem código também são aceitos, sem associar códigos diferentes.

- FrequenciBI repete de forma limitada a conferência de acesso após falhas temporárias de rede, sem repetir recusas de chave ou limites de consultas. Falhas de revalidação também ficam visíveis durante uma consulta aberta.

- FrequenciBI corrige categorias duplicadas, ordem semanal, taxas por aluno, cobertura restrita ao escopo e atualização da comparação. Tabelas ajustam a paginação, mapas de calor preservam células após o centésimo grupo, séries mantêm lacunas sem base e PNG inclui legenda e resumo. A impressão aguarda os gráficos fora da tela.

- Retirada de abas antigas identifica as células com totais calculados e notas e mantém o botão de conclusão visível. A confirmação pode descartar esses complementos com autorização explícita e senha administrativa, preservando as frequências nos meses e bloqueando fórmulas em nomes ou datas. A prévia também vence quando notas ou fórmulas mudam sem alterar o resultado exibido.

- Histórico mensal da planilha permanece acessível, inclusive setembro e anos anteriores. A Gestão oferece links diretos por mês e turma e transfere as marcas das abas sem mês para os destinos preparados antes de retirá-las, com prévia, conferência de conteúdo e proteção contra divergências.

- Presenças omitidas no preenchimento inicial das listas históricas: a nova migração recupera alunos da turma de origem cadastrados até o salvamento ou a importação, sem reinterpretar chamadas posteriores nem remover faltas e confirmações. Os dias corrigidos ganham revisão e auditoria e ficam pendentes de reenvio às planilhas.

- Indicadores deixam de zerar quando a grade da turma ganha aulas depois do registro da chamada. Cada chamada guarda o retrato congelado das aulas previstas no dia, gravado no primeiro salvamento, e a derivação das marcas usa esse retrato em vez da grade atual; a migração reconstrói o retrato das chamadas existentes e o histórico não é reclassificado por edições de grade.

- Build da documentação interativa prepara o JavaScript e o CSS do Swagger UI também na Vercel, independentemente do postinstall em cache. A instalação usa a sintaxe do pnpm 12 e inclui as dependências de desenvolvimento; arquivos ausentes interrompem a compilação e o teste de navegador confere a renderização real da API.

- A documentação interativa deixa de repetir o título da API no topo da página: a descrição da especificação começa pela visão geral, e a guarda de unidade reprova a repetição do título.

- Horários no celular: o cartão do almoço deixava de aparecer inteiro ao rolar até o fim, com a borda inferior colada na borda da tela, e a página termina agora com folga. Semana completa e Editar horários passam a dividir uma linha, deixando a tela menos alta.

- As suítes usam o último dia com chamada como referência: os testes de entrega de push fixam o relógio em um dia útil, o contrato da agenda e o fluxo de desistência são ignorados aos domingos, e os cenários de ponta a ponta passam a usar o sábado quando hoje é domingo.

- O cenário de Calendário escolhe dias livres anteriores ao dia de referência: quando a execução cai em um dia útil, o feriado criado pelo próprio teste não desabilita o seletor de turma antes do clique.

- Feriado e chamada da mesma data salvos ao mesmo tempo não são mais aceitos os dois. As transações que gravam feriados (cadastro, remoção, sincronização e restauração da cópia) e as que salvam Chamada e Chamada Parcial travam a tabela de feriados antes de ler. Chamadas simultâneas continuam sem esperar umas pelas outras.

- A sincronização de feriados distingue a chave recusada da recusa da base: cada caso tem mensagem própria, e o motivo devolvido pela base entra no log sem repetir o token.

- Domingo não tem aula nem chamada. A API recusa salvar Chamada e Chamada Parcial em domingo, o calendário e as setas de dia da Chamada, da Chamada Parcial e do Painel pulam o domingo (aos domingos abrem no sábado anterior), a grade padrão de uma turma nova vai de segunda a sábado, a Gestão e a API de aulas não aceitam domingo e os lembretes de chamada pendente não o contam. Chamadas de domingo já salvas continuam nos relatórios e no histórico.

- Uma conferência concluída de saídas ou entradas libera a tentativa anterior mesmo quando as duas gravações caem no mesmo instante.

- Os anéis de cobertura usam título em uma linha, para a hidratação não descartar a página e o primeiro toque na navegação não se perder.

- A faixa de gráficos do Painel mantém o cartão em exibição quando a largura muda ou a visão é ocultada, inclusive ao passar do desktop para o celular e ao voltar de outra seção.

- Falha de leitura da Chamada mantém marcações e salvamento bloqueados em qualquer dia, preservando o rascunho local até uma consulta confirmada. Navegação e nova tentativa continuam disponíveis.

- Abas mensais novas recebem os alunos em ordem alfabética. Envios de frequência posicionam alunos novos e transferidos pelo nome, movendo a linha inteira com marcas, fórmulas e vínculo do aluno, e conservando as posições de cabeçalhos e linhas manuais sem identificação.

- A prévia de envio é recalculada ao marcar remoções ou mudar opções, preserva as seleções durante a releitura e impede envio do plano anterior quando a leitura falha. No modo completo, confere o período inteiro para listar alunos transferidos mesmo sem chamadas pendentes. O modo conservador oferece o atalho Conferir linhas da turma e bloqueia a seleção de remoções; pedidos com a janela expirada são recusados.

- Saídas e Entradas passam a proteger envios manuais e automáticos entre instâncias, registrar a tentativa antes da escrita e pausar a automação de destinos sem confirmação. A retomada exige conferência posterior do período, e a prévia de Saídas deixa de valer após trocar o arquivo Google. Contagens incompletas e perda da proteção não confirmam sucesso. Entradas permite registrar a conferência de uma prévia sem linhas novas pela própria tela.

- Busca nos seletores permanece aberta e focada ao digitar e abrir o teclado no celular, incluindo a seleção de aluno nos Relatórios. Mantém filtro, seleção por toque e teclado, com limpeza da busca ao reabrir.

- Preparar aba Entradas reaplica o padrão visual de Saídas nas abas existentes, preservando os registros, e remove Sheet1 somente quando estiver vazia e houver uma aba de saídas configurada no mesmo arquivo.
- Seletor de data mantém o selo Hoje na coluna lateral da Chamada no desktop e prioriza a data e o selo antes do ícone nas larguras compactas.
- Leituras da Sheets API com limite (429), falha do Google (5xx) ou sem resposta passam a responder `GOOGLE_TEMPORARIO` (502/503), e o Preparar mês interrompe o lote uma vez e oferece "Tentar pendentes", em vez de repetir a falha em cada turma.
- Chamada Parcial mostra presença ou motivo da justificativa sob o nome, em retângulo arredondado, sem a indicação de origem Chamada ou Personalizada. O texto inclui o complemento de Outros e preserva a identificação de turnos e aulas personalizados.

- Reconexão Google preserva arquivo, mapa mensal e preferências, após conferir o acesso à planilha existente. Preparar mês interrompe falhas comuns de autorização, permite retomar turmas pendentes e recupera o mês após o retorno do Google. Falhas externas não encerram a sessão do aplicativo.

- Chamada Parcial exibe a lista da turma na ordem da chamada normal, com registro por aluno, busca e filtros. A chave da Seduc fica bloqueada até salvar; remover a frequência parcial mantém o aluno na lista.

- Avisos no celular e tablet ficam abaixo do cabeçalho, respeitando a área segura e mantendo o novo botão Gestão acessível durante as mensagens.

- Leitura dos marcadores nativos de linha e coluna da Sheets API, preservando identificação do aluno e das dimensões criadas pela integração.

### Segurança

- O backup do banco passa a usar catálogo independente e recibos versionados, contando apenas cópias confirmadas na retenção e excluindo o remoto por membros exatos. A cifra valida o fingerprint do destinatário, usa home GPG curto e privado e cifra o dump em fluxo. A decisão está na [ADR-070](docs/adr/070-catalogo-e-recibos-de-backup.md).

- A suíte de ponta a ponta exige confirmação explícita e recusa banco ou aplicação fora dos hosts sintéticos antes de qualquer conexão.

- A atualização automática pelo cron fica desligada por padrão. A atualização exige backup remoto confirmado, aceita CA interna no healthcheck e confirma a migração externa quando `MIGRAR_NA_PARTIDA=false`.

- A restauração exige checksum, recusa migrações divergentes, recupera o destino no modo URL e usa a imagem registrada no estado.

- O backup das planilhas usa UID e GID configuráveis, aplica retenção e a imagem executa a rotina sem comando.

- Runtime, migração e backup conferem a identidade do banco e do schema antes de operar.

- O provisionamento do schema de preview deixa de usar senha padrão, separa as roles de migração e runtime e revoga PUBLIC dos objetos do preview.
- O FrequenciBI deixa de guardar a chave e os retratos por padrão. A persistência offline passa a ser opt-in, com validade de sete dias, expurgo no logout do aplicativo e limpeza restrita aos caches versionados do service worker. A Chamada mantém o rascunho quando a gravação ou o armazenamento local falham.
- A entrada HTTP passa a limitar o corpo JSON em leitura progressiva, agregar tentativas por origem, revalidar a conta na transação da sessão e redigir `code` e `state` do OAuth nos logs do Caddy. O logout só limpa o cookie depois do commit.
- Atualiza `fast-uri` para 3.1.9 e `minimatch` 10 para 11.0.1 por override do pnpm, corrigindo os alertas do Dependabot sem alterar as APIs consumidas pelo projeto.
- A validação de schema em pull request deixa de executar código com segredos de preview. A manutenção passa a ser manual, na main, com SHA ancestral confirmado e environment próprio.

- A administração não redefine mais a própria senha pela Gestão, o que dispensava a senha atual e permitia a quem tivesse só a sessão abrir a cópia completa, criar chaves do FrequenciBI e destravar o modo completo. A própria senha muda pela troca com a senha atual.

- Redefinir a senha de uma conta pela Gestão encerra todas as sessões e assinaturas de aviso dela, como já fazia a desativação, que passa a remover também as assinaturas. Antes, um acesso comprometido continuava valendo por até 30 dias depois da redefinição.

- A troca da própria senha confere a senha atual com até cinco tentativas em 15 minutos por conta.

- O limite de tentativas de entrada por dispositivo usa o último endereço de `X-Forwarded-For`, escrito pelo proxy, e não mais o primeiro, que o cliente podia trocar a cada tentativa.

- O PostgreSQL do Docker Compose é publicado só no loopback do host, sem expor a senha fixa na rede; em produção, o `AUTH_SECRET` de exemplo do `.env.example` é recusado na partida; a documentação interativa deixa de guardar no navegador as credenciais digitadas em Authorize.

- No FrequenciBI, chave com lista vazia de séries ou turmas recusa também os catálogos (justificativas, liberadores e feriados), e o CSV neutraliza fórmulas também nas células de lista.

- O teste das guardas da API passa a recusar rotas fora de `route.ts`, manipuladores exportados de outra forma, guarda só em comentário, guarda sem a recusa e server actions.

- Documentação LGPD alinhada ao código: código do aluno nas planilhas, terceiro arquivo com a frequência por aluno e dia, e-mails da equipe na auditoria, IP nas tentativas de entrada, nomes históricos retidos, exclusão de diretores e exportações do FrequenciBI sem ZIP.

### Adicionado

- Fila FIFO durável dos envios automáticos às planilhas (ADR-039): chamada salva, saída e entrada registradas entram na tabela `fila_planilha` antes da resposta e são processadas na ordem de chegada, um consumidor por vez, com retentativas (até cinco, com espera crescente) para falhas confirmadas, sem repetir envio sem confirmação. Agenda de cinco minutos pelo GitHub Actions (`fila-planilha.yml`, com `CRON_SECRET`) e seção Fila de envios automáticos na Gestão, com Processar agora, Descartar e Reenfileirar. Exige aplicar a migração `fila_planilha`.
- Botão único Reorganizar turmas em Gestão > Turmas: ordena os alunos ativos de todas as turmas por nome e renumera a chamada, com confirmação, preservação do histórico e inativos após os ativos.

- Navegação da planilha de frequência por mês: o preparo concluído mostra o mês escolhido e oculta outros meses e abas legadas vinculadas. Mostrar mês na planilha permite consultar meses anteriores e voltar ao corrente, preservando células, fórmulas e envios para abas ocultas.

- Abas mensais de frequência com nome do mês por extenso, sem Turma atual nem colunas de sábado e domingo. Preparar mês atualiza abas existentes preservando registros dos dias úteis e vínculos; envios mensais não recriam fins de semana. Preparo e envio compartilham proteção contra alterações simultâneas.
- Aba Saídas e entradas em Relatórios, com consultas por dia, semana de segunda a domingo e período personalizado, filtro por turma, totais e detalhes agrupados por turma. Preserva os registros de alunos inativos e a turma histórica das entradas.
- Agrupamento Por aluno em Relatórios, Saídas e entradas, com as saídas e as entradas de cada aluno no período, busca por nome e filtro de duas ou mais movimentações.

- Acabamento de vidro nas roscas do Painel, com reflexos discretos, centro circular, legendas legíveis e detalhes opacos, seguindo a tipografia e as cores da interface nos temas claro e escuro.

- Automação do schema de preview por pull request: o workflow cria, migra e remove `preview_pr_<n>`, mantém o fallback `preview` na `main`, oferece faxina semanal e, com token da Vercel, aponta a branch para o schema do pull request.

- Navegação dos gráficos no desktop com seleção direta e botões anterior e próximo, mantendo deslize e teclado.
- Resumo visual em Relatórios com filtros de mês, série e turma, comparação de infrequência entre séries ou turmas, evolução diária com tabela acessível e ranking de alunos por faltas. Dias sem chamada ficam sem taxa; carregamento e falhas não apresentam valores antigos.
- Configurações organizadas nas categorias Escola, Planilhas, Acesso e avisos, e Dados, preservando formulários e retorno do Google para a planilha correspondente.
- Largura máxima por tela no desktop, mantendo o conteúdo centralizado e evitando formulários e listas excessivamente esticados.

- Seletores de ano e turma da Chamada com hierarquia visual mais clara, contagens identificadas e acessíveis, áreas de toque maiores e seleção indicada por borda, fundo suave e ícone.

- Implantação em AWS, Azure e GCP com Terraform, com módulos em `infra/terraform/`, modo local nos emuladores do Floci, workflow `infra.yml` e documentação em `docs/implantacao-nuvem.md` (ADR-036).
- Sonda de prontidão em `HEALTHCHECK` na imagem Docker, usada pelo Docker e pelos emuladores de Container Apps.
- README reestruturado no padrão de repositórios de referência, com selos, sumário, demonstração, arquitetura, deploy, FAQ, suporte e créditos.
- Spec `tests/e2e/imagens.spec.ts` e comandos `capturas:readme` para gerar as capturas versionadas em `docs/imagens/`; capturas locais de validação passam a ficar em `docs/imagens/locais/`, fora do versionamento.
- Catálogo de etiquetas em `.github/labels.json` e script `npm run etiquetas:sync` para sincronizá-las pelo GitHub CLI.
- Workflow `etiquetas.yml`, que aplica etiquetas de área pelos caminhos e de tipo pelo título e valida título e etiquetas em pull requests.
- Templates de issue ampliados (Bug, Melhoria e Tarefa) e template de pull request com etiquetas, commits atômicos, ciclo de rascunho e uso de IA.
- Confirmação manual "Registrado na Seduc" por aluno e dia da chamada diária salva, com data e responsável, agora operada na Chamada Parcial. Correções desmarcam apenas os alunos afetados; confirmações são preservadas na cópia JSON (ADR-035).

- Chamada Parcial separada da chamada diária, com presença por turno ou aulas, revisão concorrente e confirmação manual "Registrado na Seduc". Correções reabrem a pendência; nomes históricos e confirmação entram na cópia JSON sem invalidar arquivos antigos (ADR-034).
- Terceira planilha Google para chamadas parciais, com aba própria, prévia obrigatória e atualização explícita somente de linhas identificadas pela integração.

- Envio automático à planilha ao registrar saídas e entradas, por interruptor em Gestão, Planilha de saídas (desligado por padrão): só acrescenta linhas, sem repetir depois de envio sem confirmação.
- Chamada com seletor segmentado de séries e as turmas da série ativa logo abaixo; a série e a turma escolhidas ficam em verde, tocar em outra série seleciona a primeira turma dela e tocar na ativa recolhe as turmas; na Gestão, as turmas específicas da origem ficam numa seção recolhível.
- Opção Todas as turmas para organizar a apresentação ou corrigir cabeçalhos e datas das abas vinculadas, com uma confirmação, andamento e resultado por aba. As operações seguem em sequência e identificam falhas sem repetir a escrita automaticamente.

- Organização visual das planilhas de frequência, saídas e entradas, com cabeçalho destacado, colunas ajustadas, quebra de texto e linhas alternadas. Abas existentes recebem prévia e confirmação administrativas, preservando dados e fórmulas; o provedor legado usa o script na versão 5.

- Rolagem lateral dos gráficos do Painel, com encaixe por cartão, posição atual, navegação por teclado e altura adaptável. Os cartões Escola, séries, Personalizado e Desistentes substituem os botões superiores; o formulário personalizado preserva o estado ao deslizar.

- ZIP protegido por senha em todos os downloads, com AES-256 no navegador, confirmação e nomes genéricos. Cópia completa exige novamente a senha da administração; CSV registra preparação na auditoria sem nomes ou conteúdo. Formatos originais continuam disponíveis por escolha explícita (ADR-031).
- Preferências de notificações por conta, resumo e novas chamadas para diretores, aviso de chamadas pendentes para a coordenação e administração, e configuração de tipos e horários na Gestão. Agenda periódica por GitHub Actions compatível com Vercel Hobby, com confirmações independentes por tipo (ADR-030).
- Notificações Web Push voluntárias por dispositivo para diretores de turma, com teste de envio, aviso diário das chamadas acompanhadas, controle por vínculo vigente e configuração VAPID opcional (ADR-028).

- Botão Personalizado no Painel, após as séries, com calendário de início e fim, filtros de série e turma e gráfico de infrequência para até 366 dias. A taxa usa apenas os registros de aluno por dia com chamada salva, incluindo F e FJ.
- Horário da saída no formulário Saiu mais cedo, com o mesmo conjunto de campos das entradas; a planilha de saídas passa a levar `HH:MM · Momento`.
- Seletor de horário próprio em popover, coerente com o calendário, em todos os campos de horário. As abas Saídas e Entradas ficam no topo da área e a aba escolhida vai para a URL.

- Formulário de entradas no padrão das saídas, com calendário brasileiro, momento da entrada, justificativa por tipo ou texto e responsável pelo registro do catálogo, separado da autoria autenticada. Registros anteriores e cópias antigas permanecem compatíveis.

- Área Saídas e entradas com registro de chegadas atrasadas, horário e motivo, turma histórica, correção auditada e cópia JSON. As entradas podem ser enviadas com prévia à aba Entradas da planilha de saídas pela Sheets API (ADR-027).

- No Painel, o botão de uma série com alunos remanejados (como a 3ª série) ganha um segundo gráfico da infrequência do dia agrupada pela turma original, com as mesmas faltas do gráfico por turma atual.
- Bloqueio da Chamada após salvar cada dia e turma, com desbloqueio explícito para corrigir e novo bloqueio depois da correção.
- Ação própria na Gestão para marcar ou desfazer desistência, mantendo o aluno na Chamada com marcação bloqueada, histórico preservado e gráfico de desistentes no Painel.
- Selo `DESISTENTE` ao lado do nome na Chamada, com botão bloqueado; no CSV e na planilha pela Sheets API, a célula do nome recebe somente `DESISTENTE`, com prévia, vínculo por aluno, cópia de segurança e atualização incremental.
- Envio da chamada à planilha ao salvar, por chave na Gestão (desligada por padrão): só preenche célula vazia e cria a coluna do dia, sem repetir depois de envio sem confirmação (ADR-025).
- Integração opcional com Google Planilhas por OAuth 2.0, seletor de planilhas e Sheets API para chamadas e saídas, sem publicação manual de Apps Script (ADR-024).
- Guia de contribuição ampliado com fluxo de issues, convenções de commit e pull request, política de revisão, releases e contribuições assistidas por IA.
- Templates de pull request e de issues (Bug e Melhoria) no padrão do GitHub.
- Rulesets de revisão e qualidade na branch `main`.
- Lista de cada chamada gravada (`alunos_chamada`): mover um aluno de turma não reescreve os dias já salvos, e a consolidação pela turma original continua certa (ADR-022).
- Turma original em círculo ao lado do nome na Chamada das turmas reorganizadas.
- Importação e exportação da relação de alunos em CSV, com schema padrão (`turma_atual;ordem;nome;turma_original`), validação por linha na hora e prévia que mantém o histórico de cada aluno.
- Envio incremental à planilha de frequência: por padrão só os dias alterados desde o último envio confirmado de cada turma, uma turma por requisição com andamento na tela; o período inteiro fica como opção de conferência.
- Script da planilha na versão 4: leitura por faixas de colunas, assinatura na leitura, vinculação e preenchimento em lote e tempos por etapa no registro de execuções.
- Código invisível do aluno em cada linha da planilha de frequência (script na versão 3): o envio acha o aluno pelo código, sem trocar nem duplicar alunos (ADR-023).

### Corrigido

- Envio ao salvar a chamada mantém as pendências por dia e turma de origem, mesmo depois do sucesso de outro dia. Células divergentes e fórmulas exigem revisão manual, marcações idênticas são confirmadas sem nova escrita e a recusa local de Apps Script antigo não bloqueia o envio seguinte como parcial.
- Consulta de saídas por período: `de` e `até` juntos ignoravam o início e traziam saídas de dias anteriores, inclusive no envio à planilha.
- Organização das planilhas pela conexão Google aguarda o limite temporário de leituras e repete apenas a leitura recusada, com pausas limitadas por aba e mensagem específica para recusa persistente. Cópias, exclusões e gravações não são repetidas.
- Datas da frequência em `dd/mm/aaaa` nas novas colunas e no CSV. A Gestão oferece prévia para retirar o título e a legenda acima da tabela e corrigir datas existentes, com cópia de segurança e preservação das chamadas, fórmulas e mapa das turmas. O provedor legado usa o Apps Script 6.

- Diretores de turma podem ativar notificações sem configuração manual de VAPID: o servidor prepara um par estável a partir de `AUTH_SECRET` e preserva pares explícitos existentes (ADR-029).
- Seletor de horário: tocar em uma hora agora atualiza o campo na hora e o destaque acompanha a escolha (antes só a coluna de minutos parecia responder); itens com 44 px de altura e texto maior para o toque em telas de 360 px.
- O gráfico do Painel por turma original aparece só nas séries indicadas em Origem na Chamada (a 3ª série), e não mais em qualquer série com aluno de origem diferente da turma atual.
- No Painel, cada botão mostra só o seu escopo: Escola tem um único gráfico, a série escolhida deixa de exibir os gráficos das outras séries e o gráfico de desistentes passa para um quarto botão, Desistentes.
- Troca de turma pela edição do aluno agora informa que a turma de origem e as chamadas anteriores são preservadas e coloca o aluno no fim da ordem da turma de destino.
- Indicadores de infrequência deixam de incluir alunos desistentes a partir da data da desistência; importação de CSV não os desativa por ausência na relação.
- Diretor de turma cadastrado hoje não fica mais com a tela vazia: a Gestão informa desde quando ele acompanha a turma (data retroativa no cadastro e na edição, sem data futura), e a mensagem sem chamada explica que o acompanhamento começou naquele dia.
- A Sheets API consulta os vínculos por `developerMetadata.search` quando a resposta da estrutura omite os marcadores de linha, e registra falhas de leitura anteriores ao lote como falha sem escrita, com motivo técnico.
- O registro do envio à planilha por Sheets API guarda o motivo técnico da recusa ou da falta de resposta (código HTTP, mensagem do Google e lote), sem dados de alunos, para diagnosticar turmas sem confirmação. A tela segue sem termos técnicos.
- A leitura pela Sheets API reconhece marcadores de linhas e colunas já gravados, evitando propor novamente vínculos de alunos em envios posteriores.
- Na edição de um aluno, mudar a turma não altera mais a turma de origem mostrada no formulário.
- O envio para a planilha lê a aba até a última linha e cria a linha de aluno novo depois dela, sem gravar sobre outra linha quando o esquema salvo está defasado.
- O mapa da planilha recusa duas abas para a mesma turma original.
- As ações da aba Alunos na Gestão cabem na tela do celular, sem botão cortado.
- O envio seguinte à criação de uma coluna de dia não pede mais Revisar estrutura: o esquema da aba é atualizado depois do envio.
- Envio sem resposta (timeout, 504 ou queda de rede) fica registrado como parcial, com orientação para conferir a aba, e não é repetido automaticamente.

### Modificado

- Pool de conexões do runtime configurável por `POOL_MAX_CONEXOES` (padrão 10), sem depender de variável de plataforma; `/api/saude` prefere `COMMIT_SHA` e mantém os fallbacks existentes.

- Acabamento dos seletores da Chamada estendido à interface: cartões, controles, menus, diálogos, navegação e entrada compartilham reflexos discretos, bordas arredondadas e seleção verde suave. A tipografia Plus Jakarta Sans também passa a ser aplicada ao corpo e aos números tabulares. Transparência reduzida, alto contraste e cores de frequência são preservados.

- Chamada Parcial passa a reunir a chamada diária salva e os ajustes por dia inteiro, turno ou aulas, com confirmação RS concentrada nessa tela. Presentes aparecem como Dia inteiro; faltas preservam a situação da Chamada, sem alterar os registros da coordenação. A terceira planilha usa a mesma lista e mantém uma linha por aluno e dia, reconhecendo códigos antigos.

- Confirmação da Seduc com rótulo RS e descrição acessível completa, agora concentrada na Chamada Parcial para liberar a lista da Chamada diária.

- Indicadores de faltas, justificadas e presentes ficam dentro do resumo recolhível da Chamada, aberto pelo botão arredondado Resumo de hoje, com filtros preservados e identificação da data consultada.

- Seletores de ano e turma da Chamada com acabamento de vidro, reflexos discretos e confirmação circular, mantendo a paleta institucional, texto opaco e alternativas de acessibilidade.

- Guia de contribuição e AGENTS.md passam a exigir etiquetas em issues e pull requests, commits atômicos organizados em um único pull request e abertura somente com o trabalho finalizado.
- Gestão passa para o cabeçalho do celular, antes do sino. Chamada Parcial ocupa o lugar ao lado de Chamada na navegação inferior.

- Um só botão da planilha, ao lado das abas Saídas e Entradas, envia as saídas e as entradas do mês juntas, com prévia e confirmação únicas.
- O botão da planilha passou para a linha das abas Saídas e Entradas, sem a faixa de título que sobrava. O Painel perdeu o botão de atualizar e se atualiza sozinho a cada minuto e ao voltar para a aba do navegador.
- Integrações de planilhas deixam de criar abas de backup. A Gestão oferece limpeza das cópias antigas com prévia e confirmação administrativa, preservando turmas e abas manuais. A conexão legada exige publicar o Apps Script 7.
- Painel sem o título e a data "Infrequência em ..." acima dos cartões; o título fica só para leitores de tela.
- Interface mais limpa: sem títulos e textos de apoio visíveis em Chamada, Saiu mais cedo, Entradas atrasadas, Grade e Gestão, nem os avisos fixos das abas Alunos, Equipe e Diretores e a explicação da Planilha de entradas. Os títulos ficam só para leitores de tela, e os avisos de exclusão e de palavra-chave seguem nos diálogos.
- A exibição da turma de origem e do asterisco na Chamada é configurável pela escola, com ativação e seleção de séries completas ou turmas específicas. Desativar preserva a seleção e os dados. A migração mantém a 3ª série já cadastrada selecionada; instalações novas começam com o recurso desligado.
- O Painel distribui as faltas do dia pela turma atual, como a chamada aconteceu.
- Workflows renomeados para `qualidade.yml`, `testes.yml` e `migracoes.yml`, com o padrão de nomes em português.
- Textos de Gestão > Configurações reduzidos, com descrições curtas, menos instruções repetidas e ajuda técnica do Apps Script recolhida. Títulos, estados, rótulos e avisos de confirmação permanecem disponíveis.
