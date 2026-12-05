<!-- Define como repetir o corte de escritor em uma instalação exclusivamente sintética. -->

# Prova do corte de escritor

A autoridade de ensaio é um processo separado. Só ela vê a raiz persistente do efeito e do piso do journal como gravável. Legado, executor Go e administrador recebem, cada um em seu namespace, apenas o próprio socket Unix. O legado não enxerga o journal; a autoridade o vê somente para leitura; apenas o executor Go pode gravá-lo pelo motor real de `internal/execucao`. Não há configuração de usuário, agendador ou serviço do host. O broker e seus comandos são de `testdata` e não entram no build normal.

A rodada exige que o legado consiga escrever antes do corte e seja recusado depois, inclusive por um filho com uma conexão anterior à revogação que permaneceu viva após a saída do pai e a liberação da trava. O broker observa a sessão e persiste a revogação; uma pendência legada separada continua bloqueando mesmo após a drenagem. Ambos os escritores disputam o mesmo `flock`, sem trocar seu inode. A trava livre não é aceita como prova de corte.

No controle de interrupção, o motor Go grava e sincroniza uma intenção; a autoridade confere a instalação sintética, os pinos físicos e os bytes do journal, e persiste um único efeito amarrado ao hash da intenção. A rodada mata o motor com `SIGKILL` entre esse efeito e o desfecho, verifica a recusa sem a autoridade disponível e relança os processos. Legado revogado, reaplicação e prova divergente não passam. `Retomar`, sem o aplicador, registra um único desfecho com a prova independente. Depois de a autoridade verificar e fixar o desfecho, o diagnóstico ainda lê um prefixo válido restaurado no mesmo inode, mas a autorização o recusa por divergência com o piso protegido.

Na rodada com PostgreSQL, o provisionador cadastra a revisão, o plano e o escopo antes de iniciar a autoridade. O one-shot usa o despacho real do supervisor e recebe somente seu canal de consulta em um namespace separado. Sob o mesmo `flock`, a autoridade verifica a revogação e a drenagem, os pinos e o piso do journal, antes da intenção e novamente antes do dump. Depois de conferir o desfecho e reler a cifra e o recibo, o papel administrativo sela o novo piso. A rodada reinicia a autoridade com PostgreSQL ainda disponível e repõe o prefixo anterior no mesmo inode: `status` continua lendo o retrato e `backup manual` recusa sem mudar o journal ou os artefatos.

## Repetir

Com Go 1.26, Bubblewrap e Python 3 no Linux, sem root, a partir do módulo:

```bash
bash internal/adocao/ensaiar.sh DIRETORIO_SDK SCRATCH_PRIVADO
bash internal/adocao/ensaiar.sh DIRETORIO_SDK SCRATCH_PRIVADO ROOTFS_QA
```

A terceira opção posicional usa uma projeção mínima de PostgreSQL 17 e GPG, pertencente ao mesmo scratch privado. A origem escuta apenas em socket Unix. O supervisor não recebe a chave privada; o provisionador decifra o dump depois e confere a linha testemunha. Os controles recusam backup com legado ativo, trava ocupada, sessão ainda não drenada, marcador pendente, autoridade ausente ou revisão não cadastrada, sem criar intenção nem conjunto.

A compilação não usa rede. Os logs e códigos de saída ficam em uma pasta nova no scratch. A mesma rodada compila também o binário estável de produção sem a fixture e testa sua recusa de backup manual e agendado mesmo com um perfil protegido sintético válido. O teste dessa recusa roda com UID zero somente no namespace, em `/etc` e `/tmp` descartáveis.

## Limites

- O broker é o único caminho de efeito para o legado simulado. O backup real tem acesso apenas à origem e ao destino descartáveis. O estado externo ao executor não está em um dispositivo independente: restaurar o journal e o estado protegido juntos não é coberto. `fsync`, renomeação e `SIGKILL` não simulam perda física de energia.
- No legado real, cron e a entrada administrativa podem executar como root, o descritor pode passar aos filhos e há efeitos delegados. Uma conta ou processo com acesso direto ao Docker ou credenciais do destino contornaria um broker que só controlasse o lançador. Um SHA de revisão identifica código, mas não comprova revogação, término de subprocessos, quiescência no daemon ou continuidade da instalação. O ensaio não enumera nem desativa esses caminhos reais.
- O piso novo só é publicado após a confirmação administrativa. A rodada não qualifica interrupção do backup real entre intenção e selagem, nem a restauração de um cluster a partir do dump. Não conecta Docker ou serviço externo e não autoriza adoção ou retirada do legado. Para ligar um verificador ao lançador estável, ainda é preciso comprovar independentemente a revogação persistente de todos os caminhos efetivos do legado, a drenagem de processos e requisições delegadas e a continuidade do journal fora da autoridade do executor.
