# ADR-100: manutenção mínima em três módulos

## Estado

Aceita em 2026-12-19. Substitui as ADRs 092 a 097. A janela de corte e a prova do ensaio supervisionado do gate D21 foram concluídas em 2026-12-22; a limpeza do legado foi executada no repositório e os scripts Bash de backup, atualização e restauração, o controlador de manutenção, o perfil Dropbox e o cron de transição foram retirados. A restauração histórica permanece documentada como procedimento manual em `docs/restauracao-legado.md`.

## Contexto

A manutenção auto-hospedada precisa de backup verificável, atualização com
migrações controladas, agendamento em cron e recuperação operável sem manter
um módulo único com dezenas de pacotes, privilégios amplos e caminhos legados
paralelos. O módulo anterior em `infra/servidor/manutencao` foi removido e sua
retirada deixou três responsabilidades distintas: agenda periódica, backup das
planilhas e manutenção do banco e das imagens da aplicação.

As decisões anteriores de auto-hospedagem, atualização, catálogo de backup e
agendamento continuam válidas no que não forem substituídas por esta ADR,
especialmente a [ADR-064](064-auto-hospedagem-servidor.md), a
[ADR-065](065-atualizacao-e-recuperacao-verificaveis.md), a
[ADR-070](070-catalogo-e-recibos-de-backup.md) e a
[ADR-099](099-agendamento-somente-em-cron.md).

## Decisão

- A manutenção fica separada em três módulos: `agenda/`, com o binário Go da
  agenda embutido na imagem da aplicação; `backup-planilhas/`, com os scripts e
  a imagem do backup das planilhas; e `manutencao/`, com o executor Go de
  biblioteca padrão para banco, atualização e recuperação no host.
- O executor `frequenciapp-manutencao` usa configuração privada
  `manutencao.json` em português, envelope `esquema: 1`, códigos estáveis `0` a
  `4` e saída humana curta. Comandos de leitura não escrevem estado; comandos
  de mutação adquirem a trava exclusiva e validam configuração, custódia e
  caminhos antes do primeiro efeito.
- O instalador publica binário e configuração como par versionado em
  `/opt/frequenciapp-executor/versoes/<revisao>-<hash>/`, atrás da referência
  atômica `atual`, compilando o binário no host em contêiner Go pinado por
  digest. Publicar o par não troca a agenda, não sobe serviço e não há
  autoatualização do executor. A referência é resolvida uma única vez por
  execução.
- O backup do banco produz um único dump cifrado em streaming com `age` ou
  `gpg`, sem arquivo claro em disco, registra evidência de origem local em
  `diretorioEstado/conjuntos`, publica manifesto v1 imutável e confirmação
  remota separada depois da releitura. `verificar` é somente leitura,
  `situacao` não consulta a rede e a restauração da CLI ocorre apenas em banco
  scratch vazio com papel limitado. A v1 não tem retenção automática nem
  restauração direta do banco vivo.
- A atualização usa os canais `release` e `main`, com `atualizar plano` somente
  leitura, `atualizar preparar` explícito, `atualizar qualificar` em PostgreSQL
  17 descartável e `atualizar aplicar` com backup verificado, journal durável e
  tarefa migradora avulsa destacada com `--restart no` e
  `MIGRAR_NA_PARTIDA=false`. A subida confere imagem, saúde, worker esperado e
  ledger; não há rollback depois de o migrador ou o candidato iniciar. Depois
  de despachada a subida, o recibo privado e durável é gravado sob a trava
  quando o cliente termina. Em `SIGTERM` ou `SIGINT`, o atualizador aguarda o
  término do cliente e a tentativa de gravar o recibo sob a trava, sem avançar
  para a próxima fase. Cancelamento não é prova de término: reutilizar o mesmo
  ID sem recibo conclusivo da tentativa mantém o bloqueio.
