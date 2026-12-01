<!-- Documenta o preparo offline e as fronteiras para o ensaio hospedado de DDL aditivo. -->

# Fixture de DDL aditivo por primeiro pai

Este preparo não inicia Engine, Compose, PostgreSQL ou CI. Executar em sandbox sem rede, sem socket Docker nem configuração operacional, com Git e o SDK Go 1.26.11 já verificado no `PATH`:

```sh
work=$(mktemp -d)
bash tests/servidor/manutencao-go/preparar-primeiro-pai.sh "$work"
"$work/ensaio" -test.list 'PrimeiroPai'
FA_QA_PRIMEIRO_PAI="$work" "$work/ensaio" \
  -test.run '^(TestGenealogiaDDLPrimeiroPai|TestDDLPrimeiroPai[A-Za-z]+)$' -test.v
```

O repositório `primeiro-pai.git` é privado e não tem remoto. Contém uma migração histórica sintética, um filho direto que acrescenta uma coluna anulável, um descendente mais distante com a mesma árvore completa e um filho direto com DDL fora da política. O teste lê os cabeçalhos dos commits, os modos, os nomes e os bytes dos blobs. Os dois apps vêm dos objetos Git e recebem as revisões correspondentes. O cenário não usa a exceção do histórico real de 53 a 57 migrações.

A fronteira da referência reutiliza o processo irmão com namespaces distintos e raiz da adoção ocultada. O pedido leva pins físicos, plano e chaves efêmeras exclusivas dos dois papéis de assinatura. Não leva credenciais da adoção, modelos com ambiente, journal ou bytes do backup. A resposta fica em um descritor sem nome, fechado para filhos da referência. Só é aceita após o processo encerrar com sucesso e devolver os dois envelopes completos; o resumo não imprime provas nem insumos privados. Fora do perímetro, `FA_QA_ENGINE=1` por si só não admite o caso.

Os observadores separam três fases: app e histórico da base; o mesmo app com o histórico acrescido e sem marcador; app novo com o mesmo banco e a mesma testemunha. A comparação física exige conservar rede, volume, socket e partida do banco. Para a recuperação, o retrato da origem deve ser medido antes de restaurar; a leitura independente do receptor exige o histórico-base, a mesma linha com seu ID e a ausência da coluna nova. A checagem separa referência, origem e receptor por cluster, armazenamento e socket.

No app deste ensaio, `/api/saude` devolve somente `ok`, `commit` e `versao`. A disponibilidade ainda exige uma consulta PostgreSQL bem-sucedida; sem ela, responde 503. O relatório SQL da fixture fica em `/api/qa/postgres`, na rede privada. O modo histórico mantém a resposta de saúde anterior.

## Ligação no ensaio hospedado

A entrada interna `ciclomanutencao.ExecutarComposto` mantém a seleção diagnosticada durante a rodada e usa o mesmo inode operacional em todas as fases. Reconfere os dois desfechos da rodada antes e depois de pedir emissão e na entrada do motor de atualização. O plano emitido recebe o digest da cifra recém-confirmada, o testemunho da restauração e os pins de ambiente e custódia. A resposta do processo irmão não fornece chaves públicas nem expectativas. O consumidor aditivo verifica as duas assinaturas, a época, a sequência e o digest dos bytes assinados do manifesto, sem recorrer à política histórica, à troca exclusiva ou à CLI normal.

O preparo da referência liga o plano recebido à genealogia lida separadamente do Git e exige que a aprovação e a cifra da referência sejam próprias. O canal privado fixa o digest do manifesto antes de entregar o pacote ao consumidor. Use `TestDDLPrimeiroPaiMontarEmissao` para conferir a fiação sem Engine e `TestDDLPrimeiroPaiPapeis` para verificar a guarda ambiental, em namespaces offline com `FA_DDL_QA_REDE_HOST` fixada pelo lançador externo. A sonda usa apenas um socket sintético: UID 0 deve ser recusado, mesmo com pin físico válido; UID 1000 deve alcançar a admissão ambiental sem iniciar cliente PostgreSQL.

O adaptador da adoção projeta o socket PostgreSQL autenticado em `/tmp/pg-socket/.s.PGSQL.5432` pelo descritor fixado no supervisor. O quadro da referência e o consumidor usam esse nome, com o mesmo UID, dispositivo e inode observados na origem. Só o supervisor confirma o PID do postmaster no namespace que o conhece; a referência não recebe o descritor, a montagem ou o cofre da adoção.

