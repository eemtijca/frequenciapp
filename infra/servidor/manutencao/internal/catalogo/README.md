# Catálogo custodiado

`catalogo.Abrir` vincula um diretório privado de `root`, modo `0700`, à publicação do catálogo de recuperação. O diretório é aberto por `os.Root`; a troca do caminho depois da abertura não redireciona a escrita.

`PublicarIntegral` grava `BASE.catalogo.json` com `O_EXCL`, modo `0600`, sem seguir link e sem sobrescrever registro existente. Depois de escrever, sincroniza o arquivo, fecha, relê os bytes por um novo descritor sem seguir link, compara-os com o catálogo conferido e sincroniza o diretório. O retorno é o mesmo digest de `CatalogoDropbox.SHA256(a)` que o motor usa como prova do desfecho.

A publicação deve ocorrer sob a trava operacional já mantida pelo chamador. O custodiante não readquire a trava, não enumera nem remove registros históricos e não publica o desfecho do journal. Uma falha ou interrupção preserva o registro eventualmente criado; nova tentativa com a mesma base é recusada pela criação exclusiva. O diretório histórico não é um destino de backup e não substitui o catálogo independente mantido fora dos dois armazenamentos.

## Processo custodiante

`cmd/frequenciapp-custodiar-catalogo` herda o listener de `frequenciapp-catalogo.socket` e recebe o pedido do executor autenticado. O processo tem UID dedicado, não recebe capacidades e não mantém o `flock`: ele consulta o `frequenciapp-guardiao-trava.service` por socket autenticado e nunca recebe cópia do descritor.

O custodiante lê um `custodiante.json` privado (`0600`, dono do UID dedicado) com:

- `socket`, `catalogo`, `journal`, `guardiao`, `chaveGuardiao` e `chavePrivada`;
- `uidCliente`, `gidCliente`, `uidCustodiante`, `gidCustodiante`;
- `pinoCatalogo`, `pinoJournal` e `pinoTrava` (`dispositivo` e `inode`);
- `destino` e `minimoConjuntos` de pelo menos 30.

Ele confere os pinos de catálogo e journal, exige a prontidão do guardião e, na publicação, lê exatamente uma intenção pendente, exige o hash exato da intenção e do plano, recusa a presença de desfecho e publica um registro vinculado à intenção por temporário + link exclusivo + `fsync`. O executor só pode pedir uma publicação nova; não altera nem remove o histórico e não escreve no piso.

O cliente autentica o respondente por desafio assinado com a chave pinada do custodiante; `SO_PEERCRED` no cliente não autentica sozinho um listener herdado. O socket é `0660` para o grupo dedicado; o executor entra nesse grupo, mas o catálogo permanece somente leitura no seu namespace e sem escrita pelo processo de backup. A falha ou a resposta incerta mantém a pendência e não autoriza repetir o backup.

## Leitor independente

`cmd/frequenciapp-verificar-catalogo` recebe journal, catálogo, operação, alvo e plano. Ele valida o envelope, a intenção, o plano, o catálogo e o desfecho sem alterar os diretórios e imprime a base e o digest conferidos. Não amplia a CLI do candidato.