- O estado bloqueado é reconciliado por `atualizar conciliar`, que exige
  quiescência, backup e configuração íntegros, compara a instância do alvo sem
  depender do relógio de parede, revalida as evidências após o `SIM` na mesma
  execução interativa e reconhece `abortada_sem_efeito`, `aplicada_confirmada` e
  `recuperada`. A recuperação sob bloqueio é vinculada à transação do journal,
  exige escritores drenados e anexa eventos sem apagar o registro. A promoção
  manual do banco restaurado para o banco vivo segue o runbook do módulo e não
  é um comando da CLI.
- O agendamento usa apenas cron do sistema, conforme a ADR-099; o estágio
  final é o padrão e `par-ativo` permanece exclusivo de laboratório. A agenda
  final inclui backup pelo executor e `atualizar automatico` e exige par ativo
  compatível.
- O produtor legado e os scripts antigos foram retirados após a janela de
  corte, o período de observação e a prova de restauração. A restauração
  histórica de conjuntos antigos continua documentada como procedimento
  manual, e o executor Go é o escritor canônico.
- Skills, referência de comandos e `docs/backup-servidor.md` formam o contrato
  operacional curto: a CLI e o README do módulo prevalecem sobre textos
  legados, e os agentes só executam mutações sob ordem humana explícita.

## Alternativas

- Manter o módulo único de manutenção em Go com supervisores, custódia e
  privilégios próprios: aumenta a superfície e o custo de revisão sem melhorar
  o backup, a atualização ou o agendamento.
- Voltar a concentrar backup e atualização apenas em scripts Bash e Node:
  reduziria a estrutura, mas repetiria as dificuldades de validação, receita
  de instalação e testes já encontradas no legado.
- Agendar por systemd ou manter systemd e cron em paralelo: duplicaria o estado
  e a drenagem, contrariando a ADR-099.
- Oferecer restauração direta do banco vivo pela CLI: ampliaria o poder da
  ferramenta automática e o risco de troca sem conferência humana.
- Remover o legado antes do corte: interromperia a operação de produção antes
  de a janela de adoção e os formatos históricos estarem comprovados.

## Consequências

### Positivas

- Cada responsabilidade tem um artefato pequeno, testável e com fronteira
  explícita: agenda na imagem, planilhas no contêiner de backup e banco e
  imagens no executor versionado do host.
- Backup, verificação, atualização, conciliação e recuperação têm formato
  persistido, recusas consistentes e ensaios de laboratório em PostgreSQL 17,
  Compose e `rclone` local.
- O par versionado permite ensaiar e retornar uma versão sem autoatualização,
  e a limpeza do legado reduziu a superfície mantida no repositório.

### Negativas e riscos

- A CLI não resolve a restauração em produção: a troca de nomes continua
  manual, com escritores parados e runbook explícito.
- O executor depende de Docker, Compose, Git e PostgreSQL 17 no host e
  precisa de custódia de arquivos privados, chaves fora do servidor e revisão
  humana dos comandos.
- A restauração de conjuntos históricos depende do procedimento manual e das
  chaves preservadas; formatos e caminhos antigos não têm mais automação no
  repositório.

## Testes

- Testes unitários Go em `manutencao/`, testes Node do instalador e validação
  de configuração e agendador em `tests/instalador`.
- Ensaio de integração em Compose com PostgreSQL 17, `rclone` local e `age` ou
  `gpg`, cobrindo backup, verificação, corrupção detectada, restauração em
  scratch e interrupção do dump.
- Ensaio focal de aplicação, rollback, reutilização de contêiner, recibo
  durável, conciliação e interrupções, além dos ensaios do par versionado e do
  cron de laboratório.
- Nenhum ensaio usa dados reais de alunos, chaves reais ou contato com a VPS.

## Referências

- [Manutenção do banco](../../manutencao/README.md)
- [Backup do servidor](../backup-servidor.md)
- [Guia do instalador](../instalador.md)
- [Skill de manutenção](../../.agents/skills/frequenciapp-manutencao/SKILL.md)
- [Skill de backup e restauração](../../.agents/skills/frequenciapp-backup-restauracao/SKILL.md)
