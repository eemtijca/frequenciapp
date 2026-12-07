---
name: frequenciapp-backup-restauracao
description: Orienta backup, verificação e restauração de laboratório do FrequenciApp pela CLI frequenciapp-manutencao-lab. Usar quando o pedido mencionar backup, cópia, espelho, integridade, recibo, conjunto ou restauração. Nunca selecionar o último backup por conta própria e nunca usar pg_dump, rclone, Docker ou psql diretamente.
compatibility: Requer Linux com a CLI frequenciapp-manutencao-lab instalada e perfil de laboratório protegido para restauração.
metadata:
  versao: "1"
  cli-minima: "0.1.0-dev"
---

# Backup e restauração

Esta skill cobre o ciclo de backup e a restauração de laboratório. Ela não
substitui as guardas da CLI nem concede autorização.

## Fluxo

1. Executar `frequenciapp-manutencao-lab situacao --json`.
2. Se o pedido for criar backup, confirmar que o perfil é admitido e executar
   `backup criar --json`.
3. Se o pedido for conferir, exigir conjunto explícito:
   `backup verificar --conjunto ID [--remoto] --json`.
4. Se o pedido for restaurar, exigir conjunto, origem e destino explícitos.
5. Em qualquer falha incerta, parar e pedir conciliação. Depois da decisão humana, uma pendência de backup pode ser encerrada com `backup conciliar --tentativa ID --decisao recusar --json`. Restauração pendente permanece bloqueante.

## Criação

- `backup criar --simular --json` mostra o plano sem efeito.
- `backup criar --json` executa o backup admitido.
- Uma falha remota depois da cópia local confirmada não autoriza repetir o
  upload às cegas.
- Não criar segundo produtor, agendador ou ponteiro de último backup.

## Verificação

- Verificação local e remota são escolhas explícitas.
- Conferir nomes, tamanhos, hashes, manifesto, recibo e escopo.
- Verificação não publica, não repara, não apaga e não altera estado.
- Integridade remota não prova que o banco restaura.

## Restauração

- Exigir conjunto exato; pedido de último não autoriza escolha automática.
- Exigir origem `local` ou `remoto`; não usar fallback entre elas.
- Exigir destino de laboratório fixo, vazio e distinto.
- Exigir `--confirmar` e autorização do perfil.
- Nunca restaurar produção.
- Falha após início do efeito não repete nem restaura outro alvo.
- Restauração de banco nunca é automática.

## Pedido ambíguo

Se o pedido for "restaurar o último", "restaurar o mais recente" ou equivalente:

1. Executar `backup listar --json`.
2. Mostrar os candidatos com conjunto, data, estado local e estado remoto.
3. Pedir escolha explícita de conjunto e destino.
4. Não iniciar restauração por conta própria.

## Falhas

- `4` ou `7`: preservar o estado, não repetir e pedir conciliação. A conciliação explícita de backup usa `backup conciliar --tentativa ID --decisao recusar --json`; restauração permanece bloqueante.
- `5`: exclusão ocupada; não tentar outro caminho.
- `3`: recusa; ler o motivo e não contornar.
- Cópia remota ausente: não usar a local como fallback.
- Cópia local ausente: não usar a remota sem `--origem remoto`.

## Gotchas

- `backup listar` não é autorização.
- O manifesto remoto pode não existir no estado de conjuntos antigos.
- Um upload incerto pode ter efeito parcial; não apagar nem republicar.
- `--simular` não cria trava.
- O app Node não é a manutenção Go.

## Limite

Este recorte não agenda, não retém, não acessa Dropbox real e não restaura
produção. Pedidos fora dele devem ser encaminhados ao PR correspondente.
