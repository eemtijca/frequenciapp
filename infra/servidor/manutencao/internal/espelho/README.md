<!-- Documenta o transporte e a verificação do espelho local de backups. -->

# Espelho local de backups

Este pacote transporta os bytes já cifrados para um espelho local descartável. Não abre o banco, decifra artefatos, carrega configurações de rclone, acessa a rede ou autoriza retenção. Também não altera a CLI, o catálogo, os recibos nem o ponteiro do último backup.

## Contrato

- `AbrirLocal` recebe o caminho absoluto do rclone confiável e o diretório de destino autorizado pela configuração do chamador. O destino deve existir, ter modo `0700` e pertencer ao usuário efetivo. Seu descritor fica aberto até `Close`; a troca do inode no caminho configurado invalida a operação. O pacote aceita tmpfs, ext, XFS e Btrfs, com nomes sensíveis a maiúsculas e minúsculas e suporte a `link` e `fsync`. O ensaio usa tmpfs. Não há fallback para URLs, NFS, FUSE ou outros sistemas de arquivos.
- O chamador fornece `Manifesto` a partir de uma autoridade independente do espelho: destino, base e nome, tamanho e SHA-256 de cada membro. A autenticação do recibo, a validação de seu escopo no catálogo e a resolução da configuração ficam no chamador; não derive o manifesto do objeto que será conferido. Os únicos membros aceitos são o dump `age` ou `gpg`, seu sidecar canônico, o par opcional de ambiente na mesma cifra e o recibo. A ordem de entrada não altera a ordem de publicação.
- `Publicar` lê os membros diretamente no diretório de origem, como o diretório da base produzido por `copia.Gerar`. Prepara os objetos faltantes, sincroniza os bytes e cria os nomes finais sem substituir os existentes. Relê os demais membros antes de publicar o recibo por último. Só retorna sucesso depois de reler também o recibo. Uma nova publicação pode completar uma tentativa sem recibo se a origem completa e todos os objetos já presentes conferirem. Se o recibo já existe, a chamada apenas verifica e sincroniza o conjunto: nunca repara uma cópia confirmada incompleta nem muda o recibo para indicar nova confirmação.
- `Verificar` relê cada membro do conjunto na cópia escolhida. A leitura exige nome exato, arquivo regular privado, sem symlink, identidade estável, tamanho e SHA-256 iguais aos do manifesto. O rclone usa apenas o backend `local` sobre o descritor aberto, com `--config=/dev/null`, ambiente fechado, leitura com limite e saída descartada após calcular o hash. Os limites são 1 MiB para o recibo, 1 TiB por objeto cifrado e cinco minutos para toda a operação, ou prazo menor imposto pelo contexto.
- `Baixar` devolve o caminho de um estágio privado cuja subpasta `Base` contém o conjunto íntegro. Nenhum caminho é devolvido em falha. A saída contém os bytes originais, sem atestar que a cifra abre ou que os dados restauram. O chamador conserva a custódia e remove o estágio entregue quando não precisar mais dele.

A exclusão entre operações, a custódia do binário e dos diretórios pais e a ausência de escritores externos cabem ao chamador. A publicação protege os nomes individuais contra corrida por meio da criação sem sobrescrita, mas não é uma transação do conjunto. Uma interrupção pode deixar artefatos parciais ou um estágio privado órfão. Uma falha tardia não autoriza limpar objetos já publicados nem inferir sucesso: releia o conjunto com a mesma autoridade. Este ensaio não qualifica Dropbox, persistência após perda de energia, restauração PostgreSQL nem expurgo.

## Ensaio sem credenciais

Use Go 1.26 e rclone já disponíveis. `FREQUENCIAPP_RCLONE_TESTE` habilita o teste real apenas em sandbox Linux sem privilégios, rede externa, homes do host e socket Docker. O pacote usa diretórios privados temporários e arquivos sintéticos opacos, sem chaves de cifra. Sem a variável, os casos de integração são pulados, não aprovados.

Exemplo a partir da raiz do módulo, com `SDK` apontando para uma distribuição Go preparada e `RCLONE` para o executável estático confiável:

```bash
setpriv --no-new-privs bwrap --unshare-all --unshare-user --disable-userns \
  --cap-drop ALL --die-with-parent --new-session --clearenv --proc /proc --dev /dev \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib \
  --symlink usr/lib64 /lib64 --ro-bind "$SDK" /sdk --ro-bind "$RCLONE" /rclone \
  --ro-bind "$PWD" /src --tmpfs /tmp --dir /run --chdir /src \
  --setenv PATH /sdk/bin:/usr/bin:/bin --setenv HOME /tmp --setenv GOCACHE /tmp/cache \
  --setenv GOPATH /tmp/gopath --setenv GOTOOLCHAIN local --setenv GOENV off \
  --setenv GOWORK off --setenv GOPROXY off --setenv GOSUMDB off --setenv CGO_ENABLED 0 \
  --setenv FREQUENCIAPP_RCLONE_TESTE /rclone \
  /sdk/bin/go test -v -count=1 ./internal/espelho
```
