# Comandos da CLI

A CLI `frequenciapp-manutencao` entrega backup, verificação, restauração em
banco scratch, situação, validação de configuração, o plano de atualização,
preparo, qualificação de migrações, aplicação manual e automática, conciliação
de estado bloqueado e recuperação vinculada à transação. A interface e os
códigos abaixo são o contrato estável para agentes e automações. O produtor
agendado em produção é o executor Go; conjuntos históricos seguem o procedimento manual de restauração em docs/restauracao-legado.md.

## Envelope de máquina

Com `--json`, o stdout contém um único objeto:

```json
{
  "esquema": 1,
  "ok": true,
  "comando": "atualizar plano",
  "codigo": 0,
  "motivo": "ok",
  "mensagem": "Atualização: canal release (v1.2.3).",
  "dados": {"atualizacao": {"canal": "release", "planoHash": "..."}}
}
```

Sem `--json`, a saída é uma mensagem curta em português. Com `--json` ou sem
terminal, nenhum comando pergunta. `motivo` é um token estável em snake-case e
decide o fluxo, nunca o texto de `mensagem`.

| Código | Significado | Exemplos de motivo |
| --- | --- | --- |
| `0` | sucesso ou sem efeito intencional | `ok`, `sem_mudanca`, `desativado`, `migracoes_retidas`, `migracoes_sem_qualificacao`, `qualificacao_reprovada` (no `atualizar automatico`), `aguardando_aplicacao`, `manutencao_desatualizada` |
| `1` | falha operacional | `sem_release`, `ref_nao_resolvida`, `ancestralidade_inconclusiva`, `checkout_nao_git`, `falha_git`, `falha_registro`, `falha_imagem`, `falha_banco`, `falha_dump`, `falha_cifra`, `falha_envio`, `falha_subida`, `falha_migrador`, `qualificacao_reprovada` (no `atualizar qualificar`) |
| `2` | uso, configuração ou confirmação ausente | `uso_invalido`, `configuracao_invalida`, `confirmacao_ausente`, `instalacao_ausente`, `instalacao_incompativel`, `servico_ausente` |
| `3` | trava ocupada | `trava_ocupada` |
| `4` | recusa de política ou segurança | `preparacao_necessaria`, `ledger_incompativel`, `migracoes_desconhecidas`, `migracoes_nao_permitidas`, `migracoes_sem_qualificacao`, `manutencao_desatualizada`, `migracao_na_partida_nao_desativada`, `destino_migracao_divergente`, `plano_desatualizado`, `estado_incerto`, `migracao_em_andamento`, `escritores_ativos`, `banco_nao_quiescente`, `transacao_divergente`, `divergencia_hash`, `destino_nao_vazio`, `conjunto_nao_encontrado`, `formato_invalido`, `origem_nao_comprovada` |

## Comandos disponíveis

```text
frequenciapp-manutencao situacao [--config P] [--json]
frequenciapp-manutencao backup [--simular] [--config P] [--json]
frequenciapp-manutencao backup --recuperacao --transacao ID --confirmar [--config P] [--json]
frequenciapp-manutencao verificar --conjunto NOME [--remoto] [--config P] [--json]
frequenciapp-manutencao confirmar-remoto --conjunto NOME --confirmar [--config P] [--json]
frequenciapp-manutencao restaurar --conjunto NOME --origem local|remoto --confirmar [--identidade ARQUIVO] [--config P] [--json]
frequenciapp-manutencao restaurar --conjunto NOME --origem local|remoto --recuperacao --transacao ID --confirmar [--identidade ARQUIVO] [--config P] [--json]
frequenciapp-manutencao atualizar [plano] [--config P] [--json]
frequenciapp-manutencao atualizar preparar [--config P] [--json]
frequenciapp-manutencao atualizar qualificar [--config P] [--json]
frequenciapp-manutencao atualizar aplicar [--plano-hash H] [--permitir-migracoes] [--confirmar] [--config P] [--json]
frequenciapp-manutencao atualizar automatico [--config P] [--json]
frequenciapp-manutencao atualizar conciliar [--confirmar] [--config P] [--json]
frequenciapp-manutencao validar-config [--config P] [--json]
frequenciapp-manutencao versao [--json]
frequenciapp-manutencao --ajuda | <comando> --ajuda
```

