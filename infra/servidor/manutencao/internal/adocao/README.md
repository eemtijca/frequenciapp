<!-- Define como repetir o corte de escritor em uma instalação exclusivamente sintética. -->

# Prova do corte de escritor

A autoridade de ensaio é um processo separado. Só ela vê a raiz persistente do efeito e do piso do journal como gravável. Legado, executor Go e administrador recebem, cada um em seu namespace, apenas o próprio socket Unix. O legado não enxerga o journal; a autoridade o vê somente para leitura; apenas o executor Go pode gravá-lo pelo motor real de `internal/execucao`. Não há configuração de usuário, agendador ou serviço do host. O broker e seus comandos são de `testdata` e não entram no build normal.

A rodada exige que o legado consiga escrever antes do corte e seja recusado depois, inclusive por um filho com uma conexão anterior à revogação que permaneceu viva após a saída do pai e a liberação da trava. O broker observa a sessão e persiste a revogação; uma pendência legada separada continua bloqueando mesmo após a drenagem. Ambos os escritores disputam o mesmo `flock`, sem trocar seu inode. A trava livre não é aceita como prova de corte.

No controle de interrupção, o motor Go grava e sincroniza uma intenção; a autoridade confere a instalação sintética, os pinos físicos e os bytes do journal, e persiste um único efeito amarrado ao hash da intenção. A rodada mata o motor com `SIGKILL` entre esse efeito e o desfecho, verifica a recusa sem a autoridade disponível e relança os processos. Legado revogado, reaplicação e prova divergente não passam. `Retomar`, sem o aplicador, registra um único desfecho com a prova independente. Depois de a autoridade verificar e fixar o desfecho, o diagnóstico ainda lê um prefixo válido restaurado no mesmo inode, mas a autorização o recusa por divergência com o piso protegido.

Na rodada com PostgreSQL, o provisionador cadastra os hashes do manifesto selecionado, do perfil, dos pinos e do plano de backup agendado antes de iniciar a autoridade. O one-shot usa o despacho real do supervisor. Recebe o canal Unix de consulta e a chave pública de corte, distinta da chave de releases, mas não recebe o cadastro, a chave privada ou o piso. O guardião só assina quando o vínculo exato coincide com o cadastro e suas observações independentes confirmam o corte sintético, a contenção na trava física, a origem, o armazenamento e a continuidade do journal. A assinatura Ed25519 vincula o desafio fresco de cada chamada à decisão positiva para `backup agendado`, inclusive na consulta após a intenção e antes do dump. O canal não publica configuração, não sela o piso e não admite outra operação.

Depois de conferir o desfecho e reler a cifra e o recibo, o papel administrativo sela o novo piso. A rodada reinicia a autoridade com PostgreSQL ainda disponível e confirma que um segundo disparo no mesmo dia não escreve. Em seguida, repõe o prefixo anterior no mesmo inode: `status` continua lendo o retrato e `backup agendado` recusa sem mudar o journal ou os artefatos. Uma geração alternativa assinada e diagnosticada também é recusada por não constar no cadastro.

## Vínculo final V1 e identidade do par

O candidato usa somente o domínio final `frequenciapp/corte/backup-agendado/final/v1`, sem fallback para o V1 experimental ou para o rascunho V2. O vínculo carrega `versao: 1` explícita. A consulta leva `versao: 1`, alvo, `geracaoSha256`, `perfilSha256`, `pinosSha256`, `composicaoSha256`, `pinosComposicaoSha256`, `destinosSha256`, `catalogoSha256`, `planoSha256` e um desafio novo de 32 bytes. A resposta é a assinatura Ed25519 do vínculo e do desafio daquela chamada.

Antes de escrever a consulta, o cliente obtém o descritor conectado e confere `SO_PEERCRED` contra o UID/GID dedicados cadastrados no verificador. Socket existente, inode pinado, resposta ecoada ou assinatura antiga não substituem essa conferência. O cadastro e a chave privada continuam no guardião; o executor candidato recebe somente socket, chave pública, UID e GID.

## Repetir

Com Go 1.26, Bubblewrap e Python 3.11 ou superior no Linux, sem root, a partir do módulo:

```bash
bash internal/adocao/ensaiar.sh DIRETORIO_SDK SCRATCH_PRIVADO
bash internal/adocao/ensaiar.sh DIRETORIO_SDK SCRATCH_PRIVADO ROOTFS_QA
bash internal/adocao/ensaiar.sh DIRETORIO_SDK SCRATCH_PRIVADO --expurgo
```

A terceira opção posicional usa uma projeção mínima de PostgreSQL 17 e GPG, pertencente ao mesmo scratch privado. A origem escuta apenas em socket Unix. O supervisor não recebe a chave privada; o provisionador decifra o dump depois e confere a linha testemunha. Os controles recusam backup com legado ativo, trava ocupada, sessão ainda não drenada, marcador pendente, autoridade ausente ou revisão não cadastrada, sem criar intenção nem conjunto.

