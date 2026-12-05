<!-- Documenta o contrato e o ensaio de processos para custódia do backup. -->

# Custódia de backup vinculada à intenção

O custodiante mantém uma cópia em novos inodes, em uma raiz que só ele pode gravar. O executor de ensaio recebe um bind somente leitura dessa raiz e um bind gravável separado para a origem. O kernel impede que o executor modifique, remova ou substitua a cópia e seus registros. O `flock` serializa chamadas locais enquanto a cópia ou os registros são lidos e gravados; não substitui a separação física de acesso.

## Interface

- `Abrir` abre uma raiz Linux provisionada, sem criá-la. A raiz e os ancestrais devem estar sob controle do custodiante. O lançador deve impedir acessos alternativos de escrita, descritores herdados, mounts filhos graváveis e remontagem pelo executor.
- `Fixar(origem, Vinculo)` copia o dump, seu sidecar, o ambiente cifrado e seu sidecar quando presentes, e o recibo. Exige nomes, tamanhos e SHA-256 exatos. Recebe da autoridade o hash da instalação e da intenção durável, o hash do recibo e o manifesto do produtor já autenticado, com destino e escopo verificados. Não deriva confiança do armazenamento que será conferido.
- `Consultar(Vinculo)` relê todo o conjunto sob a trava e distingue o pin íntegro em aberto de um desfecho registrado. A ausência, alteração ou divergência bloqueia a consulta. A operação não altera nomes nem bytes, mas sincroniza o diretório antes de devolver um registro que pode ter sido publicado por um processo interrompido.
- `AbrirLeitura` exige um mount somente leitura. `ComPinAberto` confere a raiz, o slot, os registros e os membros, rejeita pin encerrado e segura a trava durante o uso, permitindo repetir a leitura imediatamente antes do `COMMIT`. Não oferece mutação. A projeção não comprova sozinha a ausência de aliases graváveis: isso cabe ao lançador.
- `ConfirmarTerminal` é a confirmação pós-publicação pelo custodiante separado. Relê somente o `aplicado` de uma atualização composta no journal protegido. Usa o leitor provisionado fora do pedido e exige a operação, o plano e o SHA-256 da intenção exata, além do alvo, do recibo, do nome base e do hash do dump no vínculo da cópia. Não recebe o veredito nem a prova do executor.
- O `conclusao.json` v2 registra a operação, o plano e os hashes da intenção, do desfecho exato do journal e de sua prova. Uma nova chamada relê journal, pin e membros, confirma a durabilidade e devolve o mesmo recibo sem regravar. Divergência ou resíduo do formato anterior bloqueia. O formato v1 de `Concluir` pertence ao ensaio anterior; não é autenticado por esta leitura e nunca satisfaz nem pode ser promovido por `ConfirmarTerminal`.

A ordem das travas é operacional, raiz do cofre e slot exclusivo. O recibo v2 usa inode anônimo (`O_TMPFILE`) sincronizado e publicado por link exclusivo via `/proc/self/fd`, depois sincroniza o diretório. Um volume sem suporte a essa publicação falha sem fallback. Não há transação entre os dois armazenamentos: pode existir desfecho no journal sem recibo no cofre. O backup, os sidecars, o recibo original e a fixação permanecem no mesmo lugar, mesmo após confirmação. Nenhum estado concede expurgo; o lançador estável não chama a confirmação.

A criação do slot é exclusiva e sincronizada antes da transferência. Arquivos e diretório são sincronizados e os hashes são relidos antes de publicar o pin. Um registro é publicado por link exclusivo, sem sobrescrita, depois de sincronizar seus bytes. A publicação só retorna sucesso depois de sincronizar o diretório. Resíduos inválidos ou incompletos não são reparados, reutilizados ou removidos automaticamente.

## Repetir em Linux, sem root

Com Go 1.26, Bubblewrap e Python 3, a partir do módulo:

```bash
bash internal/custodiadigital/ensaiar.sh DIRETORIO_SDK SCRATCH_PRIVADO
```

A compilação não usa rede. O ator de `testdata` não é compilado na entrada operacional. O ensaio usa processos separados e arquivo local persistente fora de seus namespaces. Interrompe custodiante e executor com `SIGKILL`, reabre o pin com processos novos, exige recusas do kernel no mount protegido mesmo com origem gravável e verifica bytes e inodes. Com um journal sintético, repete a confirmação v2 após perder a resposta do custodiante e compara os inodes e bytes da cópia e do recibo. Os logs e códigos de saída ficam em uma pasta nova no scratch.

## Limites

O ensaio comprova persistência após perda de processo e a proteção do mount sintético, não independência do host ou disco, perda de energia, tolerância a rollback do cofre ou proteção contra o administrador do armazenamento. Os dados são bytes opacos de ensaio: não há PostgreSQL, cifra ou restauração nesta rodada, nem Dropbox. A adoção exigiria autoridade separada para emissão e desfecho, destino e origem autorizados, e prova de que nenhum executor ou escritor legado pode alcançar os inodes custodiados por outro caminho. O ensaio combinado, com cópia cifrada recuperável e validação transacional em PostgreSQL, está descrito em [migração operacional](../migracaooperacional/README.md). Nada nestes ensaios libera escrita em produção.
