<!-- Define a decisão de atualização com troca do app e migração opcional. -->

# Decisão one-shot de atualização

Coordenação interna de uma única tentativa de atualização, sem ligação ao lançador estável, aos agendadores ou à produção.

`Executar` recebe do supervisor a política da `agenda`, os modelos Compose já resolvidos, os inventários Git e as expectativas de qualificação. A projeção é refeita com `troca.Preparar`. Mudanças fora da troca exclusiva, divergência de primeiro pai e histórico não conferido ou reescrito impedem a operação.

Sem migrações novas e sem insumos compostos, a troca continua em `compose.Implantar`. A classificação `requer_ensaio` só seleciona `compose.ImplantarComMigracao` quando há insumos locais protegidos em `Pedido.Transicao`. Essa classe não autoriza DDL: o runtime composto ainda exige as duas provas com assinaturas distintas, o lote fixado, custódia e recuperação comprovada. A sequência é consumida na intenção única, sob a mesma trava. Não há migração isolada, fallback, executor padrão, repetição, rollback ou retomada automática.

A janela e a autoridade são conferidas sob a trava antes da intenção e da partida, e também antes dos efeitos SQL na atualização composta. Depois de a partida síncrona retornar sem erro, o desfecho não depende de a janela permanecer aberta. Após o retrato final e antes de publicar o desfecho, o motor reconfirma sob a mesma trava a intenção e a autoridade para o alvo observado, além da custódia exigida na atualização composta. Se faltar prova conclusiva ou se a autoridade for revogada, a intenção permanece pendente e bloqueia novas partidas.

A suíte offline cobre as recusas compostas sem efeito e dois ciclos da troca exclusiva com trava física, journal e recibos assinados, mas com pilha sintética. Não comprova um ciclo composto. O par fixado atualmente no migrador não é uma passagem de primeiro pai, portanto continua recusado pela decisão one-shot. A fixture hospedada com Engines isolados é optativa e `go test ./...` não a executa. A agenda, a autoridade independente e a continuidade do journal continuam a cargo do supervisor protegido.

## Ensaio de admissão com primeiro pai real

`TestPrimeiroPaiDDLQA` materializa commits em Git privado e lê o primeiro pai no objeto commit e os bytes nos blobs. O filho direto acrescenta um único `ALTER TABLE ... ADD COLUMN` de coluna anulável, sem mudar o SQL anterior. `troca.CalcularExpectativaAditiva` exige `requer_ensaio`, histórico observado à parte, lote exato, léxico aditivo restrito e SHA-256 do backup obrigatório. Os pins da base e da evidência devem coincidir com o plano selado.

A ordem de `git ls-tree -rzt` para `prisma/migrations`, sem a entrada do diretório pai `prisma`, integra o hash dos inventários. Emissor e consumidor devem preservar a mesma ordem. O cálculo retorna apenas o vínculo do plano composto e o lote esperado, sem autenticar o corte administrativo, atestar o backup ou autorizar efeitos. Não é chamado por `Executar` ou pelo migrador operacional.

O cálculo recusa a mesma árvore com primeiro pai divergente, outro blob que não satisfaça o lote esperado e SQL não aditivo mesmo com os pins coerentes. Também recusa histórico ausente ou divergente e pin do backup ausente ou inválido. Já `Executar` continua bloqueando o mesmo filho direto: sem transição não há fallback e, com prova administrativa válida, o vínculo operacional ainda recusa `lote_fora_da_transicao_qualificada`. `migrador.ValidarTransicao` continua restrito à exceção histórica fixa. O teste exige journal intacto e nenhuma chamada à autoridade de escrita ou ao Compose. Nenhum PostgreSQL ou Engine é aberto.

### Execução local, fora do CI

Requer Linux com `/bin`, `/lib` e, quando usado pela arquitetura, `/lib64` sob `/usr`, Bubblewrap com suporte a `--disable-userns` e namespaces não privilegiados habilitados, `setpriv`, Git em `/usr/bin/git` e um SDK Go 1.26 local já verificado. Execute em Bash, na raiz de um checkout limpo da revisão que contém a fixture, com UID 1000 e sem `sudo`. Ajuste apenas o caminho do SDK:

