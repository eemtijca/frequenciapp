# ADR-112: automação da atualização noturna

## Estado

Aceita.

## Contexto

O `atualizar automatico` do cron resolvia o alvo remoto com `ls-remote`, mas só buscava objetos Git no `atualizar preparar` manual. Quando a ponta do `main` avançava além do repositório local, o intervalo de migrações ficava desconhecido e o comando retinha a atualização antes de qualquer `fetch`. Toda nova ponta exigia preparo manual; havendo migração nova, exigia também qualificação manual. Em `completa`, a qualificação automática precisava de uma janela explícita entre a geração da evidência e a aplicação.

## Decisão

- O bloco `atualizacao` do `manutencao.json` recebe `automacao` com os valores fechados `manual`, `preparo` e `completa`. Par antigo sem o campo equivale a `manual`. O `permitirMigracoes` continua sendo a autorização independente e obrigatória para qualquer aplicação de migração.
- `manual` preserva o comportamento e os códigos anteriores, inclusive o preparo local já existente de candidata sem migração, e não faz `fetch` nem qualificação automática.
- `preparo` permite um `fetch` único e controlado quando o alvo ainda não está provado nos objetos locais, prepara a imagem candidata e aplica candidatas sem migração. Com migração nova, prepara mas não qualifica nem aplica; sem `permitirMigracoes` retém em `migracoes_retidas` e, com autorização mas sem evidência, em `migracoes_sem_qualificacao`.
- `completa` faz o mesmo que `preparo` e, com `permitirMigracoes`, executa a mesma qualificação em PostgreSQL 17 descartável. A invocação que gera evidência aprovada grava `aguardando_aplicacao` e termina; uma invocação posterior revalida candidata, imagem, plano, configuração e evidência e aplica. Qualificação reprovada grava a evidência reprovada, registra `qualificacao_reprovada` e não aplica.
- O `fetch` ocorre sob a trava de manutenção, com timeout, no máximo uma vez por invocação, restrito ao remoto e ramo de `atualizacao.referenciaMain`, com `--tags --prune --force` e `--unshallow` em repositório raso. Antes de qualquer rede são conferidos `habilitada`, ausência de estado incerto ou journal ativo, Compose renderizado, ledger compatível, montagem e backup. Falha de rede é erro operacional de código 1 e não altera estado.
- `guarda` e as travas existentes permanecem: `manutencao/**` alterado retém `manutencao_desatualizada`, `MIGRAR_NA_PARTIDA=false`, destino do migrador, ledger, worker e saúde continuam gates e o executor nunca se autoatualiza.
- A semente `ATUALIZAR_AUTOMACAO` fica em `ops.env` e é lida apenas pelo instalador ao gerar ou migrar o par, com `--automacao` e `--somente-config`. O executor não lê a variável em tempo de execução.
- O instalador mantém a agenda sob o `agendador` e o `aplicar`. Em `completa`, o estágio final agenda uma segunda chamada de `atualizar automatico` cerca de 40 minutos depois da principal, apenas quando `ATUALIZAR_HORARIO` é um horário diário representável; a linha é removida ao voltar para `manual` ou `preparo`. Como o `executor` não altera o cron, uma mudança de política exige reconciliar a agenda pelo agendador e o comando avisa isso.
- A inspeção de imagem lê o JSON bruto de `docker image inspect` e trata `Config` e `Labels` ausentes como vazios, porque o template anterior falhava no Docker CLI 29.8.1 com a imagem PostgreSQL 17 fixada.
- A retenção passa a registrar modo, etapa e, na espera de aplicação, revisão instalada, identidade das imagens, hash do plano, hash da configuração e hash da evidência. A evidência gerada pelo automático também vincula o hash da configuração; mudança de configuração invalida o reuso.

## Alternativas consideradas

- Cron externo chamando `atualizar preparar` antes da chamada principal: não cobre qualificação e corre contra a mudança da ponta entre o preparo e o cron.
- Buscar sempre sem opção explícita: amplia o comportamento de todas as instalações e contraria a retenção antes de qualquer `fetch`.
- Qualificar e aplicar na mesma invocação: elimina a janela de revisão da evidência e reduz a chance de intervenção humana.
- Reativar `ATUALIZAR_APROVAR_MIGRACOES_AUTOMATICAMENTE` ou aprovação por lote: pertence a modelo retirado pela ADR-088 e tem outra superfície de risco.
- Publicar o próprio par quando `manutencao/**` mudar: rejeitado; o executor não se autoatualiza e a publicação continua no instalador.
- Usar `sleep` na linha de cron para a segunda chamada: cria processo root longo e complica reconhecimento da agenda e validação de comandos.

## Consequências

- Instalações novas continuam em `manual`; ativar `preparo` ou `completa` é escolha explícita do par.
- O modo `completa` pode aplicar na janela noturna seguinte à qualificação, sem nova confirmação por candidata, mas somente depois de revalidar todos os vínculos e travas.
- A agenda precisa ser reconciliada pelo instalador após mudar `automacao` com `--somente-config`, conforme o contrato já existente de que o executor não altera o cron.
- Horários `ATUALIZAR_HORARIO` não representáveis para o deslocamento de 40 minutos são recusados ao publicar a agenda em `completa`, sem alterar a agenda anterior.

## Referências

- [Issue #630](https://github.com/eemtijca/frequenciapp/issues/630)
- [Auto-hospedagem](../auto-hospedagem.md)
- [Instalador](../instalador.md)
- [Manutenção](../../manutencao/README.md)
- [ADR-088: aprovação agendada de migrações](088-aprovacao-agendada-de-migracoes.md)
- [ADR-100: manutenção mínima em três módulos](100-manutencao-minima-em-tres-modulos.md)