Sem `--config`, a CLI resolve a referência ativa uma vez e lê
`manutencao.json` ao lado do executável real. `atualizar` sem subcomando é
`atualizar plano`; `atualizar aplicar` exige `--plano-hash` e `--confirmar`
em modo máquina e pede `SIM` em terminal; `atualizar automatico` é exclusivo
do cron; `atualizar conciliar` exige `--confirmar` em modo máquina e pede
`SIM` em terminal.

## Atualização

### Plano

```bash
frequenciapp-manutencao atualizar --json
frequenciapp-manutencao atualizar plano --json
```

O plano é somente leitura e devolve `dados.atualizacao` com:

- `canal`, `atual` e `alvo`: revisão, imagem, origem (`registro` ou `local`),
  identidade exata (manifest digest ou image ID), tag ou referência e se as
  duas imagens do par estão `preparada`;
- `migracoesNovas` e `migracoesDesconhecidas`;
- `manutencaoDesatualizada`: o intervalo entre o binário do executor e a
  candidata toca `manutencao/**`;
- `qualificacao`: `exigida`, `estado` (`nao_exigida`, `ausente`, `aprovada`,
  `invalida` ou `reprovada`) e `evidenciaSha256` quando houver registro;
- `estadoBloqueado`, `migracaoNaPartidaPersistente`, `workerEsperado`,
  `destinoMigracaoConferido`, `ledgerFingerprint` e `ledgerVivoCompativel`;
- `preparacaoNecessaria`, `buildNecessario`, `semMudanca`, `aplicavel`,
  `impedimentos`, `proximaAcao` e `planoHash` (nulo sem as duas identidades
  preparadas).

O plano não executa `fetch`, `pull`, `build` nem grava estado. No canal
`release`, compara a tag ancestral com a ponta remota da branch principal e
devolve `sem_release` se não houver tag estável; objetos ou história ausentes
retornam `ancestralidade_inconclusiva` e orientam o preparo. No canal `main`,
resolve a ponta de `atualizacao.referenciaMain` por `ls-remote` e usa somente
objetos Git locais para os diffs. O serviço efetivo da aplicação vem de
`SERVIDOR_SERVICO_APP` nos env-files (`app` por padrão), com a precedência do
lançador, e é usado no contêiner atual, em `MIGRAR_NA_PARTIDA` e no destino do
migrador. A imagem atual do backup considera o serviço efetivo de
`SERVIDOR_SERVICO_BACKUP_PLANILHAS` nos env-files (`backup-planilhas` por
padrão), o perfil `backup` e a precedência de `APP_IMAGEM_BACKUP` e
`imagemBackup` do estado. Histórico vivo incompatível resulta em
`ledgerVivoCompativel: false` e `ledger_incompativel`, sem indicar `qualificar`
em `proximaAcao`; `tentativa-pendente.json` resulta em `estado_incerto` com
código `1`, sem adquirir a trava. `DATABASE_SCHEMA` prevalece sobre o parâmetro
`schema` da URL, cuja consulta é estrita: parâmetro inválido ou repetido não
equivale a ausente. Quando o plano está aplicável, `proximaAcao` indica
`atualizar aplicar`.

### Preparar

```bash
frequenciapp-manutencao atualizar preparar --config CAMINHO --json
```

Materializa a candidata sem subir serviço nem migrar. Quando checkout e
`.git` confirmam a mesma conta, consultas e escritas Git usam a conta
operacional dona do checkout, conferida antes da execução, mesmo quando a
conta administrativa é outra; a descoberta é somente leitura, sem ampliar
permissões, e recusa origem inacessível à conta operacional. Se checkout e
`.git` não confirmarem a mesma autoridade, a descoberta e a escrita são
recusadas em vez de usar root. Em `release`, baixa os digests exatos do app e
do backup e confere a revisão. Em `main`, faz o `fetch` da referência
configurada, cria worktree temporária do commit e constrói as duas imagens. Em
checkout raso, completa o histórico com `--unshallow`. Grava
`atualizacao-preparado.json` em `diretorioEstado` com modo `0600`. Rebuild com
image ID novo invalida plano e evidência anteriores.

### Qualificar

```bash
frequenciapp-manutencao atualizar qualificar --config CAMINHO --json
```

