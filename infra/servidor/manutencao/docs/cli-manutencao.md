# CLI de laboratório

Este documento descreve a interface operacional nova do executável
`frequenciapp-manutencao-lab`. O binário `frequenciapp-manutencao` permanece
somente para os diagnósticos anteriores, sem operações de escrita.

## Regras gerais

- Sem subcomando, a CLI mostra a ajuda e termina com código `0`, sem efeito.
- Comando ou opção desconhecida termina com código `2`.
- `--json` produz um único objeto versionado em `stdout`; diagnóstico redigido
  vai para `stderr`.
- Em `--json` ou em ambiente sem TTY, a CLI nunca pede confirmação interativa.
- Nenhum segredo, SQL, chave ou caminho privado aparece na saída.
- O perfil é fixo e protegido; não há flag para escolher banco, chave ou destino.
- Toda mutação usa a mesma exclusão de manutenção e não abre a trava duas vezes.

## Envelope JSON

```json
{
  "versao_esquema": 1,
  "comando": "backup criar",
  "codigo": 0,
  "motivo": "backup_confirmado",
  "mensagem": "Backup frequenciapp-... confirmado; local confirmado; remoto confirmado.",
  "dados": { "local": "confirmado", "remoto": "confirmado" }
}
```

`mensagem` é texto humano e não é protocolo. `motivo` é o token estável.
`codigo` é igual ao código de saída.

## Códigos de saída

| Código | Significado                                       |
| ------ | ------------------------------------------------- |
| 0      | sucesso ou consulta realizada                     |
| 2      | uso ou configuração inválida                      |
| 3      | recusa, inelegibilidade ou divergência comprovada |
| 4      | operação pendente ou efeito desconhecido          |
| 5      | trava ocupada ou exclusão indisponível            |
| 6      | dependência externa falhou sem efeito demonstrado |
| 7      | efeito parcial conhecido                          |

Se qualquer efeito relevante ainda puder estar em curso, prevalece `4`.
`7` não autoriza repetir a operação.

## Comandos

### `situacao`

```text
frequenciapp-manutencao-lab situacao [--json]
```

Lê o perfil e o estado publicado. Não sonda o remoto e não escreve.
Informa perfil, versão do motor, revisão, estado de build, instante da
observação, último conjunto local/remoto conhecido, idade calculada desde o
início da captura, estado do inventário, pendências e conciliações, com
tentativa, operação, conjunto, origem, destino, banco, cluster, efeito e erro. Inventário vazio conhecido é diferente
de inventário desconhecido.

### `backup criar`

```text
frequenciapp-manutencao-lab backup criar [--motivo manual] [--simular] [--json]
```

Produz o dump cifrado, publica a cópia local e confirma o espelho sintético.
O estado distingue `local-confirmado` e `remoto-confirmado`. Antes do primeiro
byte remoto, o estado muda para `remoto-pendente`; um upload incerto preserva a
cópia local, fica `incerto` e não é repetido às cegas. A saída inclui `local`,
`remoto` e `remoto_confirmado_em`.

`--simular` não adquire trava, não grava estado, não executa dump e não envia
nada. Não existe alias `--sim`.

### `backup listar`

```text
frequenciapp-manutencao-lab backup listar [--json]
```

Lista conjuntos conhecidos do mais recente ao mais antigo, inclusive pendentes
e incertos, com idade, estado local/remoto e confirmação remota. Não escreve e
não consulta o remoto.

### `backup conciliar`

```text
frequenciapp-manutencao-lab backup conciliar --tentativa ID --decisao recusar [--json]
```

Encerra uma tentativa pendente de backup sem promover o conjunto. A tentativa
continua no inventário com `conciliado: true`, mas deixa de bloquear nova cópia.
Pendências de restauração não são conciliáveis neste recorte: o efeito histórico
permanece `incerto` e o destino continua bloqueado até prova de encerramento em
um PR posterior. Nenhum arquivo de backup é apagado ou reparado.

### `backup verificar`

```text
frequenciapp-manutencao-lab backup verificar --conjunto ID [--remoto] [--json]
```

Relê manifesto, membros, tamanhos e hashes na origem escolhida. Não publica,
repara, apaga, altera estado confirmado nem restaura. Verificação remota não é
prova de restauração.

### `restaurar`

```text
frequenciapp-manutencao-lab restaurar --conjunto ID --origem local|remoto \
  --destino PERFIL --confirmar [--json]
```

Só admite perfil de laboratório, destino vazio, distinto e previamente
provisionado. `--confirmar` registra intenção; a autorização vem do perfil
protegido. A intenção e o efeito por destino são gravados antes e depois da
operação; uma tentativa pendente no mesmo destino bloqueia outra restauração até
a conciliação. A origem remota não usa a cópia local como fallback e o estágio
temporário é removido ao final. Nenhuma restauração de produção é admitida neste
recorte.

### `versao`

```text
frequenciapp-manutencao-lab versao [--json]
```

Informa versão do motor, revisão e estado de build (`limpo`, `modificado` ou
`desconhecido`). Não usa a versão do app por conveniência.

## Perfil de laboratório

O perfil fica em `/etc/frequenciapp/manutencao/perfil.json`, fora do checkout,
como arquivo regular do usuário da CLI, com modo `0600` ou `0640`, sem symlink e
com tamanho máximo de 64 KiB. A CLI recusa dono, modo, symlink ou substituição do
arquivo no meio da leitura. Ele fixa:

- raízes de controle, cópia, estágio e espelho, sem sobreposição;
- a trava fixa em `RaizCopia/.copia.lock`, modo `0600`, compartilhada com o motor de cópia;
- banco de origem e banco de destino de laboratório;
- schema, diretório PostgreSQL, binário e chaveiro GPG;
- espelho local sintético e binário do rclone;
- nome do perfil de destino.

Os binários de PostgreSQL (`pg_dump`, `pg_restore` e `psql`), GPG e rclone
precisam ser arquivos regulares, sem symlink, com dono atual ou root, sem
escrita para grupo ou outros, e o diretório pai também não pode ser gravável por
grupo ou outros.

O perfil de produção não é admitido por este recorte. Nenhuma flag ou variável
de ambiente escolhe banco, chave, destino ou habilita escrita.

## Estado

O estado fica sob a raiz de controle, fora das cópias. Cada tentativa tem um
registro durável com perfil, tentativa, operação, conjunto, recibo, início da
captura, estado local/remoto, manifesto de transporte e, na restauração, origem,
destino e efeito (`pendente`, `confirmado`, `incerto` ou `recusado`).

- Queda entre efeito e registro deixa a tentativa pendente/incerta.
- O ID e o recibo do conjunto são gravados antes do rename que o torna visível.
- Conjunto órfão não vira confirmado por listagem.
- Upload incerto não autoriza republicar, apagar ou reparar.
- Uma pendência de backup bloqueia nova cópia até `backup conciliar`; uma
  pendência de restauração bloqueia novo efeito no mesmo banco e cluster até
  prova de encerramento, que não existe neste recorte.
- Falha de restauração antes do primeiro byte em `pg_restore` é registrada como
  `recusada` e não deixa pendência de efeito.
- Nenhuma remoção é feita por esta CLI neste recorte.
- `ultimo-backup.json` não é escrito nem usado.

## Limites

Este recorte não agenda, não instala, não atualiza, não retém, não promove motor,
não acessa Dropbox real e não restaura produção. O ensaio é opt-in e usa Podman
rootless, PostgreSQL 17, GPG e espelho sintético.
