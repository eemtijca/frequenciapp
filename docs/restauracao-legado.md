# Restauração histórica do backup legado

Os conjuntos anteriores à CLI `frequenciapp-manutencao` foram produzidos pelo
antigo produtor Bash do banco, com dump cifrado em GPG ou age, recibos
`.confirmado.json`, ponteiro `ultimo-backup.json` e retenção configurada por
`BACKUP_RETER_DIAS`, `BACKUP_RETER_MINIMO` e `BACKUP_RETER_REMOTO`. O produtor,
os scripts de download e de restauração e o perfil Dropbox foram retirados do
repositório. Esta página mantém somente o procedimento manual para recuperar
cópias históricas que ainda existam no armazenamento.

Para conjuntos atuais, com manifesto `.json`, evidência de origem e
confirmação própria do executor Go, use a
[restauração em banco scratch](../manutencao/README.md#restaurar-em-produção-manual)
e o contrato de [backup-servidor.md](backup-servidor.md). A restauração
histórica não substitui esses conjuntos nem converte o formato antigo.

## Preservação e chaves

- Guarde o dump cifrado, os arquivos laterais e o recibo confirmado em
  armazenamento separado do servidor. O recibo registra o nome do dump, o
  destino, o checksum e o formato de cifra.
- No GPG, a chave pública fica no servidor e a chave privada, com ou sem senha,
  fica em cofre offline com dois custodiantes. No age, a chave privada fica
  fora do servidor. Nunca copie a chave privada para o servidor, para o
  manifesto ou para a linha de comando.
- O `rclone.conf` e as credenciais do destino são segredos de custódia
  equivalente. Mantenha as chaves antigas enquanto existirem cópias que
  dependam delas.
- Um arquivo de backup histórico não é apagado por esta operação. A retenção
  antiga não é reexecutada pelo repositório; preserve os arquivos até que a
  cópia escolhida seja conferida e a remoção seja decidida pela escola.

## Download e conferência

Identifique no acervo o conjunto anterior à migração ou ao incidente. Baixe o
dump e seus arquivos laterais com o cliente de armazenamento usado pela
escola, conferindo o SHA-256 do arquivo contra o `.sha256` ao lado ou contra o
recibo confirmado. Se o conjunto veio por rclone, prefira um perfil somente
leitura e uma cópia local em diretório privado, criado com `umask 077`.

O nome do dump pode indicar o projeto, a data e o formato de cifra, mas não
comprova o escopo. Confira no recibo o banco, o schema e o destino esperados
antes de decifrar. Um download concluído sem o checksum correspondente não é
uma cópia conferida. Nenhuma dessas conferências prova, por si só, que a
restauração funciona.

## Chave em estação isolada

Decifre em uma estação autorizada, preferencialmente descartável, com a chave
privada correta e sem conexão com o banco de produção. O texto claro do dump
contém dados pessoais de menores: use diretório privado, limite o acesso e
remova o arquivo temporário ao final.

Com age, a chave privada fica fora do servidor e é informada apenas na
estação autorizada:

```bash
age --decrypt -i /caminho/chave-age.txt dump-historico.dump.age \
  > /caminho/privado/dump-historico.dump
```

Com GPG, use um keyring local com a chave privada correspondente e mantenha a
passphrase fora de argumentos, ambiente e logs:

```bash
gpg --batch --pinentry-mode ask --output /caminho/privado/dump-historico.dump \
  --decrypt dump-historico.dump.gpg
```

Se a chave não puder ser usada com segurança, decifre com ferramenta externa
na estação autorizada e transfira apenas o dump claro por canal cifrado e
autenticado para o host do banco de ensaio. Não copie a chave para o servidor
produtor e não desative a passphrase.

## Restauração em banco scratch

Restaure sempre primeiro em um banco PostgreSQL 17 descartável, diferente do
banco em uso. Crie o banco com um papel que possa criar e remover bancos, sem
alterar o banco de produção:

```bash
createdb --host /var/run/postgresql --port 5432 --username postgres \
  frequencia-restore-historico
pg_restore --list /caminho/privado/dump-historico.dump > /caminho/privado/indice.txt
pg_restore --host /var/run/postgresql --port 5432 --username postgres \
  --dbname frequencia-restore-historico --clean --if-exists --no-owner \
  --no-acl --single-transaction --exit-on-error /caminho/privado/dump-historico.dump
```

Confira o índice antes de restaurar: ele precisa listar tabelas, constraints e
o schema esperado. O dump pode conter somente o schema exportado na época,
conforme `DATABASE_SCHEMA`; roles, ACLs, extensões e outros objetos globais
não fazem parte do arquivo. Se o banco de ensaio já contiver objetos, descarte
o banco scratch antes de repetir. Em falha de `pg_restore`, leia o erro antes
de tentar outro arquivo.

Depois da restauração no scratch, compare com a origem independente que
houver: contagens agregadas, tabelas, constraints, histórico de migrações e
uma aplicação de teste apontada somente para o scratch. Não valide o dump em
produção nem faça `pg_restore` diretamente no banco vivo.

## Promoção manual

A promoção ao banco vivo não é automática e exige ordem explícita, gatilhos
suspensos e escritores drenados. Se o conjunto restaurado em scratch for
escolhido para substituir o banco em uso, siga a mesma disciplina do
[runbook de restauração em produção](../manutencao/README.md#restaurar-em-produção-manual):
pare a aplicação e os workers, confirme que não há sessões ou transações de
escrita ativas, preserve o banco anterior com outro nome e faça a troca em uma
transação. Em qualquer falha, mantenha o banco anterior e o scratch, reponha o
ambiente e confira a saúde antes de reabrir o tráfego.

## Depois da restauração

- Confira `/api/saude`.
- Confira login e uma chamada.
- Execute `pnpm exec prisma migrate status`.
- Confira contagens agregadas, fila e vínculos das planilhas antes de reativar
  envios.
- Confira o `AUTH_SECRET` usado; um segredo diferente exige reconectar o
  Google.
- Remova o banco scratch e o dump claro temporário somente depois da
  conferência, por decisão registrada.
- Registre o arquivo escolhido, o banco scratch, a validação e o resultado no
  relatório operacional, sem dados nominais de alunos.