Exige o candidato preparado e as migrações conhecidas; recusa com
`preparacao_necessaria` ou `migracoes_desconhecidas` sem construir nem baixar
a imagem candidata. Recusa com `ledger_incompativel` se o histórico vivo
divergir da revisão instalada, sem reescrever a evidência. As imagens do
migrador são lançadas com `--pull=never`: imagem ausente é recusada sem baixar,
e somente a imagem PostgreSQL 17 auxiliar, fixada por digest, pode ser obtida
explicitamente quando ausente. O ensaio usa PostgreSQL 17 fixado por digest em
rede interna descartável, aguarda conexão TCP real, aplica a base da revisão
instalada, aplica o intervalo com a imagem exata da candidata, repete para
provar idempotência e recolhe contêiner e rede por rótulo, inclusive quando a
resposta da criação da rede se perde. A evidência fica em
`diretorioEstado/qualificacoes/<revisao-instalada>-<identidade>.json`, modo
`0600`. Falha registra `estado: reprovada`; drift do ledger vivo ou mudança de
identidade aparece no plano como `invalida`.

### Aplicar

```bash
frequenciapp-manutencao atualizar aplicar --plano-hash H --confirmar --config CAMINHO --json
frequenciapp-manutencao atualizar aplicar --plano-hash H --permitir-migracoes --confirmar --config CAMINHO --json
```

Em modo máquina, exige `--plano-hash` e `--confirmar`; em terminal, resolve o
plano, mostra o resumo e pede `SIM`, revalidando o mesmo hash sob a trava.
Recusa com `plano_desatualizado` se o plano mudou. Antes da troca, confere as
imagens preparadas, o Compose renderizado com `MIGRAR_NA_PARTIDA=false`, o
destino do migrador, a autorização e a qualificação quando há migrações novas.
Cria backup verificado, grava o journal, usa a tarefa avulsa
`frequenciapp-migrador-<id>` quando há migrações, sobe com
`--no-build --pull never` e confere imagem, saúde, worker esperado e ledger.
A referência persistente de `APP_IMAGEM` e `APP_IMAGEM_BACKUP` é atualizada
nos env-files e no `estado.json` do lançador. O journal registra a intenção de
subida de app, worker e rollback com o serviço, a tentativa e as instâncias
anteriores ao despacho. O comando de subida grava um recibo privado e durável
por tentativa com o status do término; status zero comprova a conclusão e
recibo ausente, inválido ou com status diferente de zero não libera a retomada.
Um erro sem desfecho observado ou a saída não zero do cliente mantém a fase em
voo e bloqueia; rollback só acontece quando o processo comprovadamente não foi
despachado e nem o migrador nem o candidato iniciaram. Depois de a migração
ter iniciado, nenhuma falha sobe a imagem anterior: backup, referência
persistente e bloqueio são preservados. Dados de sucesso incluem `transacao`,
`backup`, `revisao`, `imagem`, `imagemBackup`, `workerEsperado`, `ledger` e
`decisao`.

### Automático

```bash
frequenciapp-manutencao atualizar automatico --config CAMINHO --json
```

Uso exclusivo do cron. Com `habilitada: false`, sai com código `0`, motivo
`desativado`, sem rede, trava de longa duração ou efeito. O campo
`automacao` do par escolhe `manual`, `preparo` ou `completa` (par antigo sem o
campo equivale a `manual`). Em `preparo`, faz no máximo um `fetch` com timeout
quando o alvo ainda não está provado nos objetos locais, prepara a imagem
candidata e aplica sem migração; com migração nova, prepara mas não qualifica
nem aplica. Em `completa`, com `permitirMigracoes=true`, qualifica em
PostgreSQL 17 descartável, grava `aguardando_aplicacao` e encerra sem aplicar;
a invocação seguinte revalida candidata, imagem, plano, configuração e
evidência e aplica. Qualificação reprovada gera `qualificacao_reprovada` com a
evidência preservada. Mudança de configuração, candidata, imagem ou plano
invalida o reuso. Retenções possíveis incluem `sem_mudanca`, `migracoes_retidas`,
`migracoes_sem_qualificacao`, `qualificacao_reprovada`, `aguardando_aplicacao`,
`manutencao_desatualizada` e `estado_incerto`. Antes de qualquer rede confere
trava, backup, Compose, ledger e estado incerto; falha de `fetch` retorna
código `1` sem alterar estado. A automação nunca passa `--permitir-migracoes`
por conta própria e cada invocação faz no máximo uma busca, um preparo, uma
qualificação e uma aplicação.

### Conciliar e recuperar

