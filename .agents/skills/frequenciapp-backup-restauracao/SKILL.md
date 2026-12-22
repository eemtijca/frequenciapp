---
name: frequenciapp-backup-restauracao
description: Opera a CLI frequenciapp-manutencao para backup, verificação e restauração em banco scratch no FrequenciApp. Use quando o pedido envolver criar ou conferir um conjunto de backup, confirmar uma cópia remota ou restaurar uma cópia descartável.
compatibility: Linux com Docker Compose, rclone e age ou gpg. A CLI é o produtor canônico; conjuntos históricos seguem o procedimento manual em docs/restauracao-legado.md.
metadata:
  versao: "4"
  estado: "ativa"
  cli-minima: "0.2.0-dev"
---

# Backup e restauração

Esta skill orienta o agente a usar a CLI `frequenciapp-manutencao` do módulo
`manutencao/`. A interface completa está em
[manutencao/README.md](../../../manutencao/README.md). O executor Go é o
produtor canônico do backup agendado e da restauração em banco scratch; os
conjuntos históricos do produtor Bash têm apenas o procedimento manual de
[restauração histórica](../../../docs/restauracao-legado.md).

## Ordem humana

1. Uma ordem genérica autoriza apenas leitura: `situacao`, `verificar` e
   `versao`.
2. `backup`, `confirmar-remoto` e `restaurar` são mutações. Exija ordem humana
   explícita nesta conversa, com a ação e o conjunto exato, quando aplicável.
   Nunca trate uma leitura como autorização para criar, confirmar ou restaurar.
3. Antes da mutação, apresente ao humano:
   - o comando exato que será executado;
   - o conjunto, a origem e o destino remoto, quando houver;
   - o alvo da restauração e a regra de nome do banco scratch que será gerado;
   - o caminho da identidade age, quando o tipo de cifra for age;
   - os riscos e o que não será alterado.
   Depois pare e aguarde a ordem.
4. Execute uma vez, em modo máquina, com `--json`. Para `confirmar-remoto` e
   `restaurar`, use `--confirmar`. Para `backup`, não existe prompt de
   confirmação, mas a ordem explícita continua obrigatória.
5. Faça a pós-checagem somente leitura: `situacao --json`, o `verificar`
   aplicável e, na restauração, a conferência do banco scratch. Relate o
   conjunto, o destino, o scratch e o resultado.

## Leituras

```bash
frequenciapp-manutencao versao --json
frequenciapp-manutencao situacao --json
frequenciapp-manutencao verificar --conjunto <nome> --json
frequenciapp-manutencao verificar --conjunto <nome> --remoto --json
```

O `situacao` mostra o inventário local e as confirmações históricas em campos
separados, inclusive quando o manifesto local faltar. Distingue espelho
correspondente, divergente, ausente, inválido ou de leitura inconclusiva.
Ele só lê manifestos e confirmações,
sem reler dumps nem consultar a rede. As contagens e a testemunha cobrem apenas
o schema `public`. O `verificar` calcula os hashes e tamanhos, confere o
`.sha256`, exige objetos remotos como arquivos únicos e não escreve estado,
inclusive em `verificar --remoto`, que nunca grava confirmação. Não há fallback
entre a origem local e a remota.

O backup passa o `rclone.conf` original diretamente ao `rclone`; as operações
remotas sem upload (`verificar --remoto`, `confirmar-remoto` e restauração
remota) usam uma cópia temporária privada da configuração, e o original não é
alterado pela CLI.

## Backup

```bash
frequenciapp-manutencao backup --json
frequenciapp-manutencao backup --simular --json
```

O backup cria um conjunto novo, com dump cifrado em streaming, manifesto
imutável e confirmação remota separada. Ele não pede confirmação e não remove
conjuntos antigos. Use `--simular` para validar configuração, Compose e uma
consulta de leitura, sem criar arquivo ou trava. A testemunha usa representação
determinística em `DateStyle=ISO, YMD`, `TimeZone=UTC`, `IntervalStyle=postgres`
e `extra_float_digits=3`. O manifesto v1 tem no máximo 1 MiB, exatamente um
dump `<conjunto>.dump.age` ou `<conjunto>.dump.gpg`, sem campos extras, e é
validado antes de publicar o nome final. Fluxo vazio, manifesto inválido ou
colisão sem efeito não publicam; falha depois do link é `publicacao_parcial`.

Falha na publicação ou na releitura remota retorna código `1`, preserva o
conjunto local e informa o identificador exato; a confirmação não é gravada. O
manifesto só é publicado depois do membro e do checksum, e a confirmação só
depois da releitura do manifesto. Antes de qualquer efeito remoto, o backup
grava em `conjuntos/<conjunto>.origem.json` a evidência de origem local emitida
por ele, ligada ao manifesto e ao membro. A confirmação registra
`evidenciaOrigem: manifesto-local`. Cada objeto remoto lido precisa ser arquivo
único, não diretório, com tamanho esperado e leitura limitada.

