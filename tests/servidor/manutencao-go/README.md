<!-- Explica o escopo do ensaio hospedado de emissão e consumo da prova em Go. -->

# Troca selada em dois Engines descartáveis

O job usa `ubuntu-24.04` x64 (VM do GitHub), `actions/checkout` sem persistência de credenciais, Go `1.26.11` sem cache e os pacotes `bubblewrap` e `skopeo`. O runner fornece Docker Engine e CLI em `/usr/bin`. Com permissão `contents: read` e sem secrets ou environment de implantação, o comando é:

```sh
bash tests/servidor/manutencao-go/ensaiar.sh
```

A admissão exige runner hospedado do GitHub Actions, Linux x64, imagem Ubuntu 24.04 e `RUNNER_TEMP` canônico e pertencente ao usuário não root. A [imagem oficial](https://github.com/actions/runner-images/blob/ubuntu24/20261122.23/images/ubuntu/Ubuntu2404-Readme.md) atende Azure e AWS. O lançador exige confirmação de VM pelo `systemd-detect-virt` (`microsoft` ou `amazon`) e recusa contêineres, runners self-hosted, instâncias EC2 sem modelo que confirme virtualização e sondagens inconclusivas. A detecção local é uma barreira adicional e não substitui a seleção do runner hospedado no workflow.

`bash tests/servidor/manutencao-go/ensaiar.sh --verificar-ambiente` executa só a admissão, sem instalar ferramentas, baixar insumos ou criar a área do ensaio. A recusa retorna código 2 com o motivo, sem imprimir os metadados do ambiente. Todos os modos repetem a mesma admissão antes do preparo e mantêm as verificações de namespaces antes de iniciar o Engine privado.

O workflow reserva VMs separadas para o [preparo do socket e a transição SQL](PREPARO-DDL.md). `--preparo-ddl` verifica o vínculo com o ator sem privilégios; `--transicao-ddl` aplica as quatro migrações no banco descartável via Go. `--troca-ddl` acrescenta a troca do app sintético e exige leitura SQL na sua saúde antes do DDL, depois do DDL e após a troca. Nenhum desses casos emite prova de qualificação composta.

O preparo confere o SHA-256 do Compose `5.5.1`, do `psql` 17 e da biblioteca `libpq` distribuídos nos pacotes fixados. O `skopeo` baixa PostgreSQL 17 por digest sem usar o Docker padrão e prepara uma cópia OCI para Linux amd64. Depois do gate do runner, `sudo -n` é usado somente em namespaces descartáveis. O cliente e sua biblioteca ficam numa montagem privada de `/usr/lib`, sem instalação no sistema da VM.

A referência e a adoção têm namespaces de rede, montagem e PID distintos, raízes em tmpfs separados, daemons e sockets próprios, redes internas e bancos inicializados separadamente. Nenhuma porta é publicada. Cada registro de imagens atende por digest só no seu loopback e fecha antes da partida da pilha. A montagem que oculta a raiz da adoção impede que o emissor acesse seu socket, banco ou journal. Uma conexão ao socket padrão sentinela reprova o ensaio.

`runtimecompose.EmitirEmReferencia` mede os pins efetivos na referência e usa o `ExecutorLinux` para trocar somente seu app. As duas assinaturas seguem em um descritor privado para `runtimecompose.Implantar` na adoção. A configuração local do consumidor fornece as chaves públicas, distintas entre si. O teste exige recusa quando a adoção tenta atestar a si própria ou quando uma das assinaturas chega adulterada. Confere ainda que a adoção fica intacta e sem intenção no journal até consumir o pacote válido, que deve encerrar uma única operação.

Em ambas as pilhas, a troca deve mudar o ID do app e a revisão compilada devolvida pela saúde HTTP, preservando a rede, o contêiner do banco, seu instante de partida, a impressão do PostgreSQL, a linha testemunha e o histórico compatível com o Prisma. O app sintético não acessa banco, não migra e não usa dados reais. A autoridade, a continuidade do legado e os inventários Git também são sintéticos. O ensaio não qualifica uso em produção.

A limpeza confere o inventário e remove contêineres e rede por ID e o volume por nome, rótulo e caminho. Sem inventário reconciliado, não usa limpeza genérica: encerra o daemon e o namespace descartável. O job não exporta provas, chaves, journals, inspects, ambientes ou logs dos daemons. O resumo de sucesso só é registrado depois que os testes e a limpeza terminam.

## Dois disparos, duas trocas sucessivas sem DDL

No mesmo runner admitido, use `bash tests/servidor/manutencao-go/ensaiar.sh --trocas-sucessivas`. A matriz `Servidor` usa esse comando em um job separado, sem substituir os casos de troca ou de DDL. Um repositório descartável recebe o `HEAD` por transporte Git local e cria dois commits filhos em sequência. Os três commits mantêm a mesma árvore; a revisão embutida no app sintético muda, produzindo três imagens OCI distintas. O teste lê os primeiros pais nos objetos de commit e os modos, nomes e bytes da árvore de migrações. Os 57 checksums históricos são gravados apenas como testemunho sintético no PostgreSQL. Os SQLs históricos não são executados.

Cada Engine sobe uma única vez. Em cada salto, a referência emite o par de provas fora do namespace da adoção. A fixture chama a mesma entrada `executar` usada pela CLI do supervisor, em processo, por uma ponte compilada apenas na projeção de QA. O primeiro disparo passa `atualizar agendado` e o segundo `atualizar manual` na mesma janela. O supervisor lê e reconfere o perfil, seus pinos físicos e a autoridade sintética sob as travas. O ensaio exige recusa sem autoridade e com cada trava ocupada, sem tráfego de backup ou mudança no journal.

O despacho autorizado carrega a geração assinada, cifra o backup com GPG, confirma e relê a cópia no Dropbox TLS sintético, restaura em PostgreSQL 17 separado e só então consome as provas para trocar o app com Compose real. O receptor usa rede `none`; cada receptor é distinto da origem e do outro receptor. O supervisor acessa o socket de cópia da origem por um bind somente leitura do mesmo inode, sob ancestrais administrativos. A consulta testemunha lê a origem antes do disparo pelo caminho original; a recuperação consulta o receptor e compara com esse retrato, não com o recibo do supervisor.

O segundo salto parte do app instalado pelo primeiro, com ID e instante de partida observados no Engine, sem recriar a base. A mesma trava física, o journal e a âncora são reutilizados. O teste exige dois conjuntos diferentes e três desfechos aplicados por salto, em ordem: backup, recuperação e troca. As sequências assinadas 1 e 2 são registradas na mesma época. Em cada salto, o SHA-256 dos bytes assinados do manifesto de qualificação recebido da referência deve coincidir com o hash registrado na intenção de troca confirmada pelo journal. A prova do primeiro salto não autentica o segundo. Em ambos os Engines, as observações verificam saúde HTTP, app, rede, volume e preservação do PostgreSQL, da linha testemunha e do histórico.

Para rodar apenas a contraprova do hash, sem Engine, PostgreSQL ou rede, compile a projeção de QA na raiz do checkout:

```sh
work=$(mktemp -d)
GOPROXY=off GOSUMDB=off GOTOOLCHAIN=local \
  bash tests/servidor/manutencao-go/compilar-ciclo.sh "$PWD/infra/servidor/manutencao" "$work"
"$work/ensaio" -test.run '^TestVinculoDoManifestoDeQualificacaoNoJournal$' -test.v
```

A contraprova aceita o hash de cada salto e recusa o do outro sem mudar a época ou a sequência consumida.

Para verificar apenas os objetos Git, sem Engine nem PostgreSQL, execute na raiz do checkout:

```sh
repo=$(pwd -P)
cd infra/servidor/manutencao
FA_QA_GIT_REPO="$repo" GOPROXY=off GOSUMDB=off GOTOOLCHAIN=local \
  go test -count=1 -run '^TestGenealogiaGitDaTrocaSucessiva$' -v ./internal/runtimecompose
```

As gerações, seu diagnóstico e a autoridade de exclusão do legado são sintéticos. A fixture não executa o binário instalado nem instala o timer. O binário estável continua sem provedor de escrita. O ensaio não demonstra dois dias agendados, Dropbox real, retenção, corte dos escritores legados, troca com DDL nem autorização de produção.
