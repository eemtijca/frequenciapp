# Comandos da CLI

## Envelope

Os comandos novos produzem um objeto JSON com `versao_esquema`, `comando`,
`codigo`, `motivo`, `mensagem` e `dados`. A mensagem é humana; o motivo é o
token estável usado para decisão.

## Códigos

- 0: sucesso ou consulta.
- 2: uso ou configuração.
- 3: recusa, inelegibilidade ou divergência.
- 4: pendência ou efeito desconhecido.
- 5: trava ocupada.
- 6: dependência externa sem efeito demonstrado.
- 7: efeito parcial conhecido.

## Leitura

```bash
frequenciapp-manutencao-lab situacao --json
frequenciapp-manutencao-lab backup listar --json
frequenciapp-manutencao-lab backup verificar --conjunto ID --remoto --json
frequenciapp-manutencao-lab versao --json
```

Leitura não autoriza escrita e não deve ser usada como prova de restauração.

## Backup

```bash
frequenciapp-manutencao-lab backup criar --simular --json
frequenciapp-manutencao-lab backup criar --json
```

A simulação não executa dump, não cria estado e não envia ao espelho. A criação
real exige perfil protegido e confirmação local e remota. O estado remoto fica
pendente antes do upload; uma falha incerta bloqueia nova cópia até a
conciliação.

```bash
frequenciapp-manutencao-lab backup conciliar \
  --tentativa ID \
  --decisao recusar \
  --confirmar-encerramento \
  --json
```

A conciliação encerra a pendência sem promover o conjunto e sem apagar arquivos. Restaurações exigem `--confirmar-encerramento`.

## Restauração de laboratório

```bash
frequenciapp-manutencao-lab restaurar \
  --conjunto ID \
  --origem local \
  --destino PERFIL \
  --confirmar \
  --json
```

Trocar `local` por `remoto` para a cópia do espelho. A origem remota não usa a
cópia local como fallback. O destino é fixo no perfil de laboratório. A intenção
é registrada antes do efeito e uma pendência no mesmo destino bloqueia nova
restauração até a conciliação.

## Diagnósticos legados

Continuam disponíveis com o contrato anterior: `estado`, `status`, `status-go`,
`comparar-compose`, `planejar-atualizacao` e `verificar-backup`. Consultar a
ajuda do binário antes de usar argumentos, porque cada diagnóstico tem o próprio
conjunto de opções.
