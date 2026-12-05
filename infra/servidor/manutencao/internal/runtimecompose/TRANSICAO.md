<!-- Descreve a admissão da prova composta e o que ainda falta para emiti-la. -->

# Qualificação da transição com migração

A entrada interna `ImplantarComMigracao` exige duas assinaturas de chaves administrativas distintas. A primeira autentica os pins efetivos do app no contexto exclusivo da transição. O recibo da segunda vincula o SHA-256 dos bytes dessa prova ao modelo selado, à identidade OCI esperada, aos inventários Git, ao lote exato e ao plano da migração, incluindo o backup cifrado e o testemunho de recuperação. O recibo precisa declarar ambos os ensaios. A expectativa é reconstruída a partir dos insumos protegidos locais, nunca do manifesto recebido.

A admissão ocorre antes de acionar o motor. Não abre o banco nem o Engine, não examina o backup e não consome uma sequência. O motor ainda reconfere o backup e o testemunho de recuperação, relê a base viva e verifica e consome a qualificação sob a trava, na intenção única que precede a escrita. Um recibo de migração isolada ou uma prova administrativa da troca sem DDL não serve.

O teste de admissão usa assinaturas sintéticas e os blobs das migrações da transição fixada, em projeção somente leitura. O caso válido para na sentinela do motor, antes de qualquer sonda, e os inválidos não chegam ao motor. Isso não constitui emissão independente. `EmitirEmReferencia` continua reservado à troca sem DDL. A emissão composta depende de um ensaio descartável que observe o catálogo, os dados sintéticos e o histórico antes e depois dos quatro SQLs, confirme a revogação e a partida do app no mesmo banco e meça os pins efetivos antes de assinar. A referência não pode acessar a instalação adotada, seu backup ou suas credenciais. O digest do backup esperado no destino não pode vir do backup da referência.
