# Backup de planilhas

Módulo próprio da cópia externa das planilhas. Uma responsabilidade: baixar os arquivos da origem, montar o pacote protegido, publicar no destino e confirmar a integridade da cópia enviada. Banco de dados, atualização do aplicativo e agendamento ficam fora deste módulo.

## Entradas

Configuração por ambiente, validada antes de qualquer transferência:

- `BACKUP_ORIGEM`: perfil rclone de origem, no formato `remoto:pasta`.
- `BACKUP_DESTINO`: perfil rclone de destino, em pasta separada da origem.
- `BACKUP_CHAVE`: chave de recuperação do pacote, com 32 a 256 caracteres.
- `BACKUP_RCLONE_CONFIG`: caminho absoluto do arquivo privado do rclone, com permissão 600.
- `RCLONE_CONFIG_PASS`: opcional, quando a configuração do rclone está cifrada.

O entrypoint do contêiner (`interno.sh`) aceita ainda `BACKUP_PLANILHAS_LOCAL` e `BACKUP_PLANILHAS_DIR` para a cópia local, e `BACKUP_RETER_DIAS` e `BACKUP_RETER_MINIMO` para a retenção local de cópias confirmadas.

## Entrypoints

- `interno.sh`: entrada do contêiner de backup. Chama `backup-externo.mjs`, mantém a cópia local confirmada quando habilitada e aplica a retenção local de conjuntos confirmados.
- `backup-externo.mjs`: rotina agnóstica de provedor. Sem argumentos, executa o ciclo completo e imprime o resumo JSON na saída padrão. Com `--conferir ARQUIVO`, confere um pacote existente e imprime a contagem de arquivos.
- `backup-actions.sh`: adaptador do runner de CI. Valida os segredos, materializa a configuração do rclone em diretório temporário privado apenas no runner e remove os temporários ao concluir, falhar ou receber interrupção.

## Saídas

- Artefato remoto: um arquivo ZIP cifrado com AES-256 no destino, publicado com `rclone copyto --immutable`.
- Comprovante remoto: o mesmo nome com o sufixo `.confirmado.json`, publicado depois da releitura integral do artefato enviado e da conferência de tamanho e SHA-256.
- Cópia local opcional em `BACKUP_PLANILHAS_DIR`, com os mesmos identificadores e os mesmos hashes conferidos antes de a rotina concluir.
- Resumo na saída padrão do entrypoint principal: objeto JSON com `versao`, `arquivo`, `exportadoEm`, `sha256`, `bytes` e `arquivos`.

## Códigos de saída

- `0`: ciclo concluído e cópia conferida, ou conferência de pacote concluída.
- `1`: configuração inválida, transporte não confirmado, integridade divergente ou argumentos fora do padrão. Em falha, as cópias anteriores são preservadas e nenhum comprovante novo é publicado.

## Dependências

Node.js para os módulos JavaScript e Bash para os entrypoints. O transporte externo é o binário `rclone`, chamado com a configuração indicada em `BACKUP_RCLONE_CONFIG`. Nenhuma dependência de npm é necessária: os módulos usam apenas a biblioteca padrão do Node.

A imagem de backup é construída a partir do `Dockerfile` em `infra/servidor/backup/` com contexto na raiz do repositório, porque este módulo entra na imagem por cópia do contexto e não pela imagem do aplicativo.