Nunca escolha o formato de backup, troque a cifra ou edite o arquivo de
configuração por conta própria. Uma mudança de cifra, destino ou caminho é
decisão do operador e publicação de um par novo pelo instalador nas etapas
seguintes.

## Confirmação remota

```bash
frequenciapp-manutencao confirmar-remoto --conjunto <nome> --confirmar --json
```

Use somente quando o manifesto remoto já tiver sido publicado e puder ser
relido. Em `dados.faseRemota` igual a `antes_do_manifesto` ou
`publicacao_incerta`, preserve o conjunto e faça primeiro `verificar --remoto`
com o mesmo ID; só considere a confirmação após resultado compatível com o
espelho local. O comando exige o
manifesto local como espelho de origem, sob a trava relê o manifesto e o membro
remotos, compara o hash do manifesto remoto com o espelho local, confere o
membro e grava o registro separado do mesmo conjunto. Ele não republica nem
altera o manifesto; sem espelho local ou com manifesto remoto ausente ou
divergente, a confirmação é recusada. Nunca repita o backup para "corrigir" uma
publicação sem antes revisar o conjunto local preservado.

## Restauração em banco scratch

```bash
frequenciapp-manutencao restaurar --conjunto <nome> --origem local --confirmar --json
frequenciapp-manutencao restaurar --conjunto <nome> --origem remoto --confirmar --json
```

No ramo age, acrescente `--identidade <arquivo>`. O caminho é fornecido pelo
humano na ordem; o agente nunca lê, copia, imprime ou registra o conteúdo da
chave privada. No ramo gpg, a chave privada precisa estar no keyring do usuário
que executa o comando; não exporte, importe ou mova a chave por conta própria.

A CLI prova em `postgres`, antes de criar o scratch, que o papel dedicado
tem `CREATEDB`, não pertence a outros papéis, não tem privilégios especiais,
não possui o banco protegido e não tem `CONNECT` efetivo ou sessão nele.
A origem local exige a evidência do backup em `conjuntos/<conjunto>.origem.json`
para o projeto e o banco configurados;
a origem remota exige confirmação local com `evidenciaOrigem: manifesto-local`,
o manifesto espelho local íntegro, a evidência de origem do backup e hashes de
manifesto e membro iguais. O dump é lido pelo mesmo
descritor sem link e copiado para estágio privado exclusivo antes do hash; o
download remoto também usa estágio privado. Depois de criar o banco scratch a
partir de `template0`, a CLI registra o OID, prova que o schema público está
vazio, restaura o dump conferido e compara as contagens e a testemunha do schema
`public`. O banco vivo não é alterado.

Se a prova de vazio falhar ou o destino não estiver vazio, a CLI recusa sem
restaurar e sem descartar o banco existente. Só depois de comprovar o término
dos processos, a limpeza reserva um novo nome sob bloqueio do PostgreSQL,
confere o OID e descarta apenas o banco reservado, sem forçar desconexões.
Se término ou identidade forem incertos, a CLI não
solicita descarte. Quando a solicitação foi enviada mas não confirmada, o
resultado do descarte é desconhecido. Ambos retornam `estado_incerto`.
Age e GPG rodam sem terminal de controle, sem prompt.

Se o serviço em uso não comprovar o isolamento do papel, use uma instância
PostgreSQL descartável e isolada. Na perda do host, siga a
[recuperação após perder o host](../../../manutencao/README.md#recuperar-após-perder-o-host):
recupere manifesto, origem e confirmação de custódia independente do remoto,
além da chave e do acesso ao transporte. Não crie prova de origem a partir
dos arquivos remotos. Informe sempre `--conjunto` na restauração remota.
A restauração em produção não é um comando desta CLI. A promoção do banco
restaurado em scratch ao banco vivo é manual e segue o
[runbook de restauração em produção](../../../manutencao/README.md#restaurar-em-produção-manual);
o runbook legado não vale para este formato. Conjuntos do produtor legado
seguem a [restauração legada](../../../docs/restauracao-legado.md).

## Parada e recusas

- Código `1`: falha operacional. Pare, preserve o estado e relate a mensagem.
  Em `estado_incerto`, preserve o registro de pendência que bloqueia novas
  mutações. Não repita, troque a trava nem remova banco, scratch ou temporário
  por conta própria. Relate o alvo, a tentativa e o que não pôde ser confirmado.
- Código `2`: uso, configuração ou confirmação ausente. Corrija os argumentos ou
  a configuração com o humano.
- Código `3`: outra operação está em curso. Não contorne a trava; aguarde.
- Código `4`: recusa de segurança, como divergência de hash, conjunto ausente
  ou destino não vazio. Pare e relate o motivo.

Não use `docker`, `psql`, `pg_dump`, `pg_restore`, `rclone`, `age`, `gpg` ou
`git` diretamente para contornar a CLI. Não selecione o último conjunto, não
apague conjuntos, não altere o estado à mão, não troque o formato de backup e
não use o runbook legado para conjuntos do formato novo. A promoção manual do
banco restaurado segue o runbook de produção do módulo.
A skill não concede privilégio; as guardas da CLI e as permissões do sistema
operacional continuam valendo.
