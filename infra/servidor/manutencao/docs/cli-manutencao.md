# CLI de manutenção

Este documento descreve a interface operacional nova do executável
`frequenciapp-manutencao`. Os comandos de diagnóstico anteriores continuam
válidos e não são alterados por este contrato.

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
  "mensagem": "Backup local e remoto confirmados.",
  "dados": {}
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
frequenciapp-manutencao situacao [--json]
```

Lê o perfil e o estado publicado. Não sonda o remoto e não escreve.
Informa perfil, versão do motor, revisão, instante da observação, último
conjunto local/remoto conhecido, estado do inventário e pendências.
Inventário vazio conhecido é diferente de inventário desconhecido.

### `backup criar`

```text
frequenciapp-manutencao backup criar [--motivo manual] [--simular] [--json]
```

Produz o dump cifrado, publica a cópia local e confirma o espelho sintético.
O estado distingue `local-confirmado` e `remoto-confirmado`. Um upload incerto
preserva a cópia local e não é repetido às cegas.

`--simular` não adquire trava, não grava estado, não executa dump e não envia
nada. Não existe alias `--sim`.

### `backup listar`

```text
frequenciapp-manutencao backup listar [--json]
```

Lista conjuntos conhecidos do mais recente ao mais antigo. Não escreve e não
consulta o remoto.

### `backup verificar`

```text
frequenciapp-manutencao backup verificar --conjunto ID [--remoto] [--json]
```

Relê manifesto, membros, tamanhos e hashes na origem escolhida. Não publica,
repara, apaga, altera estado confirmado nem restaura. Verificação remota não é
prova de restauração.

### `restaurar`

```text
frequenciapp-manutencao restaurar --conjunto ID --origem local|remoto \
  --destino PERFIL --confirmar [--json]
```

Só admite perfil de laboratório, destino vazio, distinto e previamente
provisionado. `--confirmar` registra intenção; a autorização vem do perfil
protegido. A origem remota não usa a cópia local como fallback.
Nenhuma restauração de produção é admitida neste recorte.

### `versao`

```text
frequenciapp-manutencao versao [--json]
```

Informa versão do motor, revisão e estado de build (`limpo`, `modificado` ou
`desconhecido`). Não usa a versão do app por conveniência.

## Perfil de laboratório

O perfil fica em `/etc/frequenciapp/manutencao/perfil.json`, fora do checkout,
com dono e modo protegidos. Ele fixa:

- raízes de controle, cópia, estágio, trava, banco, GPG e espelho;
- banco de origem e banco de destino de laboratório;
- schema, diretório PostgreSQL, binário e chaveiro GPG;
- espelho local sintético e binário do rclone;
- nome do perfil de destino.

O perfil de produção não é admitido por este recorte. Nenhuma flag ou variável
de ambiente escolhe banco, chave, destino ou habilita escrita.

## Estado

O estado fica sob a raiz de controle, fora das cópias. Cada tentativa tem um
registro durável com perfil, tentativa, conjunto, recibo, início da captura,
estado local/remoto e manifesto de transporte.

- Queda entre efeito e registro deixa a tentativa pendente/incerta.
- Conjunto órfão não vira confirmado por listagem.
- Upload incerto não autoriza republicar, apagar ou reparar.
- Nenhuma remoção é feita por esta CLI neste recorte.
- `ultimo-backup.json` não é escrito nem usado.

## Limites

Este recorte não agenda, não instala, não atualiza, não retém, não promove motor,
não acessa Dropbox real e não restaura produção. O ensaio é opt-in e usa Podman
rootless, PostgreSQL 17, GPG e espelho sintético.
