<!-- Explica o escopo do ensaio hospedado de emissão e consumo da prova em Go. -->

# Troca selada em dois Engines descartáveis

O job usa `ubuntu-24.04` x64 (VM do GitHub), `actions/checkout` sem persistência de credenciais, Go `1.26.11` sem cache e os pacotes `bubblewrap` e `skopeo`. O runner fornece Docker Engine e CLI em `/usr/bin`. Com permissão `contents: read` e sem secrets ou environment de implantação, o comando é:

```sh
bash tests/servidor/manutencao-go/ensaiar.sh
```

A admissão exige runner hospedado do GitHub Actions, Linux x64, imagem Ubuntu 24.04 e `RUNNER_TEMP` canônico e pertencente ao usuário não root. A [imagem oficial](https://github.com/actions/runner-images/blob/ubuntu24/20261122.23/images/ubuntu/Ubuntu2404-Readme.md) atende Azure e AWS. O lançador exige confirmação de VM pelo `systemd-detect-virt` (`microsoft` ou `amazon`) e recusa contêineres, runners self-hosted, instâncias EC2 sem modelo que confirme virtualização e sondagens inconclusivas. A detecção local é uma barreira adicional e não substitui a seleção do runner hospedado no workflow.

`bash tests/servidor/manutencao-go/ensaiar.sh --verificar-ambiente` executa só a admissão, sem instalar ferramentas, baixar insumos ou criar a área do ensaio. A recusa retorna código 2 com o motivo, sem imprimir os metadados do ambiente. Os quatro modos de ensaio repetem a mesma admissão antes do preparo e mantêm as verificações de namespaces antes de iniciar o Engine privado.

O workflow reserva VMs separadas para o [preparo do socket e a transição SQL](PREPARO-DDL.md). `--preparo-ddl` verifica o vínculo com o ator sem privilégios; `--transicao-ddl` aplica as quatro migrações no banco descartável via Go. `--troca-ddl` acrescenta a troca do app sintético e exige leitura SQL na sua saúde antes do DDL, depois do DDL e após a troca. Nenhum desses casos emite prova de qualificação composta.

O preparo confere o SHA-256 do Compose `5.5.1`, do `psql` 17 e da biblioteca `libpq` distribuídos nos pacotes fixados. O `skopeo` baixa PostgreSQL 17 por digest sem usar o Docker padrão e prepara uma cópia OCI para Linux amd64. Depois do gate do runner, `sudo -n` é usado somente em namespaces descartáveis. O cliente e sua biblioteca ficam numa montagem privada de `/usr/lib`, sem instalação no sistema da VM.

A referência e a adoção têm namespaces de rede, montagem e PID distintos, raízes em tmpfs separados, daemons e sockets próprios, redes internas e bancos inicializados separadamente. Nenhuma porta é publicada. Cada registro de imagens atende por digest só no seu loopback e fecha antes da partida da pilha. A montagem que oculta a raiz da adoção impede que o emissor acesse seu socket, banco ou journal. Uma conexão ao socket padrão sentinela reprova o ensaio.

`runtimecompose.EmitirEmReferencia` mede os pins efetivos na referência e usa o `ExecutorLinux` para trocar somente seu app. As duas assinaturas seguem em um descritor privado para `runtimecompose.Implantar` na adoção. A configuração local do consumidor fornece as chaves públicas, distintas entre si. O teste exige recusa quando a adoção tenta atestar a si própria ou quando uma das assinaturas chega adulterada. Confere ainda que a adoção fica intacta e sem intenção no journal até consumir o pacote válido, que deve encerrar uma única operação.

Em ambas as pilhas, a troca deve mudar o ID do app e a revisão compilada devolvida pela saúde HTTP, preservando a rede, o contêiner do banco, seu instante de partida, a impressão do PostgreSQL, a linha testemunha e o histórico compatível com o Prisma. O app sintético não acessa banco, não migra e não usa dados reais. A autoridade, a continuidade do legado e os inventários Git também são sintéticos. O ensaio não qualifica uso em produção.

A limpeza confere o inventário e remove contêineres e rede por ID e o volume por nome, rótulo e caminho. Sem inventário reconciliado, não usa limpeza genérica: encerra o daemon e o namespace descartável. O job não exporta provas, chaves, journals, inspects, ambientes ou logs dos daemons. O resumo de sucesso só é registrado depois que os testes e a limpeza terminam.
