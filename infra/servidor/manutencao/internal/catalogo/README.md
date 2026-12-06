# Catálogo custodiado

`catalogo.Abrir` vincula um diretório privado de `root`, modo `0700`, à publicação do catálogo de recuperação. O diretório é aberto por `os.Root`; a troca do caminho depois da abertura não redireciona a escrita.

`PublicarIntegral` grava `BASE.catalogo.json` com `O_EXCL`, modo `0600`, sem seguir link e sem sobrescrever registro existente. Depois de escrever, sincroniza o arquivo, fecha, relê os bytes por um novo descritor sem seguir link, compara-os com o catálogo conferido e sincroniza o diretório. O retorno é o mesmo digest de `CatalogoDropbox.SHA256(a)` que o motor usa como prova do desfecho.

A publicação deve ocorrer sob a trava operacional já mantida pelo chamador. O custodiante não readquire a trava, não enumera nem remove registros históricos e não publica o desfecho do journal. Uma falha ou interrupção preserva o registro eventualmente criado; nova tentativa com a mesma base é recusada pela criação exclusiva. O diretório histórico não é um destino de backup e não substitui o catálogo independente mantido fora dos dois armazenamentos.
