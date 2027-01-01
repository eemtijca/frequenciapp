# Documentação

Índice da documentação do FrequenciApp. Comece pelo [README](../README.md) para o uso rápido; os documentos abaixo aprofundam cada frente.

| Documento                                                  | Conteúdo                                                              |
| ---------------------------------------------------------- | --------------------------------------------------------------------- |
| [arquitetura.md](arquitetura.md)                           | Camadas, fluxo de requisição e organização do código.                 |
| [ambiente.md](ambiente.md)                                 | Variáveis de ambiente e execução local.                               |
| [floci.md](floci.md)                                       | Uso exclusivo do Floci para AWS, Azure e GCP, com guardas.            |
| [banco.md](banco.md)                                       | Esquema, migrações e rotinas de banco.                                |
| [modelo-de-dados.md](modelo-de-dados.md)                   | Entidades, regras de frequência e derivações.                         |
| [api.md](api.md)                                           | Contratos das rotas HTTP e Swagger UI em /api/docs.                   |
| [llms.txt](../public/llms.txt)                             | Índice da documentação para agentes de IA.                            |
| [interface.md](interface.md)                               | Interface, movimento, PWA e acessibilidade.                           |
| [design-system.md](design-system.md)                       | Tokens, composição, navegação e sobreposições.                        |
| [textos.md](textos.md)                                     | Regras de texto, glossário e exemplos antes e depois.                 |
| [planilha.md](planilha.md)                                 | Integração com Planilhas por OAuth e Sheets API.                      |
| [fila-processamento.md](fila-processamento.md)             | Fila genérica, worker, Redis, BullMQ e operação.                      |
| [testes.md](testes.md)                                     | Suítes, convenções e cobertura.                                       |
| [deploy.md](deploy.md)                                     | Docker Compose e VPS.                                                 |
| [auto-hospedagem.md](auto-hospedagem.md)                   | Servidor próprio com Caddy, Nginx, agenda e atualização.              |
| [geografia-auto-hospedada.md](geografia-auto-hospedada.md) | OSRM e Nominatim privados, importação e troca de extrato.             |
| [observabilidade.md](observabilidade.md)                   | Prometheus, métricas, painel, alertas e diagnóstico.                  |
| [logs-correlacionados.md](logs-correlacionados.md)         | Logs opcionais da API com Alloy, Loki, Grafana e X-Request-ID.        |
| [instalador.md](instalador.md)                             | Contrato do instalador, comandos, JSON, canais e matriz.              |
| [kubernetes.md](kubernetes.md)                             | Chart Helm, Ingress, migração, agenda e backup.                       |
| [backup-servidor.md](backup-servidor.md)                   | Visão operacional do backup do banco, das planilhas e das chaves.     |
| [restauracao-legado.md](restauracao-legado.md)             | Procedimento manual para conjuntos históricos anteriores ao executor. |
| [implantacao-nuvem.md](implantacao-nuvem.md)               | AWS, Azure e GCP com Terraform, modo local e produção.                |
| [seguranca.md](seguranca.md)                               | Autenticação, sessões, papéis, CSRF e cabeçalhos.                     |
| [seguranca-preview.md](seguranca-preview.md)               | Roles, PUBLIC e privilégios do schema de preview.                     |
| [lgpd.md](lgpd.md)                                         | Inventário técnico. A política pública está em `/privacidade`.        |
| [beneficios-frequencia.md](beneficios-frequencia.md)       | Regras de frequência mínima dos benefícios e alerta.                  |
| [operacao.md](operacao.md)                                 | Backup, restauração e rotinas do operador.                            |
| [Gerador de horários](operacao.md#gerador-de-horários)     | Planejamento e vigência na [ADR-110](adr/110-gerador-de-horarios.md). |
| [Google Forms](adr/111-disponibilidade-google-forms.md)    | Coleta de disponibilidades dos professores na ADR-111.                |
| [backup-externo.md](backup-externo.md)                     | Backup portátil de arquivos com transporte externo.                   |
| [Contribuir](../CONTRIBUTING.md)                           | Fluxo de issues, etiquetas, commits e pull requests.                  |
| [adr/](adr/)                                               | Decisões de arquitetura registradas.                                  |
| [ADR-026](adr/026-origem-configuravel-na-chamada.md)       | Exibição de origem configurável por escola, série e turma.            |

- [ADR-027](adr/027-entradas-atrasadas.md): entradas independentes da chamada e envio conservador em aba própria.
- [Notificações push](notificacoes.md): adesão por dispositivo, chaves VAPID, agenda e compatibilidade.
- [ADR-028](adr/028-notificacoes-web-push.md): avisos voluntários aos diretores, sem dados individuais no payload.
- [ADR-029](adr/029-configuracao-automatica-push.md): configuração automática de VAPID com identidade estável por instalação.
- [ADR-030](adr/030-preferencias-agenda-notificacoes.md): tipos de aviso, pendências da coordenação e agenda compatível com Vercel Hobby.
- [Downloads protegidos](downloads.md): ZIP com senha, confirmação da cópia completa e auditoria mínima de exportações.
- [ADR-031](adr/031-downloads-protegidos.md): proteção AES-256 no navegador, nomes genéricos e formatos originais por escolha explícita.
- [ADR-032](adr/032-planilhas-sem-backups-internos.md): fim das cópias automáticas dentro da planilha e limpeza administrativa das cópias antigas.

A integração exclusiva com OAuth e Sheets API está registrada na [ADR-033](adr/033-integracao-exclusiva-com-google-planilhas.md).

- [ADR-034](adr/034-chamada-parcial-e-confirmacao-seduc.md): presença parcial independente, confirmação manual da Seduc, terceira planilha Google e cópia JSON compatível.
- [ADR-035](adr/035-seduc-na-chamada-normal.md): confirmação manual da base diária, revisão independente e preservação da cópia JSON; o adendo concentra a conferência na Chamada Parcial.
- [ADR-036](adr/036-implantacao-multinuvem.md): implantação em AWS, Azure e GCP com Terraform, com modo local nos emuladores do Floci.
- [ADR-037](adr/037-frequencia-mensal-no-google.md): preparo de abas por turma e mês, preservação do histórico e confirmação por destino.
- [ADR-038](adr/038-automacao-do-schema-de-preview.md): schema `preview_pr_<n>` por pull request, fallback na `main` e faxina semanal.
- [ADR-049](adr/049-regras-de-frequencia-dos-beneficios.md): regras de frequência de benefícios configuráveis no banco, pela API e pela Gestão.
- [ADR-039](adr/039-fila-fifo-dos-envios-automaticos.md): fila FIFO durável dos envios automáticos às planilhas, com retentativas e agenda.

- [Referência histórica do painel externo](looker-studio.md): fontes agregadas já preparadas no Zoho Analytics ou Looker Studio. A análise atual fica no FrequenciBI.
- [ADR-040: indicadores para Looker Studio](adr/040-indicadores-looker-studio.md): minimização e substituição atômica.
- [ADR-041: sincronização de feriados](adr/041-sincronizacao-de-feriados.md): base externa opcional, gravação única e senha para repetir.

- [ADR-042: FrequenciBI interno](adr/042-frequencibi.md).
- [FrequenciBI](frequencibi.md): análise curada, explorador, painéis locais e uso offline.

A organização do histórico mensal e a retirada conferida de abas antigas estão no [ADR-045](adr/045-acesso-aos-meses-da-planilha.md).

- [ADR-046](adr/046-justificativas-antecipadas.md): justificativas por período na Chamada Parcial, propostas para a Chamada e preservação das revisões.
- [ADR-047](adr/047-regras-do-react-compiler.md): regras do React Compiler no lint, correções reais e exceções pontuais justificadas.
- [ADR-048](adr/048-abas-de-saidas-por-turma.md): consultas automáticas de saídas por turma, com preservação da origem.
- [ADR-050](adr/050-limite-de-leitura-da-planilha.md): cota de leitura do Google no envio da frequência e confirmação do que já estava na planilha.
- [ADR-051](adr/051-ordem-do-almoco.md): ordem das turmas no almoço por dia, com horário opcional e mesclagem na cópia JSON.
- [ADR-052](adr/052-envio-automatico-com-simulacao-unica.md): envio automático com uma simulação sob a trava, token de acesso guardado e releitura da estrutura numa ação.
- [ADR-054](adr/054-interface-plana.md): design plano sem desfoque, com superfícies sólidas e sombra apenas em camadas flutuantes.
- [ADR-055](adr/055-saidas-na-chamada-parcial.md): saídas na conferência parcial, aulas concluídas e confirmação na SEDUC vinculada à base exibida.
- [ADR-056](adr/056-resumo-da-semana-no-domingo.md): no domingo, a abertura mostra o resumo da semana encerrada.
- [ADR-057](adr/057-resumo-semanal-no-painel.md): resumo semanal compartilhado pelas quatro telas, calendário de segunda a domingo, seções recolhíveis e atualização silenciosa.
- [ADR-058](adr/058-domingo-sem-novos-registros.md): domingo recusa criação e edição de chamada, saída e entrada, mas preserva a remoção de registros históricos.
- [ADR-059](adr/059-infrequencia-configuravel.md): limites percentuais do card de Infrequência configurados pela Gestão e usados no Painel.
- [ADR-060](adr/060-restauracao-das-turmas-de-origem.md): volta dos alunos remanejados de uma série às turmas de origem, com prévia conferida e renumeração só das turmas afetadas.
- [ADR-061](adr/061-superficies-controles-e-temas.md): contrato único de superfícies, controles e temas nos dois temas.
- [ADR-062](adr/062-controles-de-superficie-suave.md): controles com fundo quase igual ao cartão, fio de baixo contraste, linha inferior nos campos e foco visível.

- [ADR-063](adr/063-indice-chamadas-google-docs.md): índice das chamadas em Google Docs com links para as abas mensais.
- [ADR-064](adr/064-auto-hospedagem-servidor.md): contrato portátil, proxy TLS, backup, agenda e atualização em servidor próprio.
- [ADR-065](adr/065-atualizacao-e-recuperacao-verificaveis.md): atualização em worktree, backup obrigatório, retenção mínima e restauração com validação e banco anterior.
- [ADR-066](adr/066-politica-retroativa.md): chamada retroativa com composição comprovada ou confirmação explícita, auditoria e retrato de aulas.
- [ADR-067](adr/067-identidade-operacional-e-travas.md): identidade explícita do projeto Compose, bootstrap, trava por projeto e confirmação remota booleana.
- [ADR-068](adr/068-kubernetes-backup-e-rollout.md): backup confirmado antes do upgrade, rollout por checksum, PVCs separados e fuso dos CronJobs.
- [ADR-069](adr/069-referencia-historica-saidas.md): turma e aulas históricas nas saídas, com confirmação explícita quando a referência não pode ser comprovada.
- [ADR-070](adr/070-catalogo-e-recibos-de-backup.md): catálogo independente, recibos versionados, retenção por cópias confirmadas e expurgo remoto por membros exatos.
- [ADR-071](adr/071-agendas-independentes-e-timeout.md): seleção independente das rotinas da agenda, timeout validado por requisição e propagação no servidor, Kubernetes e Actions.
- [ADR-072](adr/072-publicacao-e-implantacao-coordenadas.md): um único proprietário da migração e da implantação, identidade de publicação por tag, SHA e pacote, e `latest` monotônico.
- [ADR-073](adr/073-papeis-de-runtime-separados.md): conexões distintas para runtime e migração, jobs de migração por nuvem e SQL de grants sem privilégios administrativos.
- [ADR-074](adr/074-outbox-escolar-e-conferencia-da-fila.md): intenção escolar na mesma transação, despacho recuperável, conferência de escrita incerta e fencing da reserva.
- [ADR-075](adr/075-vercel-continuo-e-auto-hospedagem-com-backup.md): registro histórico do caminho Vercel, retirado do repositório.
- [ADR-076](adr/076-instalador-cross-distro.md): instalador cross-distro com bootstrap Bash, CLI Node, detecção e testes em Docker.
- [ADR-077](adr/077-canais-de-atualizacao.md): canais `release` e `main`, estado, downgrade, backup e atualização pela CLI Go.
- [ADR-078](adr/078-reconfiguracao-restrita-das-rotinas.md): seletores explícitos, cron reconhecido e preservação de valores citados.
- [ADR-079](adr/079-observabilidade-com-prometheus.md): coleta Prometheus autenticada, rede interna, painel no loopback e alertas sem notificação externa.
- [ADR-080](adr/080-horario-de-provas-bimestrais.md): horário temporário de provas por turma e data, cadastrado na Gestão e mostrado em Horários até o fim do período.
- [ADR-082](adr/082-navegacao-lateral-gestao.md): destinos de Gestão e Configurações na gaveta, com foco e preferência de movimento independentes do conteúdo.
- [ADR-083](adr/083-confirmacao-historica-da-chamada.md): consulta antes da gravação, motivo opcional e preservação da auditoria da chamada histórica.
- [ADR-084](adr/084-relatorio-pdf-da-grade.md): retrato consistente da Grade e relatório em PDF no navegador.
- [ADR-085](adr/085-fila-de-processamento-com-redis-e-bullmq.md): fila de processamento com Redis, BullMQ e worker dedicado, mantendo o PostgreSQL como fonte da verdade.
- [ADR-085](adr/085-provas-especificas.md): provas externas como Enem e vestibulares, com alunos inscritos e frequência própria, fora da Chamada.
- [ADR-086](adr/086-mapa-openstreetmap-para-locais-de-prova.md): mapa do OpenStreetMap com GPS opcional para o local da prova, coordenadas no banco e cabeçalhos de segurança ajustados.
- [ADR-087](adr/087-perfil-secretaria-e-capacidade-consultar.md): papel Secretaria, só de consulta, e a capacidade consultar na matriz de acesso, com o aplicativo reduzido ao Painel e a duas grades de relatório.
- [ADR-088](adr/088-aprovacao-agendada-de-migracoes.md): proposta histórica de aprovação em lote, substituída pela qualificação explícita da CLI Go.
- [ADR-089](adr/089-local-por-aluno-na-prova.md): local e ponto opcionais por aluno na prova específica, com herança do local geral.
- [ADR-090](adr/090-rota-da-prova.md): rota da prova a partir de uma origem livre, com ordem exata até 12 paradas e serviços opcionais de ruas e endereço.
- [ADR-091](adr/091-geografia-auto-hospedada.md): pilha privada opcional, identidade de rede, HTTPS e substituição de índices.
- [ADR-092](adr/092-manutencao-protegida-em-go.md): substituída pela [ADR-100](adr/100-manutencao-minima-em-tres-modulos.md); manutenção em Go com seleção assinada, journal, cópia e DDL ensaiados.
- [ADR-093](adr/093-leitura-separada-da-custodia.md): substituída pela [ADR-100](adr/100-manutencao-minima-em-tres-modulos.md); leitura da custódia no supervisor sem dependência do publicador.
- [ADR-094](adr/094-mapa-de-pacotes-da-manutencao.md): substituída pela [ADR-100](adr/100-manutencao-minima-em-tres-modulos.md); mapa de pacotes e contextos da manutenção em Go.
- [ADR-095](adr/095-nomes-e-testes-da-manutencao.md): substituída pela [ADR-100](adr/100-manutencao-minima-em-tres-modulos.md); política de nomes curtos e organização de testes.
- [ADR-096](adr/096-unidade-e-integracao-da-manutencao.md): substituída pela [ADR-100](adr/100-manutencao-minima-em-tres-modulos.md); separação entre unidade, integração e ensaios opt-in.
- [ADR-097](adr/097-remocao-do-legado-por-consumidor.md): substituída pela [ADR-100](adr/100-manutencao-minima-em-tres-modulos.md); retirada do legado por consumidor qualificado.
- [ADR-098](adr/098-retirada-do-caminho-vercel.md): retirada do caminho Vercel, com a VPS como único destino de produção.
- [ADR-099](adr/099-agendamento-somente-em-cron.md): agenda somente em cron, com daemon ativo comprovado pelo iniciador efetivo e cron final como padrão.
- [ADR-100](adr/100-manutencao-minima-em-tres-modulos.md): manutenção mínima em três módulos, com backup verificável, atualização versionada, conciliação e cron.
- [ADR-101](adr/101-proxy-do-sistema-e-cron-final.md): proxy do sistema, cron final padrão e adoção explícita da manutenção.
- [ADR-102](adr/102-retirada-do-alerta-de-backup-atrasado.md): retirada do alerta Prometheus de backup atrasado sem produtor no executor Go.
- [ADR-103](adr/103-avisos-em-toast-e-icones-de-simbolos.md): fila de avisos e fonte de símbolos.
- [ADR-104](adr/104-dialogos-nativos-e-navegacao-responsiva.md): camada modal nativa, portais e navegação responsiva.
- [ADR-105](adr/105-folha-de-frequencia-paisagem.md): folha de frequência em A4 paisagem, no mesmo retrato do relatório detalhado.
- [ADR-106](adr/106-provas-na-navegacao.md): a área de provas específicas começa oculta na navegação e a administração liga o recurso em Configurações.
- [ADR-107](adr/107-barra-inferior-configuravel.md): a administração escolhe e ordena até quatro botões da barra inferior móvel para cada classe da equipe.
- [ADR-108](adr/108-periodo-letivo.md): o período letivo de cada ano limita o registro de chamadas novas.
- [ADR-109](adr/109-folha-mensal-sob-demanda.md): folha mensal gerada sob demanda, de uma turma ou de todas.
- [ADR-110](adr/110-gerador-de-horarios.md): gerador de horários por carga e disponibilidade dos professores.
- [ADR-111](adr/111-disponibilidade-google-forms.md): importação da disponibilidade dos professores pelo Google Forms.
- [ADR-112](adr/112-automacao-da-atualizacao-noturna.md): política de automação `manual`, `preparo` e `completa` da atualização noturna, com busca única, qualificação isolada e segunda chamada de cron.
- [ADR-113](adr/113-forma-dos-controles-e-barra-do-topo.md): controles em pílula com duas alturas, janelas junto ao polegar no celular e nome da tela na barra do topo.
- [ADR-114](adr/114-telas-com-menos-passos.md): Chamada com mais alunos por tela, próxima turma a um toque, semana em andamento no Painel, saídas da Grade em uma janela e calendário do aluno.
- [ADR-116](adr/116-menu-lateral-opcional-no-celular.md): menu lateral como opção de cada aparelho abaixo de 1024 px, com a barra inferior como padrão.
