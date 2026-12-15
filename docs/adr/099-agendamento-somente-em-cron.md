# ADR-099: agendamento somente em cron

## Estado

Aceita em 2026-12-11. Substitui a parte de agendamento da [ADR-076](076-instalador-cross-distro.md); o restante do instalador cross-distro permanece como decidido lá.

## Contexto

A ADR-076 fixou systemd como agendador padrão, com cron como fallback. A manutenção mínima posterior descarta o systemd: um único arquivo de cron do sistema, gerado pelo instalador, basta para as rotinas do host, sem timers, unidades nem notificador Go. Manter dois caminhos de agendamento duplicava a validação de horários, fuso e drenagem de produtores.

## Decisão

- O instalador agenda somente em cron. A etapa `agendador` gera `/etc/cron.d/frequenciapp` a partir do template versionado, com a coluna de usuário do formato de sistema.
- Até a janela de corte, o arquivo gerado é um cron de transição: agenda apenas executáveis que já existem no host (agenda, backup legado do banco, backup das planilhas quando habilitado e certificado com Nginx/ACME), sem linha de atualização automática nem do binário novo.
- A exceção `par-ativo` existe apenas na raiz descartável de laboratório e testa o despacho pelo cron, sem atualização automática nem mudança do formato do acervo. A aplicação e a retomada comuns recusam esse estágio.
- A etapa de pacotes instala o pacote de cron da família e ativa o serviço correspondente. Nos perfis `simples` e `dropbox`, o preflight exige o daemon comprovadamente ativo pelo iniciador efetivo (systemd ou OpenRC) quando ele já está instalado, inclusive na retomada que pula pacotes mas inclui o agendador. Combinações sem prova de atividade são recusadas cedo. Os perfis `controlador` e `completo` mantêm o fluxo legado do controlador, que gera suas próprias entradas de cron.
- O Alpine é recusado no preflight: o `dcron` não lê `/etc/cron.d` no formato com coluna de usuário, comprovado em laboratório.
- O instalador não migra unidades do systemd: se encontrar um fragmento legado conhecido em `/etc/systemd/system`, recusa antes de tocar a pilha. Nenhuma unidade, timer ou job legado é alterado. Se houver um host que exija essa migração, a remoção e a conferência são operações separadas.
- O cron anterior diferente é guardado antes da publicação atômica. A etapa valida a agenda com a conta e o validador usados pelas rotinas, incluindo o acesso aos logs. Uma linha de atualização legada ainda armada no cron gerenciado ou um registro de atualização em curso ou pendente impedem a troca.
- A opção `--agendador` foi removida (erro de uso em português); o valor `auto` gravado pela versão anterior no `instalador.json` é migrado silenciosamente para o cron único.

## Alternativas

- Manter systemd como padrão e cron como fallback preservaria a ADR-076, mas manteria dois caminhos de drenagem e publicação para o mesmo conjunto de rotinas.
- Publicar o cron sem provar daemon ativo trocaria a agenda por um arquivo que nenhum daemon lê; a prova de atividade e de disparo sob a conta prevista passou a fazer parte do aceite.

## Consequências

A VPS que já usa cron não precisa de migração de unidades nem de uma reinstalação intermediária. Na janela autorizada, o operador desarma e drena o cron antigo; a reinstalação preserva o volume e o esquema do PostgreSQL. Instalações Alpine deixam de ser suportadas pelo caminho de aplicação. A atualização automática e o agendamento operacional do binário novo entram somente em etapas posteriores.
