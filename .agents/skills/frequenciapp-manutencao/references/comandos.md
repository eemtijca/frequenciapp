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
frequenciapp-manutencao situacao --json
frequenciapp-manutencao backup listar --json
frequenciapp-manutencao backup verificar --conjunto ID --remoto --json
frequenciapp-manutencao versao --json
```

Leitura não autoriza escrita e não deve ser usada como prova de restauração.

## Backup

```bash
frequenciapp-manutencao backup criar --simular --json
frequenciapp-manutencao backup criar --json
```

A simulação não executa dump, não cria estado e não envia ao espelho. A criação
real exige perfil protegido e confirmação local e remota.

## Restauração de laboratório

```bash
frequenciapp-manutencao restaurar \
  --conjunto ID \
  --origem local \
  --destino PERFIL \
  --confirmar \
  --json
```

Trocar `local` por `remoto` para a cópia do espelho. A origem remota não usa a
cópia local como fallback. O destino é fixo no perfil de laboratório.

## Diagnósticos legados

Continuam disponíveis, com o contrato anterior:

```bash
frequenciapp-manutencao estado
frequenciapp-manutencao status
frequenciapp-manutencao status-go
frequenciapp-manutencao comparar-compose
frequenciapp-manutencao planejar-atualizacao
frequenciapp-manutencao verificar-backup
```