Na referência, a raiz administrativa do marcador tem modo `0700` e não é montada no ator. O aplicador recebe apenas o arquivo regular fixado, em uma montagem somente leitura dentro de um diretório privado do UID 1000. A guarda recusa o inode sem link mesmo se a montagem ainda permitir ler seus bytes. A observação não recebe essa montagem. Para exercitar a projeção sem Engine ou SQL, execute `TestDDLPrimeiroPaiProjecaoMarcador` no binário de teste com `FA_QA_PROJECAO_MARCADOR=1`, UID/GID 1000 e `TMPDIR` privado; essa sonda lança seu próprio Bubblewrap e não exige namespaces aninhados.

Antes de publicar o marcador, o supervisor registra e sincroniza uma intenção única na raiz administrativa. O registro vincula o plano Compose, o lote e a identidade física e SQL da referência, a testemunha e o recibo da cifra própria. O quadro do aplicador acrescenta apenas o SHA-256 desse registro à aprovação e aos pins que já transportava. A observação não recebe esse digest nem o marcador. O supervisor reconfere a intenção após recolher o aplicador e revogar o marcador, e exige sua continuidade e as observações independentes de DDL e da troca antes de retornar envelopes. A sonda `TestDDLPrimeiroPaiVinculoMarcador`, selecionada com `FA_QA_INTENCAO_REFERENCIA=1` nas mesmas condições da sonda de marcador, usa socket Unix sintético e cliente inexistente: o caso exato alcança apenas o limite de abertura da sessão; divergências de autorização são recusadas antes dele.

O processo de adoção usa UID e GID 1000, sem grupos suplementares ou capacidades, em namespaces separados. O cofre entra somente para leitura. O canal Unix privado identifica as mensagens pelo UID, GID e PID do remetente. Não transporta comandos, bytes do modelo, caminhos extras ou descritores fornecidos pelo ator. A fixação e a partida exigem a intenção pendente, o consumo e o mesmo inode de trava vinculado ao ator. Para partir, o supervisor ainda exige a conferência independente de DDL, revogação do marcador e custódia. Só então reaproveita a receita selada fixada em memória, no Engine descartável. Uma resposta perdida não autoriza reenvio nem prova ausência de efeito.

O guardião autentica a admissão (`A`) e cadastra o provisionador pelo PID, UID e GID observados pelo kernel, além da filiação e dos namespaces. Antes de iniciar o ator, esse supervisor entrega ao guardião uma abertura independente da trava (`T`). O guardião fixa o inode dessa abertura. Depois, o supervisor duplica pelo pidfd a descrição já travada e o guardião só confirma a posse (`P`) quando o par, o inode e o `FLOCK` exclusivo correspondem. Uma segunda abertura sem o flock não serve. O provisionador também autentica o remetente das confirmações do guardião.

`TestDDLPrimeiroPaiRetencaoExterna` disputa o flock real após a saída do provisionador, enquanto um processo sintético que representa o recurso ainda está vivo. O teste inclui erros do ator e do broker e encerramento abrupto do provisionador. `FA_QA_DRENAGEM_ATOR=1` seleciona também `TestDDLPrimeiroPaiDrenarPartida`, que exercita a drenagem do cliente aceito. Essas sondas não executam Engine nem SQL.

## Sonda isolada de contato

No workflow `Servidor`, a entrada manual `primeiro-pai-contato=true` seleciona apenas o job de contato. Se as duas entradas forem verdadeiras, somente o contato roda. O lançador `ensaiar.sh --contato-primeiro-pai-ddl` compila a suíte Go comum e executa `TestContatoCgroupPrimeiroPai` pelo mesmo guardião. O job instala somente Bubblewrap se estiver ausente, sem preparar Docker, Compose ou PostgreSQL. Após a admissão `A`, a sonda verifica a partida do ator e o primeiro ACK autenticado, sem transferir a trava. O job exige o `PASS` nominal da sonda e a saída bem-sucedida do guardião após provar a drenagem e recolher a subárvore pinada. Uma recusa não autoriza limpeza alternativa nem qualifica o ciclo DDL.

## Sonda offline da origem da cópia

Da raiz do checkout, em Linux com UID/GID 1000, Python 3.11 ou superior, Bash, `/usr/bin/bwrap` com `--disable-userns` e namespaces de usuário disponíveis sem `sudo`, execute com o SDK Go 1.26.11 local verificado e um diretório de trabalho privado, absoluto, sem links e com modo `0700`:

```sh
python3 -I tests/servidor/manutencao-go/ensaiar-origem.py "$SDK_GO" "$SCRATCH_PRIVADO"
```