```bash
frequenciapp-manutencao atualizar conciliar --confirmar --config CAMINHO --json
frequenciapp-manutencao backup --recuperacao --transacao ID --confirmar --config CAMINHO --json
frequenciapp-manutencao restaurar --conjunto NOME --origem local|remoto --recuperacao --transacao ID --confirmar [--identidade ARQUIVO] --config CAMINHO --json
```

`atualizar conciliar` exige `MIGRAR_NA_PARTIDA=false` no Compose efetivo e
verifica a tarefa de migração, o ledger, sessões em transação ativa por
`xact_start`, DDL ativa e travas de DDL, o backup local e remoto, a
configuração persistente e a saúde do app esperado (com worker, quando
aplicável). Sem demonstração, mantém `estado_incerto` ou
`migracao_em_andamento`. A classificação confirmada é `abortada_sem_efeito`,
`aplicada_confirmada` ou `recuperada`, registrada com evidências, operador
lógico e instante em `estado-atualizacao.json`. `recuperada` exige o backup de
recuperação conferido em evento anterior ao da restauração e a restauração
vinculada ao conjunto pré-atualização ou ao backup autorizado, com manifesto e
membro reconferidos, inclusive por origem remota sem exigir membro local
apenas nesse fluxo recuperado; os desfechos ordinários continuam exigindo a
cópia local do backup. Exige ainda o banco restaurado em uso no OID observado
com imagem, worker, ledger e configuração persistente compatíveis; restore só
em scratch, backup posterior ao restore, conjunto não autorizado ou evidência
divergente mantém o bloqueio. Fases de subida e rollback em voo mantêm o
bloqueio até a prova de término em um contêiner com ID não capturado antes do
despacho e início posterior à intenção, ou até o recibo conclusivo da
tentativa quando o `up` reutiliza o contêiner anterior. O mesmo ID com uma nova
partida sem recibo não comprova o término do `up`. Após `SIGTERM` ou `SIGINT`,
se o `up` já foi despachado, o atualizador espera o comando e a tentativa de
gravar o recibo sob a trava, sem avançar para a próxima fase. Na conciliação,
o comando compara `(ID, StartedAt)` antes e depois das consultas ao banco,
sem relógio de parede, e exige a mesma partida saudável na decisão. Depois de
`SIM`, revalida ledger, quiescência, configuração e a instância usada na decisão. Se a
classificação for `recuperada`, também reconfere o OID do banco em uso antes
de gravar. A prova fica preservada no journal como `subida_encerrada`. A
classificação, as evidências e a prova só são gravadas depois de `--confirmar`
ou `SIM`; recusa por confirmação ausente não altera o registro. A ausência de
tarefa migradora só deixa de manter `migracao_em_andamento` quando o journal
comprova `migradorNaoDespachado`. Os
comandos de recuperação só atuam para a transação bloqueada, com
escritores drenados, revalidam o bloqueio sob a trava e anexam eventos ao
registro sem apagar o journal; `backup`, `restaurar` e `confirmar-remoto`
normais recusam sob bloqueio.

## Backup, verificação e restauração

- `backup [--simular]`: cria conjunto cifrado em streaming e publica a cópia
  remota; `--simular` não cria trava, arquivo ou conjunto. Sob bloqueio, só
  `--recuperacao --transacao ID --confirmar` é aceito.
- `verificar --conjunto NOME [--remoto]`: somente leitura; não grava
  confirmação e não há fallback entre local e remoto.
- `confirmar-remoto --conjunto NOME --confirmar`: relê o manifesto remoto e
  grava a confirmação separada; não republica o manifesto e recusa sob
  bloqueio.
- `restaurar --conjunto NOME --origem local|remoto --confirmar`: restaura em
  banco scratch novo e vazio; produção nunca é restaurada pela CLI. Sob
  bloqueio, só `--recuperacao --transacao ID` é aceito após drenar escritores.
  A promoção manual do banco restaurado ao banco vivo segue o
  [runbook de restauração em produção](../../../../manutencao/README.md#restaurar-em-produção-manual).
- `situacao`: lê inventário local, confirmações, configuração (inclusive o
  modo efetivo de `automacao`), o último candidato preparado, bloqueio e
  pendência de retenção, sem rede e sem escrever estado.
- `validar-config`: valida configuração, estado local, Compose efetivo e
  instalação em execução sem consultar o banco.
- `versao`: mostra versão, revisão, esquema, comandos e subcomandos.

Consulte [manutencao/README.md](../../../../manutencao/README.md) para o detalhe
de cada guarda e recusa.
