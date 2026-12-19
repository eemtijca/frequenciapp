# Restauração do backup legado

Receita canônica de restauração dos conjuntos do produtor legado
(`scripts/servidor/backup-banco.sh`), mantido ativo até o corte único. O
executor `frequenciapp-manutencao` produz outro formato, com manifesto `.json`,
evidência de origem e confirmação separada; para esses conjuntos vale a
[restauração em produção do módulo](../manutencao/README.md#restaurar-em-produção-manual)
e nunca os scripts desta página. O contrato do executor novo está em
[backup-servidor.md](backup-servidor.md).

## Retenção que rege o produtor legado

- `BACKUP_RETER_DIAS` (padrão 30) define a idade mínima e
  `BACKUP_RETER_MINIMO` (padrão 5) preserva os conjuntos confirmados mais
  recentes.
- A confirmação exige o recibo `<base>.confirmado.json` versão 1 em
  `ESTADO_DIR/recibos`, com escopo, alvo, formato, destinatário, lista exata de
  artefatos e hashes. Nome parecido ou upload incompleto não autoriza exclusão
  por prefixo.
- `BACKUP_RETER_REMOTO=true` habilita a limpeza remota opcional. O modo `url`
  suspende conservadoramente os expurgos local e remoto; o perfil Dropbox
  opt-in tem autoridade e journal próprios, descritos em
  [dropbox-retencao.md](dropbox-retencao.md#retenção).
- A retenção não prova recuperação. O campo `recuperacaoExercitada` permanece
  `false` no recibo, inclusive depois do ensaio. O ensaio e a comparação com a
  origem são evidências separadas, descritas em
  [Chave em estação isolada](#chave-em-estação-isolada). Cópias legadas exigem
  adoção e verificação explícitas.

## Modos e chaves

- `BACKUP_MODO=compose` executa `pg_dump` pelo serviço do banco no Compose e
  não exige `pg_dump` no host. `BACKUP_MODO=url` usa
  `BACKUP_DATABASE_URL` ou `DIRECT_URL`, exige cliente PostgreSQL 17 e, para
  produzir e conferir o backup, exige acesso de leitura a
  `pg_control_system().system_identifier`; sem a função ou permissão, a rotina
  recusa e não concede privilégios nem altera o banco.
- No GPG, a chave pública fica no servidor e a privada, protegida por senha ou
  não, fica em cofre offline com dois custodiantes. No age, o arquivo de
  destinatários fica no servidor e a chave privada fica fora dele. O
  fingerprint ou hash público precisa ser conferido por canal independente.
- O `rclone.conf` fica em `/etc/frequenciapp/rclone.conf`, com modo 600, e não
  entra no Git. A chave privada nunca é copiada para o servidor, para o
  manifesto, para o estado ou para a linha de comando.

## Download e conferência

O download remoto usa apenas rclone, inclusive quando o destino é o Dropbox
adotado, e depende de `BACKUP_REMOTO`, `BACKUP_RCLONE_CONFIG` e do estado local
em `ESTADO_DIR/ultimo-backup.json`. O fluxo de `scripts/servidor/baixar-backup.sh`
é:

1. Ler o recibo, o arquivo, o checksum e o destino do ponteiro
   `ultimo-backup.json`.
2. Recusar recibo legado, nome inválido, checksum inválido ou destino atual
   diferente do registrado.
3. Baixar o recibo para um estágio privado e conferir o nome, o destino e os
   artefatos listados.
4. Baixar todos os artefatos e conferir com `recibos.mjs conferir`.
5. Conferir o SHA-256 do dump e, quando existir, o do arquivo de ambiente.
6. Mover o conjunto conferido para `--destino` ou manter o estágio privado e
   imprimir o caminho.

No servidor produtor, faça apenas o download e a conferência:

```bash
scripts/servidor/baixar-backup.sh --destino /var/backups/frequenciapp/restauracao
```

O atalho `--restaurar` encaminha o dump conferido para `restaurar.sh` com
`--arquivo`, `--checksum` e `--confirmar`, além das opções seguintes. Para
um arquivo cifrado, use-o apenas na estação autorizada que tem acesso à
chave privada e ao alvo confirmado. Se o script precisar rodar no produtor,
use o [fluxo por entrada padrão](#chave-em-estação-isolada) sem copiar a
chave para o servidor.

Exemplo na estação autorizada:

```bash
scripts/servidor/baixar-backup.sh --destino /var/backups/frequenciapp/restauracao --restaurar
```

Execute o download como o usuário das rotinas, normalmente `frequenciapp`, ou
com `sudo` quando o estado e o destino exigirem. Não amplie a permissão do
estado ou do token para permitir o comando com outra conta. Sem `--destino`, o
estágio privado é mantido no sucesso e o caminho é impresso; em falha, o
estágio é removido. Prefira `--destino` para ter um caminho estável. O
download não precisa de `BACKUP_DROPBOX_CONFIG` e continua funcionando com
rclone quando o token nativo está indisponível; manter o `rclone.conf` e o
remote válidos faz parte da recuperação.

O helper sempre seleciona o conjunto de `ultimo-backup.json`. Ele confere os
bytes que baixa; não recebe uma cópia local escolhida nem a compara com o
hash de um recibo obtido por fonte independente. Sem essa evidência para a
cópia local, não declare a conferência independente concluída. Nenhuma dessas
conferências comprova, por si só, que a restauração funcionou.

## Restauração em Compose

Execute o exemplo com arquivo cifrado apenas na estação autorizada que pode
decifrá-lo e operar o Compose do alvo confirmado. Se o script precisar rodar
no produtor, use o [fluxo por entrada padrão](#chave-em-estação-isolada).

```bash
scripts/servidor/restaurar.sh \
  --arquivo /var/backups/frequenciapp/banco/frequenciapp-20261107T033000Z-a1b2c3d4.dump.age \
  --confirmar
```

O script:

1. Monta e confere a instalação Compose.
2. Confere o checksum pelo `.sha256` ao lado do arquivo ou por `--checksum`.
3. Decifra com GPG ou age em diretório privado.
4. Valida o formato com `pg_restore -l`.
5. Cria um banco descartável e restaura o dump nele.
6. Confere o histórico de migrações, as tabelas e os dados no banco validado.
7. Cria uma cópia de segurança antes da troca, salvo `--sem-copia`.
8. Para a aplicação.
9. Renomeia o banco em uso para um nome de recuperação e o banco validado para
   o nome de produção em uma única transação. Uma falha entre as renomeações
   desfaz a troca parcial; a recuperação reconhece tanto a troca completa
   quanto a ausência de troca.
10. Sobe a aplicação e aguarda a saúde.
11. Em falha, mantém ou volta ao banco anterior e tenta religar a aplicação.
12. Preserva o banco anterior até a conferência, salvo
    `RESTAURAR_MANTER_ANTERIOR=false`.

O modo Compose recusa a restauração quando o banco em uso tem schemas fora de
`DATABASE_SCHEMA`. O dump cobre apenas esse schema e a troca do banco inteiro
perderia os demais. Preserve o banco e use um fluxo separado que cubra todos os
schemas necessários. `--sem-copia` dispensa a cópia de segurança do banco
anterior e só deve ser usado com decisão explícita de risco. Depois de conferir
login, saúde e migrações, remova o banco anterior com o comando exibido pelo
script; o descarte não é automático por padrão.

## Restauração em banco externo

Antes de executar, confira se o ambiente protegido lido pela instalação
define `BACKUP_MODO=url`, se `BACKUP_DATABASE_URL` (ou `DIRECT_URL` na ausência
da primeira) aponta para o destino da restauração e se
`BACKUP_RESTAURACAO_URL_VALIDACAO` aponta para um banco descartável distinto.
Definir apenas a URL de validação não seleciona o modo URL; o padrão é
`compose`. Pare a aplicação e drene os escritores externos pela plataforma.
Não exponha as URLs de conexão em argumentos ou logs.

Execute o exemplo com arquivo cifrado apenas na estação autorizada que pode
decifrá-lo e acessar os destinos conferidos. Se o script precisar rodar no
produtor, use o [fluxo por entrada padrão](#chave-em-estação-isolada).

```bash
scripts/servidor/restaurar.sh \
  --arquivo /caminho/backup.dump.age \
  --confirmar
```

O script não controla o runtime externo. Ele cria a cópia de segurança por
padrão antes de comparar as duas identidades e recusar destinos coincidentes.
Confira os destinos antes do comando: uma recusa interna pode deixar a cópia
gravada e iniciar uma tentativa de recuperação do destino com ela. Em caso
de falha, confira o banco, o recibo e os logs antes de repetir. `--sem-copia`
e `--sem-validacao` dispensam, respectivamente, a cópia de segurança e o
ensaio no descartável. Não são o caminho normal e exigem decisão explícita.
A restauração usa
`pg_restore --clean --if-exists --no-owner --no-acl --single-transaction
--exit-on-error` e grava `ESTADO_DIR/ultima-restauracao.json`.

## Chave em estação isolada

Para não copiar a chave privada para o servidor produtor, decifre em uma
estação autorizada. O exemplo pressupõe que `restaurar.sh` roda na mesma
estação, com o ambiente do alvo já conferido:

```bash
age --decrypt -i backup-age.txt backup.dump.age |
  scripts/servidor/restaurar.sh --entrada - --checksum HASH_SHA256_DO_DUMP \
    --confirmar
```

Se a restauração roda em outro host, execute `restaurar.sh` no destino correto
e entregue à sua entrada padrão somente o dump decifrado por um canal cifrado
e autenticado. A chave privada e a passphrase não acompanham o fluxo.

Para `--entrada -`, `--checksum` é obrigatório: informe em 64 dígitos
hexadecimais minúsculos o SHA-256 do dump recebido em texto claro, não o do
arquivo cifrado. Com `--arquivo`, o script usa o `.sha256` adjacente ou, se
ele não existir, `--checksum` do próprio arquivo fornecido. Para um arquivo
cifrado, essa conferência é feita antes da decifração.

O fluxo por entrada padrão materializa o dump em diretório temporário
privado; não é um fluxo sem texto claro em disco. A área é removida em
sucesso, erro e sinais tratáveis; `SIGKILL` exige diagnóstico de resíduos.
Use `--sem-copia` somente quando já houver cópia anterior garantida ou houver
decisão explícita de risco.

A decifração nativa GPG exige `BACKUP_GPG_CHAVE_PRIVADA` explícita e usa
`--batch --pinentry-mode error`, sem prompt nem cache pessoal. Para chave GPG
protegida, decifre externamente na estação autorizada e entregue apenas o dump
por `--entrada -`. Não remova a passphrase, não transfira a chave privada por
conveniência e não coloque a passphrase em argumento, ambiente ou log. No age,
use `BACKUP_AGE_CHAVE_PRIVADA` apenas na estação autorizada, se a restauração
rodar nela; a chave não volta ao produtor.

No ensaio em instalação isolada, use a chave privada correta guardada fora do
servidor, restaure o conjunto escolhido com o mesmo `restaurar.sh` e compare o
resultado com o retrato independente da origem, incluindo dados agregados,
schema, constraints, migrações, login e `/api/saude`. Listagem com
`pg_restore -l` e verificação de checksums não substituem o ensaio.

O ensaio não gera `recuperacao-migracoes-auto.json`. Na política opt-in de
migrações automáticas com Controlador adotado, o administrador publica esse
registro separadamente após conferir o resultado, conforme o
[procedimento do Controlador](controlador-manutencao.md#registro-de-recuperação-para-migrações-automáticas).
Fora desse perfil, guarde a evidência do ensaio sem criar esse registro.

## Depois da restauração

- Conferir `/api/saude`.
- Conferir login e uma chamada.
- Executar `prisma migrate status`.
- Conferir contagens agregadas.
- Revisar a fila e os vínculos das planilhas antes de reativar envios.
- Conferir o `AUTH_SECRET` usado. Um segredo diferente exige reconectar o
  Google.
- Conferir o banco anterior e removê-lo somente depois da validação.
- Conferir `ultima-restauracao.json` em `/var/lib/frequenciapp`.

## Escopo, diagnóstico e privacidade

O dump usa `--schema` quando `DATABASE_SCHEMA` está definida e exclui
publicações e assinaturas. Roles, ACLs, extensões e outros objetos globais não
fazem parte do arquivo e precisam existir ou ser recriados no destino. A
restauração usa `--no-owner` e `--no-acl`; as permissões são definidas pela role
que executa o comando.

Em falha de restauração, conferir o checksum, se a chave privada é a mesma da
cópia, a versão do `pg_restore`, as permissões da role para criar, renomear e
remover bancos, `BACKUP_RESTAURACAO_URL_VALIDACAO` no modo URL, se a aplicação
voltou após a reversão, se o banco anterior permanece e
`ultima-restauracao.json`. Em GPG, conferir `BACKUP_GPG_DESTINATARIO` e a chave
pública importada no home temporário; em age, se a chave privada corresponde
ao backup. Em rclone, conferir permissão 600 do `rclone.conf`, token, endpoint,
pasta e `RCLONE_CONFIG_PASS`, sem imprimir o arquivo integral.

O dump contém dados pessoais de menores. Restrinja o acesso ao diretório local,
ao destino remoto e às chaves. O provedor vê arquivos cifrados e metadados como
nomes, tamanhos e horários. A restauração grava texto claro apenas no
diretório temporário privado e o remove ao final. Nenhum teste usa dados reais
de alunos, chaves reais ou credenciais de produção.