O lançador compila pela receita `compilar-ciclo.sh`, offline, e cria e recolhe a própria massa em um subdiretório temporário. Não usa dados da instalação, credenciais, Engine, Compose ou PostgreSQL. Exige código zero e `PASS` nominal de cada sonda positiva; um teste pulado ou ausente não conta. São recortes distintos:

- Em tmpfs privado, a guarda composta e `AmbienteSHA256` aceitam a origem do coordenador e o leitor real confere recibo, sidecar e cifra sintética. A guarda recusa o prefixo antigo, o modo não privado e um arquivo regular no lugar do socket.
- Em scratch descartável, os binds da fixture expõem o mesmo inode ao ator e ao custodiante. Só a origem nova permite criar o canário. Os outros acessos devolvem `EROFS`. Antes da escrita, o filho confere os namespaces, a raiz somente leitura, a ausência de capacidades, UID/GID, dispositivo, inode, modo e marca da origem. O lançador exige recusa nominal para pin divergente e para a tentativa de recriar o canário e compara o retrato da origem antes e depois.
- Em tmpfs privado, a ação `fixar` do custodiante recebe a raiz de cópias somente leitura, seleciona o conjunto vinculado e publica seu pin com os três membros íntegros. Com base inválida ou origem gravável, a ação deve recusar sem escrever no cofre.

Os recortes não demonstram a topologia tmpfs completa do runner hospedado nem uma troca de UID em execução.

## Rodada hospedada opt-in

**O ciclo é opt-in.** No workflow `Servidor`, a entrada manual `primeiro-pai-ddl=true` seleciona apenas o job `Ciclo com DDL de primeiro pai em Compose descartável` quando `primeiro-pai-contato` está desativado. A matriz comum e os demais jobs conservam os gatilhos usuais. Antes de preparar os insumos, o job chama `ensaiar.sh --preflight-primeiro-pai-ddl`. A sonda usa o mesmo lançador e as mesmas verificações de admissão e recolhimento, sem Docker, Compose ou PostgreSQL. Somente se a sonda passar o job prepara os insumos e chama `ensaiar.sh --primeiro-pai-ddl`. A pré-checagem do Bash e o guardião privilegiado usam a mesma admissão Go: metadados do runner Ubuntu 24.04 Linux x64, sondagem conclusiva de ausência de contêiner, hipervisor reconhecido e fabricante e modelo compatíveis. Um modelo EC2 genérico, ausente ou bare metal não serve. Essa checagem de ambiente não é uma atestação remota da VM.

O provisionamento em avaliação cria uma subárvore nova na hierarquia cgroup v2 global, sem reconfigurar outros grupos. A entrada usa `clone3` com `CLONE_INTO_CGROUP` antes de executar e monta uma visão cgroup v2 com raiz no próprio perímetro. A admissão depende de cgroup v2, delegação de `cpu`, `memory` e `pids`, colocação atômica e montagem privada, antes de qualquer Engine.

O processo da rodada apresenta o descritor da raiz montada num canal Unix privado. O guardião compara dispositivo e inode com a raiz que criou, autentica o PID pelas credenciais do kernel e confere a ancestralidade e o namespace. Mantém os descritores de todos os subgrupos fixos. O init da adoção e o daemon da referência entram antes da execução em folhas distintas, e cada daemon fixa `cgroupfs` v2 e um pai próprio para contêineres. O receptor usa o mesmo Engine da adoção e conserva as guardas de identidade próprias do banco. Os Engines não herdam a ponta de retenção nem um descritor da hierarquia externa.

A sonda de contato, o preflight e o ciclo desmontam a árvore herdada de `/run` apenas no namespace de montagem privado da rodada, antes de criar o tmpfs próprio. Sobrepor o tmpfs não basta: o descritor abre o topo, mas `mountinfo` ainda lista a montagem oculta. O guardião continua exigindo uma única montagem em `/run` e recusando aliases protegidos. A sonda offline `TestDDLPrimeiroPaiPinMontagensProc`, com `FA_QA_PIN_MONTAGENS=1` e `/run/fa-go` criado no tmpfs do topo, aceita um `/run` único e deve falhar em `semMontagens` com dois tmpfs empilhados em `/run` no Bubblewrap privado. A sonda não executa o provisionamento hospedado.

Se a admissão for recusada antes de qualquer tentativa de enviar `A`, nenhum efeito da rodada foi autorizado. O guardião informa a condição que falhou e só recolhe a subárvore pinada com cgroups vazios e montagens externas idênticas às anteriores ao lançamento. Se essa ausência não for comprovada, o job falha sem recolhimento seletivo. Depois de tentar enviar `A`, a prova de drenagem integral continua obrigatória.

