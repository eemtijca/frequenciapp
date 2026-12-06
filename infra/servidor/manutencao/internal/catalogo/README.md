# Catálogo custodiado

`catalogo.Abrir` vincula um diretório privado de `root`, modo `0700`, à publicação do catálogo de recuperação. O diretório é aberto por `os.Root`; a troca do caminho depois da abertura não redireciona a escrita.

`PublicarIntegral` grava `BASE.catalogo.json` com `O_EXCL`, modo `0600`, sem seguir link e sem sobrescrever registro existente. Depois de escrever, sincroniza o arquivo, fecha, relê os bytes por um novo descritor sem seguir link, compara-os com o catálogo conferido e sincroniza o diretório. O retorno é o mesmo digest de `CatalogoDropbox.SHA256(a)` que o motor usa como prova do desfecho.

A publicação deve ocorrer sob a trava operacional já mantida pelo chamador. O custodiante não readquire a trava, não enumera nem remove registros históricos e não publica o desfecho do journal. Uma falha ou interrupção preserva o registro eventualmente criado; nova tentativa com a mesma base é recusada pela criação exclusiva. O diretório histórico não é um destino de backup e não substitui o catálogo independente mantido fora dos dois armazenamentos.

## Processo custodiante

`cmd/frequenciapp-custodiar-catalogo` abre um socket Unix e recebe o pedido do executor autenticado. O processo tem UID dedicado, não recebe capacidades e mantém o `flock` operacional em uma descrição própria; o executor não recebe descritor da trava e não consegue liberá-la.

O custodiante lê um `custodiante.json` privado (`0600`, dono do UID dedicado) com:

- `socket`, `catalogo`, `journal` e `trava`;
- `uidCliente`, `gidCliente`, `uidCustodiante`, `gidCustodiante`;
- `pinoCatalogo`, `pinoJournal` e `pinoTrava` (`dispositivo` e `inode`);
- `minimoConjuntos` de pelo menos 30.

Ele confere esses pinos, adquire o `flock` e, na publicação, lê a intenção pendente do journal provisionado, exige o hash exato da intenção, recusa a presença de desfecho e publica um registro vinculado à intenção por temporário + link exclusivo + `fsync`. O executor só pode pedir uma publicação nova; não altera nem remove o histórico e não escreve no piso.

A conexão usa `SO_PEERCRED` para conferir o cliente. O socket é `0660` para o grupo dedicado; o executor entra nesse grupo, mas o catálogo permanece somente leitura no seu namespace e sem escrita pelo processo de backup. A falha ou a resposta incerta mantém a pendência e não autoriza repetir o backup.
