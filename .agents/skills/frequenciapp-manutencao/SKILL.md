---
name: frequenciapp-manutencao
description: Opera a CLI frequenciapp-manutencao para consultar o plano de atualização, preparar a imagem candidata e qualificar migrações em banco descartável no FrequenciApp. Use quando o pedido envolver plano, preparo, qualificação, canal release ou main, ou pendências de atualização.
compatibility: Linux com Docker Engine, Docker Compose e Git. A aplicação da atualização, a automação e a conciliação entram na etapa seguinte; a produção continua no produtor legado até o corte único.
metadata:
  versao: "3"
  estado: "ativa"
  cli-minima: "0.2.0-dev"
---

# Atualização do FrequenciApp

Esta skill orienta o agente a usar a CLI `frequenciapp-manutencao` para
consultar o plano de atualização, preparar a imagem candidata e qualificar o
intervalo de migrações. A interface completa está em
[references/comandos.md](references/comandos.md) e em
[manutencao/README.md](../../../manutencao/README.md). O produtor agendado em
produção continua no caminho legado até o corte único autorizado pelo
mantenedor.

## Ordem humana

1. Uma ordem genérica autoriza apenas leitura: `versao`, `situacao`,
   `atualizar plano` ou `atualizar`, `validar-config` e `verificar`.
2. `atualizar preparar` e `atualizar qualificar` são mutações. Exija ordem
   humana explícita nesta conversa, com a ação e o canal, depois de apresentar
   o resumo do plano. Nunca trate uma leitura como autorização para preparar,
   construir, baixar imagem, gravar evidência ou executar ensaio.
3. Antes de qualquer mutação, apresente ao humano:
   - o comando exato que será executado;
   - o canal configurado, a referência ou tag resolvida e a revisão candidata;
   - a origem e a identidade da imagem, o estado das migrações novas e o
     `planoHash` quando houver;
   - os impedimentos, a qualificação e a próxima ação indicados pelo plano;
   - os riscos e o que não será alterado.
   Depois pare e aguarde a ordem.
4. Antes de `atualizar qualificar`, declare explicitamente a consequência:
   gerar uma evidência válida para o salto, com a automação já habilitada e as
   migrações automáticas permitidas, pode liberar a aplicação desse salto no
   próximo cron sem nova confirmação por candidata. A evidência não substitui
   backup verificado, configuração efetiva nem ausência de pendências.
5. Execute uma vez, em modo máquina, com `--json`. Faça a pós-checagem
   somente leitura com `atualizar plano --json` e relate o estado, a
   qualificação e o caminho da evidência quando houver.
6. Aplicação, automação e conciliação ainda não estão publicadas nesta etapa.
   Se o pedido exigir `atualizar aplicar`, `atualizar automatico` ou
   `atualizar conciliar`, informe a indisponibilidade e pare.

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
a qualificação.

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

## Parada e limites

1. Pare imediatamente em código `1` ou `4`: preserve o estado, não repita o
   comando e relate `codigo`, `motivo`, `mensagem` e a próxima ação sugerida.
   Código `3` significa trava ocupada; aguarde e não contorne.
2. Não use `docker`, `git`, `psql`, `pg_dump`, `rclone` ou edição direta de
   estado para contornar a CLI; não edite o `manutencao.json` do par ativo.
3. Não troque canal, não aplique atualização, não ligue automação, não execute
   migração em banco vivo e não contorne `qualificar` com ensaio próprio.
4. Divergência entre esta skill e o `--ajuda` ou a saída da CLI: prevalece a
   CLI; relate a skill desatualizada em vez de improvisar.
5. A skill não concede privilégio. As guardas da CLI e as permissões do sistema
   operacional continuam valendo.
