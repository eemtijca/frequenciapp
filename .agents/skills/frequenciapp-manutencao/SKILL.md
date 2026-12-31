---
name: frequenciapp-manutencao
description: Opera a CLI frequenciapp-manutencao para consultar o plano, preparar a imagem candidata, qualificar migrações, aplicar a atualização, acompanhar a automação e conciliar estado bloqueado no FrequenciApp. Use quando o pedido envolver atualização, canal release ou main, migrações, rollback, estado incerto ou recuperação.
compatibility: Linux com Docker Engine, Docker Compose e Git. A aplicação, a automação e a conciliação estão publicadas na CLI; o executor Go é o produtor canônico. Conjuntos históricos seguem a restauração manual em docs/restauracao-legado.md.
metadata:
  versao: "4"
  estado: "ativa"
  cli-minima: "0.2.0-dev"
---

# Atualização do FrequenciApp

Esta skill orienta o agente a usar a CLI `frequenciapp-manutencao` para
consultar o plano, preparar a imagem candidata, qualificar migrações, aplicar
a atualização, observar a automação e conciliar um estado bloqueado. A
interface completa está em [references/comandos.md](references/comandos.md) e
em [manutencao/README.md](../../../manutencao/README.md). O executor Go é o
produtor canônico do cron final; a restauração de conjuntos históricos do
produtor Bash está documentada como procedimento manual em
`docs/restauracao-legado.md`.

## Ordem humana

1. Uma ordem genérica autoriza apenas leitura: `versao`, `situacao`,
   `atualizar plano` ou `atualizar`, `validar-config` e `verificar`.
2. `atualizar preparar`, `atualizar qualificar`, `atualizar aplicar`,
   `atualizar conciliar`, `backup --recuperacao` e `restaurar --recuperacao`
   são mutações. Exija ordem humana explícita nesta conversa, com a ação e o
   alvo, depois de apresentar o resumo do plano ou do estado.
3. Antes de qualquer mutação, apresente ao humano:
   - o comando exato que será executado;
   - o canal configurado, a referência ou tag resolvida e a revisão candidata;
   - a origem e a identidade da imagem, o estado das migrações novas e o
     `planoHash` quando houver;
   - os impedimentos, a qualificação, o worker esperado e o destino do
     migrador indicados pelo plano;
   - os riscos e o que não será alterado.
   Depois pare e aguarde a ordem.
4. Antes de `atualizar qualificar`, declare explicitamente a consequência:
   gerar uma evidência válida para o salto, com a automação já habilitada e as
   migrações automáticas permitidas, pode liberar a aplicação desse salto no
   próximo cron sem nova confirmação por candidata. A evidência não substitui
   backup verificado, configuração efetiva nem ausência de pendências.
5. Em `atualizar aplicar`, use em modo máquina `--plano-hash H --confirmar` do
   plano apresentado; `--permitir-migracoes` só quando a ordem mencionar
   migrações. Em terminal, a CLI resolve o plano, pede `SIM` e exige que o
   `planoHash` continue o mesmo sob a trava.
6. `atualizar automatico` é uso exclusivo do cron; o agente não o invoca como
   atalho do fluxo manual nem para forçar uma retenção.
7. `atualizar conciliar` exige ordem humana pós-resumo e `--confirmar` em modo
   máquina. Não é desbloqueio por declaração: só execute depois que a CLI
   demonstrar quiescência e classificar o estado real.
8. Sob estado bloqueado, `backup --recuperacao --transacao ID --confirmar` e
   `restaurar --recuperacao --transacao ID --confirmar` exigem ordem que nomeie
   a transação e comprove escritores drenados. O journal e o bloqueio não são
   apagados por esses passos.
9. Execute uma vez, em modo máquina, com `--json`. Faça a pós-checagem
   somente leitura com `atualizar plano --json` ou `situacao --json` e relate o
   estado, a classificação, a qualificação e o caminho da evidência quando
   houver.

## Plano

```bash
frequenciapp-manutencao atualizar --json
frequenciapp-manutencao atualizar plano --json
```