```bash
SDK_GO=/caminho/para/o/sdk/go
/usr/bin/env -i PATH=/usr/bin:/bin /bin/bash -s -- "$PWD" "$SDK_GO" <<'BASH'
set -euo pipefail
[[ $UID == 1000 && $EUID == 1000 ]] || {
  printf 'O ensaio exige UID 1000, sem sudo.\n' >&2
  exit 2
}
modulo=$(/usr/bin/realpath -e -- "$1/infra/servidor/manutencao")
sdk=$(/usr/bin/realpath -e -- "$2")
[[ -f $modulo/go.mod && $sdk != / && -x $sdk/bin/go ]]
rede=$(/usr/bin/readlink /proc/self/ns/net)
exec /usr/bin/timeout -k 5s 180s /usr/bin/setpriv --no-new-privs \
  /usr/bin/bwrap --unshare-all --unshare-user --disable-userns --cap-drop ALL \
  --die-with-parent --new-session --clearenv \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib \
  --symlink usr/lib64 /lib64 --proc /proc --dev /dev --dir /run \
  --perms 01777 --size 536870912 --tmpfs /tmp \
  --ro-bind "$modulo" /fonte --ro-bind "$sdk" /sdk --remount-ro / \
  --setenv PATH /sdk/bin:/usr/bin:/bin --setenv HOME /tmp --setenv TMPDIR /tmp \
  --setenv GOCACHE /tmp/cache --setenv GOPATH /tmp/gopath \
  --setenv GOTOOLCHAIN local --setenv GOENV off --setenv GOWORK off \
  --setenv GOPROXY off --setenv GOSUMDB off --setenv CGO_ENABLED 0 --setenv GOMAXPROCS 2 \
  --setenv FA_DDL_QA_REDE_HOST "$rede" --chdir /fonte /bin/bash -ec '
    umask 022
    set -o pipefail
    /sdk/bin/go test -buildvcs=false -mod=readonly -count=1 -timeout=30s -v \
      -tags=ddl_primeiro_pai_qa ./internal/atualizacao -run "^TestPrimeiroPaiDDLQA$" | tee /tmp/prova.log
    grep -Eq "^--- PASS: TestPrimeiroPaiDDLQA \\(" /tmp/prova.log
  ' </dev/null
BASH
```

O módulo e o SDK entram somente para leitura. O Git sintético, o journal de teste e o cache Go ficam em `/tmp` descartável. O bloco não monta o Git do checkout, a configuração do usuário nem o socket Docker do host, e não herda credenciais do ambiente nem a rede externa. A fixture exige UID 1000, ausência de privilégios, somente loopback e um namespace de rede distinto da referência `FA_DDL_QA_REDE_HOST`, capturada fora do Bubblewrap. Sem essa referência, ou com perímetro inválido, a execução falha antes de criar os commits sintéticos. Se o Bubblewrap não puder criar o sandbox, não rode a fixture diretamente no host.

O resultado esperado é `PASS` para `TestPrimeiroPaiDDLQA`: a prova confirma o cálculo offline e as recusas sem aplicar SQL, registrar intenção, consumir sequência ou iniciar o app. A tag `ddl_primeiro_pai_qa` é optativa; `go test ./...` não inclui esta fixture, e nenhum workflow a aciona.

### Ordem mínima para qualificar o caso composto

Em `ciclo/elegivel_linux.go`, catálogo e recuperação do backup novo só existem após as respectivas fases. Já `compose/conferirReciboTransicao` verifica o envelope antes do motor. `migracao.Plano.VinculoAtualizacao` incorpora `Aprovacao.BackupSHA256` tanto no vínculo do backup quanto no hash do plano, que também inclui o corte administrativo e o testemunho da recuperação. Trocar só o corte muda o hash do plano, sem mudar o pin do backup. Trocar só o digest sintético da cifra muda ambos os vínculos: os mesmos bytes assinados falham com `ErrVinculo` no plano novo. O documento de teste não declara ensaio concluído e é recusado mesmo no plano antigo com `ErrEnsaio`.

