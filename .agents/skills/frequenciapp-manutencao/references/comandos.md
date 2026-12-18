# Comandos da CLI

A CLI `frequenciapp-manutencao` entrega backup, verificação, restauração em
banco scratch, situação, validação de configuração e o plano de atualização
com preparo e qualificação de migrações. A aplicação da atualização, a
automação e a conciliação entram na etapa seguinte. A interface e os códigos
abaixo são o contrato estável para agentes e automações.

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
| `0` | sucesso ou sem efeito intencional | `ok`, `nao_exigida` |
| `1` | falha operacional | `sem_release`, `ref_nao_resolvida`, `ancestralidade_inconclusiva`, `checkout_nao_git`, `falha_git`, `falha_registro`, `falha_imagem`, `falha_banco`, `falha_dump`, `falha_cifra`, `falha_envio`, `qualificacao_reprovada`, `estado_incerto` |
| `2` | uso, configuração ou confirmação ausente | `uso_invalido`, `configuracao_invalida`, `confirmacao_ausente`, `instalacao_ausente`, `instalacao_incompativel`, `servico_ausente` |
| `3` | trava ocupada | `trava_ocupada` |
| `4` | recusa de política ou segurança | `preparacao_necessaria`, `ledger_incompativel`, `migracoes_desconhecidas`, `divergencia_hash`, `destino_nao_vazio`, `conjunto_nao_encontrado`, `formato_invalido`, `origem_nao_comprovada` |

## Comandos disponíveis

```text
frequenciapp-manutencao situacao [--config P] [--json]
frequenciapp-manutencao backup [--simular] [--config P] [--json]
frequenciapp-manutencao verificar --conjunto NOME [--remoto] [--config P] [--json]
frequenciapp-manutencao confirmar-remoto --conjunto NOME --confirmar [--config P] [--json]
frequenciapp-manutencao restaurar --conjunto NOME --origem local|remoto --confirmar [--identidade ARQUIVO] [--config P] [--json]
frequenciapp-manutencao atualizar [plano] [--config P] [--json]
frequenciapp-manutencao atualizar preparar [--config P] [--json]
frequenciapp-manutencao atualizar qualificar [--config P] [--json]
frequenciapp-manutencao validar-config [--config P] [--json]
frequenciapp-manutencao versao [--json]
frequenciapp-manutencao --ajuda | <comando> --ajuda
```

Sem `--config`, a CLI resolve a referência ativa uma vez e lê
`manutencao.json` ao lado do executável real. `atualizar` sem subcomando é
`atualizar plano`; `atualizar aplicar`, `atualizar automatico` e
`atualizar conciliar` ainda recusam como indisponíveis nesta etapa, e
`aplicar` também não aceita `--confirmar` nem `--plano-hash` enquanto não for
publicado.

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
equivale a ausente.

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
do backup e confere a revisão. Em
`main`, faz o `fetch` da referência configurada, cria worktree temporária do
commit e constrói as duas imagens. Em checkout raso, completa o histórico com
`--unshallow`. Grava `atualizacao-preparado.json` em `diretorioEstado` com modo
`0600`. Rebuild com image ID novo invalida plano e evidência anteriores.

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

## Backup, verificação e restauração

- `backup [--simular]`: cria conjunto cifrado em streaming e publica a cópia
  remota; `--simular` não cria trava, arquivo ou conjunto.
- `verificar --conjunto NOME [--remoto]`: somente leitura; não grava
  confirmação e não há fallback entre local e remoto.
- `confirmar-remoto --conjunto NOME --confirmar`: relê o manifesto remoto e
  grava a confirmação separada; não republica o manifesto.
- `restaurar --conjunto NOME --origem local|remoto --confirmar`: restaura em
  banco scratch novo e vazio; produção nunca é restaurada pela CLI.
- `situacao`: lê inventário local, confirmações, configuração e o último
  candidato preparado, se existir, sem rede e sem escrever estado.
- `validar-config`: valida configuração, estado local, Compose efetivo e
  instalação em execução sem consultar o banco.
- `versao`: mostra versão, revisão, esquema e comandos disponíveis.

Consulte [manutencao/README.md](../../../manutencao/README.md) para o detalhe
de cada guarda e recusa.