O plano é somente leitura: não faz `fetch`, não constrói nem baixa imagem e
não escreve estado. Resolve o canal configurado, atual × candidato, a
identidade exata da imagem, as migrações novas, `manutencaoDesatualizada`, a
qualificação, o modo de migração na partida, o worker esperado e a conferência
do destino da migração. Quando a imagem candidata ainda não está preparada,
devolve `preparacaoNecessaria` verdadeiro, `buildNecessario` verdadeiro e
`planoHash` nulo. Sem release estável no canal `release`, retorna `sem_release`
e nunca troca de canal sozinho. Se faltarem objetos ou história para provar a
ancestralidade da tag em relação à ponta remota da branch principal, retorna
`ancestralidade_inconclusiva` e orienta `atualizar preparar`, que atualiza as
referências e materializa o histórico antes de resolver o alvo. O serviço
efetivo da aplicação vem de `SERVIDOR_SERVICO_APP` (`app` por padrão) e a
imagem atual do backup usa o serviço efetivo de
`SERVIDOR_SERVICO_BACKUP_PLANILHAS`, o perfil `backup` e a precedência do
lançador. Histórico vivo incompatível aparece em
`ledgerVivoCompativel: false` e `ledger_incompativel`, impedindo a aplicação e
a qualificação. Quando o plano está aplicável, `proximaAcao` indica
`atualizar aplicar`.

Leia os campos de `dados.atualizacao` pelo token estável. Não compare
mensagens, não trate `planoHash` nulo como falha nem escolha outro canal.

## Preparação

```bash
frequenciapp-manutencao atualizar preparar --config CAMINHO --json
```

`preparar` adquire a trava, materializa a imagem candidata e grava o último
candidato em `diretorioEstado/atualizacao-preparado.json`, modo `0600`. As
consultas e escritas Git no checkout usam a conta operacional dona do
checkout e de `.git`, conferida antes da execução, mesmo quando a conta
administrativa é outra; a descoberta é somente leitura, sem ampliar
permissões, e recusa origem inacessível à conta operacional. Se checkout e
`.git` não confirmarem a mesma autoridade, a descoberta e a escrita são
recusadas em vez de usar root. No canal `release`, baixa exatamente o
resumo de imagem resolvido no registro e confere a revisão. No canal `main`,
faz o `fetch`, materializa uma worktree temporária do commit candidato e
constrói as imagens do app e do backup. Em checkout raso, o `fetch` completa o
histórico com `--unshallow`. Não sobe serviço, não migra banco, não troca
`atual` e não altera o cron.

## Qualificação

```bash
frequenciapp-manutencao atualizar qualificar --config CAMINHO --json
```

`qualificar` exige imagem candidata preparada e migrações conhecidas nos
objetos Git locais; sem isso, recusa com código `4` e não constrói nem baixa a
imagem candidata. Pode obter a imagem PostgreSQL 17 fixada por digest quando
ausente, mas recusa com `ledger_incompativel` se o histórico vivo não
corresponder à revisão instalada. Executa o ensaio em PostgreSQL 17
descartável com rede interna, aguarda conexão TCP real, aplica a revisão
instalada, aplica o intervalo com a imagem exata da candidata, confere a
idempotência e recolhe contêiner e rede por rótulo. As imagens do migrador são
lançadas com `--pull=never`; imagem ausente é recusada sem baixar, e somente o
PostgreSQL 17 auxiliar pode ser obtido explicitamente pelo digest. Grava a
evidência em
`diretorioEstado/qualificacoes/<revisao-instalada>-<identidade>.json`, modo
`0600`, vinculada à revisão instalada, à identidade da candidata, às migrações
e ao fingerprint do ledger vivo. Falha do ensaio grava o estado `reprovada`;
drift do ledger ou troca da identidade torna a evidência `invalida`.

## Aplicação, automação e conciliação

```bash
frequenciapp-manutencao atualizar aplicar --plano-hash H --confirmar --config CAMINHO --json
frequenciapp-manutencao atualizar aplicar --plano-hash H --permitir-migracoes --confirmar --config CAMINHO --json
frequenciapp-manutencao atualizar conciliar --confirmar --config CAMINHO --json
```