A separação offline não altera as políticas operacionais, inclusive a do leitor independente do catálogo. Só no provisionador descartável: primeiro confirmar a cópia cifrada pelo catálogo e restaurá-la em outro banco; fixar o recibo, a cifra, o testemunho e os pins do cofre a partir dessas observações protegidas; então fornecer apenas esses pins ao emissor independente. O emissor deve observar, em outra pilha, a base, o DDL com autorização já revogada e a troca com o mesmo banco e a mesma linha testemunha. Só depois pode assinar o par para os bytes do plano e para a cópia realmente recuperada. O consumidor deve reconstruir as mesmas expectativas a partir de fontes protegidas, consumir a sequência na intenção única, obter o pin do cofre para essa intenção e reconferir custódia, autoridade e janela antes dos efeitos. Um recibo antecipado, o backup da referência ou outra cópia válida não substitui o backup da tentativa. O lançador e o ciclo estável permanecem sem DDL. Este ensaio não qualifica emissão e consumo entre Engines, nem commit, troca de app ou ativação.

## Preparação sem escrita

`Descobrir` e `Planejar` são funções puras sobre dados injetados pelo chamador em `Entrada`. Nenhuma das duas lê disco, rede ou processo externo, executa Git ou Docker, altera as entradas ou chama `Executar`. A conferência do contrato Compose reutiliza `troca.Preparar` em memória e a classificação do lote reutiliza `lote.Classificar`; o plano guarda apenas os hashes do vínculo, sem os modelos brutos.

`Descobrir` devolve elegibilidade e motivos acumulados em ordem fixa, com códigos estáveis como `digest_invalido`, `alvo_ambiguo`, `lote_checksum_ausente`, `politica_divergente` e `motor_abaixo_do_minimo`. `Planejar` só monta o plano quando a descoberta é elegível; entrada inelegível devolve `ErroPreparacao` e o plano zero, nunca um plano parcial. O plano serializa de forma estável e o hash sai de `Plano.SHA256` sobre `Plano.Serializar`.

A janela é interpretada em `RFC3339Nano` com precisão validada antes do parse: entradas com mais de nove dígitos fracionários recusam com `janela_invalida`, e `JanelaInicio` e `JanelaFim` são serializados em UTC nesse formato, preservando subsegundos distintos no hash. Em `Descobrir`, guardas estruturais independentes de `lote.Classificar` exigem `MigracoesBase.Revisao` igual à revisão servida (`migracoes_base_divergente`), `MigracoesAlvo.Revisao` igual à revisão alvo resolvida (`migracoes_alvo_divergente`), `MigracoesAlvo.PrimeiroPai` igual à revisão servida ou base (`migracoes_primeiro_pai_divergente`, inclusive sem migrações novas), SQL não vazio nas migrações novas (`migracoes_sql_vazio`) e prefixo posterior ao último aplicado da base (`migracoes_prefixo_nao_posterior`). A classe `fora_da_politica_automatica` só segue para o plano assistido com motivos puramente automáticos (`quantidade_de_novas`, `tamanho_sql`, `bytes_sql_fora_do_subconjunto`), sem o motivo genérico duplicado quando `primeiro_pai` ou `prefixo` já recusaram pelas guardas; revisão inválida, inventário inválido e histórico reescrito seguem recusando como antes. Detalhes extras sem migração nova correspondente são agregados em texto único com nomes ordenados, determinístico entre ordens de entrada.

O plano de preparação não contém identificador de backup da tentativa nem aprovação. O backup da tentativa nasce depois da drenagem e fica no estado da tentativa; a aprovação é registro separado vinculado ao hash do plano. A ligação com o fluxo real de backup e com a CLI continua travada até o contrato do PR 04, a cargo do orquestrador.