O guardião recusa devolução antecipada (`L`). O pedido autenticado `C` só admite o terminal depois de verificar as cargas vazias e a composição exata do controle. O ACK de `C` não libera a trava. A posse começa antes do ACK de `P` e permanece se esse ACK falhar, se o provisionador sair ou se o guardião receber SIGINT, SIGTERM ou SIGHUP. O guardião só fecha a descrição após a prova externa positiva do perímetro inteiro, com a árvore original fixada, `populated 0`, `cgroup.procs` vazio, sem subgrupos extras ou em recolhimento e sem montagens residuais. Não usa `cgroup.kill`, não reaplica e não descarta seletivamente em resultado incerto. A posse não sobrevive a SIGKILL do guardião nem ao descarte da VM.

As sondas offline exercitam a admissão e as observações sintéticas do kernel. `TestDDLPrimeiroPaiSemDevolucaoAntecipada` e `TestDDLPrimeiroPaiGuardiaoConservaFlockAoSinal` usam seqpacket, processos benignos e a disputa real do flock por outra abertura. O teste anterior `TestDDLPrimeiroPaiLiberacaoCgroup` mantém apenas a cobertura do adaptador sintético de devolução, não do guardião hospedado. As sondas não montam nem escrevem cgroups e não qualificam o runner, o Engine, o Compose ou o PostgreSQL.

O ator chama `ciclomanutencao.ExecutarComposto`. A origem e o receptor têm sockets, volumes e clusters distintos. A rodada gera a cópia com GPG e usa o adaptador Dropbox com servidor TLS sintético. O supervisor lê a testemunha antes da cópia e a confere no receptor. A referência fica em outro namespace e emite as provas após observar a transição em seu próprio Engine. O ator não recebe o Engine, a rede do app ou as chaves privadas de qualificação. Para admitir a partida, o supervisor relê o catálogo, a custódia, o marcador revogado e a intenção vinculada ao manifesto recebido.

O Engine da adoção tem um PID 1 e um namespace de montagem dedicados. O provisionador registra o PID 1 na criação e traduz o PID do dockerd cadastrado pelo init com `NS_GET_PID_FROM_PIDNS` antes de conferir o peer Unix. Se a tradução não estiver disponível, o init não recebe autorização para iniciar o daemon. O postmaster usa a mesma tradução antes da conferência de seu socket. A referência permanece em seu próprio perímetro, com um Engine distinto. A rede usada na leitura de saúde é a rede privada externa da fixture, sem ligação com a VM. O lançador monta um tmpfs limitado em `/tmp` após comprovar o namespace de montagem privado, de modo que o alias do leitor de catálogo não grave no `/tmp` da VM mesmo se a sessão for interrompida. O `TMPDIR` isolado não substitui essa montagem, pois o leitor usa o caminho absoluto.

O supervisor fixa a operação e o digest na admissão da partida e retém a descrição exata do flock. A observação independente do app alvo fixa seu ID e confirma o banco e a rede preservados. O provisionador inventaria todos os contêineres, redes e volumes, inclusive o receptor, e recusa extras, órfãos, políticas de reinício e divergência física. Não usa filtros de projeto para a releitura final.

O finalizador só chama o custodiante após recolher o PID 1 dedicado e receber `C`. O custodiante recebe outra referência à descrição original de flock, em montagem somente leitura. Confere o inode e o registro de flock exclusivo em `fdinfo` antes da leitura canônica e novamente antes de aceitar o terminal. Não abre uma nova descrição para travar nem chama `LOCK_UN`. O guardião conserva sua referência até provar a drenagem do controle. Só o custodiante publica o recibo. Sem recibo compatível não há descarte seletivo do armazenamento; journal, trava, cópias e cofre ficam fora dele.

A prova offline de recibo pode usar `internal/custodiadigital/ensaiar.py` com o diretório privado que contém o binário `ator` e, como segundo argumento, o `ensaio` preparado acima. O custodiante real deve recusar outra abertura do mesmo inode e um plano divergente, publicar com a descrição exata e reler o mesmo recibo sem nova escrita. Outra abertura continua sem conseguir o flock após a publicação.

Em resultado incerto não há reaplicação, reconciliação nem limpeza alternativa. Se a quiescência não for demonstrada, não se libera a descrição retida; quando a quiescência for comprovada mas o terminal falhar, não se descarta seletivamente o armazenamento. A fixture não autoriza nova rodada nessa raiz. O descarte integral do sandbox externo encerra os tmpfs e os processos remanescentes; não há exportação automática dessas evidências. A compilação e as sondas offline não qualificam Compose, PostgreSQL, cgroupfs ou o encerramento do daemon e de seus trabalhadores no runner hospedado.
