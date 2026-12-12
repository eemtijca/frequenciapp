# ADR-099: agendamento somente em cron

## Estado

Aceita em 2026-12-11. Substitui a parte de agendamento da [ADR-076](076-instalador-cross-distro.md); o restante do instalador cross-distro permanece como decidido lá.

## Contexto

A ADR-076 fixou systemd como agendador padrão, com cron como fallback. A manutenção mínima posterior descarta o systemd: um único arquivo de cron do sistema, gerado pelo instalador, basta para as rotinas do host, sem timers, unidades nem notificador Go. Manter dois caminhos de agendamento duplicava a validação de horários, fuso e drenagem de produtores.

## Decisão

- O instalador agenda somente em cron. A etapa `agendador` gera `/etc/cron.d/frequenciapp` a partir do template versionado, com a coluna de usuário do formato de sistema.
- Até a janela de corte, o arquivo gerado é um cron de transição: agenda apenas executáveis que já existem no host (agenda, backup legado do banco, backup das planilhas quando habilitado e certificado com Nginx/ACME), sem linha de atualização automática nem do binário novo.
- A etapa de pacotes instala o pacote de cron da família e ativa o serviço correspondente. Nos perfis `simples` e `dropbox`, o preflight exige o daemon comprovadamente ativo pelo iniciador efetivo (systemd ou OpenRC) quando ele já está instalado, inclusive na retomada que pula pacotes mas inclui o agendador. Combinações sem prova de atividade são recusadas cedo. Os perfis `controlador` e `completo` mantêm o fluxo legado do controlador, que gera suas próprias entradas de cron.
- O Alpine é recusado no preflight: o `dcron` não lê `/etc/cron.d` no formato com coluna de usuário, comprovado em laboratório.
- Ao reaplicar, a etapa verifica a configuração com a conta e o validador usados pelas rotinas, valida todos os fragmentos e destinos, guarda o cron anterior e prepara o temporário no destino antes do desarme. A fila e os serviços legados são conferidos antes e depois da recarga. Um gatilho de atualização ainda armado ou uma atualização ativa, pendente ou incerta impedem a reaplicação; o instalador não interrompe o atualizador para liberar a drenagem.
- A opção `--agendador` foi removida (erro de uso em português); o valor `auto` gravado pela versão anterior no `instalador.json` é migrado silenciosamente para o cron único.

## Alternativas

- Manter systemd como padrão e cron como fallback preservaria a ADR-076, mas manteria dois caminhos de drenagem e publicação para o mesmo conjunto de rotinas.
- Publicar o cron sem provar daemon ativo trocaria a agenda por um arquivo que nenhum daemon lê; a prova de atividade e de disparo sob a conta prevista passou a fazer parte do aceite.

## Consequências

Hosts existentes não são migrados por esta decisão fora da reaplicação autorizada do instalador ou da janela de corte. Instalações Alpine deixam de ser suportadas pelo caminho de aplicação. A atualização automática e o agendamento do binário novo entram somente em etapas posteriores, por estágio declarado do cron.