A compilação não usa rede. Os logs e códigos de saída ficam em uma pasta nova no scratch. A mesma rodada compila também o binário estável de produção sem a fixture e testa sua recusa de backup manual e agendado mesmo com um perfil protegido sintético válido. O teste dessa recusa roda com UID zero somente no namespace, em `/etc` e `/tmp` descartáveis.

## Prova do guardião de expurgo

A opção `--expurgo` usa o corte sintético acima sem PostgreSQL. O legado demonstrou uma escrita antes do corte. O processo Go é recusado com a trava ocupada, com o filho legado ainda conectado mesmo após a liberação da trava e com o marcador ainda pendente após a drenagem. A rodada também recusa o expurgo sem o guardião e sem o registro de adoção, além de um prefixo válido do journal Go recomposto no mesmo inode abaixo do piso protegido.

O guardião só lê o backup e o journal. O executor não vê o registro protegido nem os canais administrativos e não pode alterar as referências. O provisionador cadastra o alvo, o inventário, o conjunto esperado e suas identidades físicas; lê o identificador da montagem do executor em `mountinfo`, antes de liberar a primeira consulta. O guardião calcula o digest esperado sem receber o plano e lê a intenção exata no journal.

Somente `--expurgo` exige `pidfs` e `SO_PEERPIDFD`. Provisionador e broker verificam `PID_FS_MAGIC` por `fstatfs` antes de aceitar a identidade do descritor. O guardião compara dispositivo e inode do pidfd vivo do par Unix com os do processo cadastrado. A presença da opção de socket, por si só, não basta. A descrição de arquivo recebida por `SCM_RIGHTS` também precisa corresponder à trava adotada e apresentar `flock` exclusivo no `fdinfo` do kernel. O guardião não adquire a trava e fecha a cópia antes de responder. Na mesma decisão confere a manutenção, o corte do outro escritor e a permissão de expurgo. A etapa e o membro vêm da sequência cadastrada, confrontada com o estado observado antes de cada escrita.

O observacao e o broker abrem diretórios por descritor, sem seguir links. A leitura do journal Go fixa a raiz adotada e cada registro regular, limita a enumeração e os bytes e confere a estabilidade das entradas lidas. O validador canônico examina uma cópia temporária na área privada do broker; piso, intenção e desfecho vêm dos mesmos bytes capturados, sem reabrir a origem por nome. Os controles usam só canários descartáveis para testar a recusa de symlinks e FIFO. O guardião recusa entradas extras nos recibos, pins e journal legado.

No sucesso, só o conjunto escolhido de cinco membros é removido. O piso, o pin, o backup vigente, outro candidato e o arquivo alheio preservam bytes e inodes. Os controles recusam plano, escopo, etapa, membro e intenção divergentes. A suspensão antes da intenção não deixa registro; após a primeira exclusão preserva a quarentena parcial. A suspensão antes do desfecho mantém a intenção pendente mesmo com os membros ausentes, e uma nova chamada não repete o expurgo.

O cadastro é de uma única tentativa por processo; não há retomada, selagem automática do novo piso ou integração à CLI ou ao timer. Os artefatos são bytes sintéticos, não backups recuperáveis. A prova depende dos atores fixos: o executor não delega seu socket nem compartilha a descrição do flock com outros solicitantes. A separação de processos não protege contra um administrador do host e não demonstra atomicidade entre a resposta e a escrita.

## Limites

- O broker é o único caminho de efeito para o legado simulado. O backup real tem acesso apenas à origem e ao destino descartáveis. O broker de backup verifica contenção no inode adotado, não identidade do detentor do `flock` por descritor ou pidfd; a posse pelo supervisor vem do próprio motor Go de execução. O estado externo ao executor não está em um dispositivo independente: restaurar o journal e o estado protegido juntos não é coberto. `fsync`, renomeação e `SIGKILL` não simulam perda física de energia.
- No legado real, cron e a entrada administrativa podem executar como root, o descritor pode passar aos filhos e há efeitos delegados. Uma conta ou processo com acesso direto ao Docker ou credenciais do destino contornaria um broker que só controlasse o lançador. Um SHA de revisão identifica código, mas não comprova revogação, término de subprocessos, quiescência no daemon ou continuidade da instalação. O ensaio não enumera nem desativa esses caminhos reais.
- O piso novo só é publicado após a confirmação administrativa. A rodada não qualifica interrupção do backup real entre intenção e selagem, nem a restauração de um cluster a partir do dump. Não conecta Docker ou serviço externo e não autoriza adoção ou retirada do legado. Para ligar um verificador ao lançador estável, ainda é preciso comprovar independentemente a revogação persistente de todos os caminhos efetivos do legado, a drenagem de processos e requisições delegadas e a continuidade do journal fora da autoridade do executor.