`atualizar aplicar` cria um backup verificado na mesma execução, grava o
journal antes de qualquer troca, revalida as imagens preparadas e a
configuração renderizada, usa uma tarefa avulsa de migração quando há
migrações novas e sobe app e worker esperado com `--no-build --pull never`,
registrando a fase de subida antes de cada `up` de app, worker e rollback,
com o serviço, a tentativa e as instâncias existentes antes do despacho. O
comando de subida grava um recibo privado e durável por tentativa com o status
do término; só status zero comprova a conclusão. Depois de `SIGTERM` ou `SIGINT`,
o atualizador mantém a trava enquanto o invólucro aguarda o comando despachado
e tenta gravar o recibo. O cancelamento não autoriza outra fase. Erro sem
desfecho observado ou saída não zero do cliente mantém a fase em voo e
bloqueia; o rollback imediato só ocorre quando o processo não foi despachado
e o migrador e o candidato não iniciaram. A saída do cliente não prova o
resultado no daemon. Após o início da migração, não há rollback: backup,
referência persistente e journal são
preservados. A prova de término admitida na recuperação exige um ID de
contêiner novo e partida posterior à intenção, ou o recibo conclusivo da
tentativa quando o `up` reutilizar o contêiner anterior. Reinício do mesmo ID
sem recibo não resolve um `up` sem desfecho. A prova fica no journal como
`subida_encerrada`. Falha antes do início faz rollback comprovado de imagem,
saúde, ledger e configuração persistente; falha depois do início bloqueia com
`estado_incerto` sem rollback e preserva backup e journal.
`atualizar automatico` é o comando do cron e respeita `habilitada`,
`automacao`, `permitirMigracoes`, qualificação, manutenção desatualizada e
bloqueio. Em `manual`, não busca nem qualifica e mantém o contrato anterior.
Em `preparo`, faz um `fetch` único com timeout quando o alvo ainda não está
provado nos objetos locais, prepara a candidata e pode aplicar sem migração;
com migração nova, prepara mas não qualifica nem aplica. Em `completa`, além
disso, quando `permitirMigracoes=true`, qualifica em banco descartável, grava
`aguardando_aplicacao` e espera a invocação seguinte para revalidar e aplicar;
qualificação reprovada registra `qualificacao_reprovada`. Antes de rede são
conferidos backup, Compose, ledger e estado incerto, e falha de `fetch`
retorna código `1` sem alterar estado. O agente não altera `automacao` nem
reconcilia a agenda por conta própria: isso pertence ao instalador e exige
ordem humana. `atualizar conciliar` exige
`MIGRAR_NA_PARTIDA=false` no Compose efetivo e só libera depois de demonstrar
ausência de tarefa ou migração em andamento, ledger concluído, banco
quiescente, backup íntegro, configuração persistente coerente e classificação
fechada; em subida despachada, compara `(ID, StartedAt)` antes e depois das
consultas ao banco, sem relógio de parede, e exige a mesma partida saudável
com prova posterior à intenção ou recibo conclusivo. Depois de `SIM`, revalida
ledger, quiescência, configuração e a instância usada na decisão. Se o estado
for `recuperada`, também reconfere o OID do banco vivo. Só grava a prova e o
resultado depois de `--confirmar` ou `SIM`.
`recuperada` exige o backup de recuperação conferido antes do
evento de restauração e a restauração vinculada ao conjunto pré-atualização ou
ao backup autorizado, com o hash real, o membro e o banco restaurado em uso no
OID observado; a dispensa de dump local por origem remota vale só nesse fluxo.
Restore apenas em scratch, backup posterior ao restore, conjunto não
autorizado ou evidência divergente não libera o bloqueio.

Sob bloqueio, os passos de recuperação anexam eventos ao registro:

```bash
frequenciapp-manutencao backup --recuperacao --transacao ID --confirmar --config CAMINHO --json
frequenciapp-manutencao restaurar --conjunto NOME --origem local --recuperacao --transacao ID --confirmar --identidade ARQUIVO --config CAMINHO --json
```

A promoção manual do banco restaurado ao banco vivo não é comando da CLI e
segue o [runbook de restauração em produção](../../../manutencao/README.md#restaurar-em-produção-manual).
A conciliação só libera depois de revalidar o OID restaurado em uso, o ledger, a
quiescência e a configuração persistente.

## Parada e limites

1. Pare imediatamente em código `1` ou `4`: preserve o estado, não repita o
   comando e relate `codigo`, `motivo`, `mensagem` e a próxima ação sugerida.
   Código `3` significa trava ocupada; aguarde e não contorne.
2. Não use `docker`, `git`, `psql`, `pg_dump`, `rclone` ou edição direta de
   estado para contornar a CLI; não edite o `manutencao.json`, os env-files ou
   o `estado.json` do par ativo.
3. Não troque canal, não aplique atualização sem ordem, não ligue automação,
   não execute migração em banco vivo, não apague journal ou bloqueio e não
   contorne `qualificar` com ensaio próprio.
4. Em `estado_incerto`, não repita `aplicar` nem remova artefatos: inspecione
   o que a CLI indicar e só concilie ou recupere sob ordem explícita.
5. Divergência entre esta skill e o `--ajuda` ou a saída da CLI: prevalece a
   CLI; relate a skill desatualizada em vez de improvisar.
6. A skill não concede privilégio. As guardas da CLI e as permissões do sistema
   operacional continuam valendo.
