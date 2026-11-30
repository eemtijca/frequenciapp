<!-- Define a interface protegida do supervisor e os limites da adoção. -->

# Supervisor estável de manutenção

`frequenciapp-manutencao-supervisor` é um processo Linux one-shot, separado do executável de diagnósticos de retratos exportados. A entrada reconhece `status`, `backup manual`, `backup agendado`, `restaurar local BASE SHA256` e `restaurar legado BASE SHA256`. Os dois últimos selecionam um conjunto pelo nome-base e SHA-256 do recibo, sem caminhos, flags ou fallback. Não há caminho de configuração, relógio, ativação ou autorização selecionável por argumento ou ambiente. O lançador administrativo deve iniciar o binário estático confiável com ambiente limpo desde o `exec`, sem descritores privilegiados herdados e sem permitir que o operador escolha o executável. Este recorte não instala esse lançador, serviço ou timer.

## Configuração administrativa

A raiz fixa é `/etc/frequenciapp/manutencao-go`, de `root`, com modo `0700`, fora da revisão candidata. Os dois arquivos são de `root`, regulares, com modo `0600`, sem links e com limite de 64 KiB por arquivo. Cada JSON tem versão `1`. Não são aceitas chaves omitidas, duplicadas, com caixa diferente ou extras. Os caminhos absolutos canônicos não seguem links e não atravessam ancestrais graváveis por terceiros.

- `perfil.json`: contém `versao`, `alvo`, `raizTrava`, `raizJournal`, `ancoraQualificacaoSha256` (vazio quando não adotada), `diretorioCopia`, `pausada`, `inicioMinuto`, `fimMinuto`, `socket` (diretório), `porta`, `usuario`, `banco`, `cluster` (identificador de sistema decimal como texto), `schema`, `diretorioPostgres`, `binarioGpg`, `chaveiroGpg` e `destinatarioGpg` (fingerprint exato da subchave). A janela usa minutos do dia de `America/Fortaleza`, com início inclusivo e fim exclusivo; permite uma tentativa agendada por dia. O recorte usa o socket privado do PostgreSQL 17 sem senha no perfil, e GPG com chave pública em chaveiro privado. Não reponta conexões por DNS, URI ou ambiente.
- `pinos.json`: contém `versao`, `perfilSha256` (hash dos bytes exatos do perfil) e o objeto `recursos`. As chaves são `diretorioTrava`, `trava`, `journal`, `copia`, `chaveiro`, `diretorioSocket`, `socket`, `gpg`, `psql`, `pgDump` e `pgRestore`. Cada pino exige `dispositivo` e `inode` inteiros, além de `sha256` (hash dos bytes de cada executável, vazio para os demais recursos). A trava é o arquivo `operacoes-<alvo>.lock` já provisionado, não um substituto criado pelo supervisor. As raízes operacionais são privadas e fisicamente distintas.

Um perfil protegido configura os alvos, mas **não concede autoridade**. O backend de escrita, quando houver prova independente, usa a rotina Go, com releitura da configuração e dos pinos sob a trava de operações antes da intenção e novamente antes do efeito. Uma recusa anterior à intenção não cria entradas no journal nem tenta abrir conexão com o banco. Uma perda de autoridade após a intenção deixa o journal pendente; não repete, reconcilia nem restaura automaticamente.

## Despacho protegido

O despacho de escrita requer uma seleção provisionada pelo supervisor e um verificador operacional independente. `SobAtivaDiagnosticada` autentica e diagnostica a ativa antes do despacho e mantém a trava de seleção até o fim, inclusive durante a retenção. A ordem é seleção antes da trava operacional. A release só participa do diagnóstico e não recebe argumentos, credenciais ou recursos da operação. Sob as duas travas, o verificador deve vincular o manifesto exato à adoção, ao alvo e ao pedido: modo de backup ou referência exata de restauração. Um diagnóstico positivo não autoriza escrita. Só a contenção na trava de seleção produz `selecao_ocupada`. Uma sonda recusada produz `geracao_nao_verificada`, mesmo quando cita uma trava ocupada. Cancelamento durante a sonda tem precedência. Nenhuma dessas recusas tenta outra geração ou inicia a operação.

- **Restauração local:** a referência da CLI deve coincidir com o pin de um catálogo independente. A autoridade também fixa o destino PostgreSQL 17 descartável, o material de recuperação e a observação esperada, sem usar os argumentos para escolher caminhos, conexões ou cifra. Revalida o plano sob a mesma trava antes da intenção e do efeito. A restauração não conecta à origem; o socket da origem pode estar ausente, mas sua identidade continua vinculada ao perfil e ao catálogo. O formato `legado` exige ainda o vínculo independente entre a operação que produziu o dump, a origem física e o SHA-256 do recibo plano. Sem esse vínculo, recusa mesmo que o conjunto esteja íntegro. O destino precisa estar vazio e ser de outro cluster. O desfecho depende da observação independente do destino.
- **Retenção local:** não há comando de expurgo nem opção de linha de comando. O provedor independente é opcional e só consultado após backup novo confirmado, sob a trava readquirida. A consulta fornece política, catálogo completo e pins, não escolhe o diretório. O supervisor usa o descritor do armazenamento pinado e recusa mudanças no estado consultado antes da intenção, do expurgo ou do desfecho. A fase preserva o backup novo, o mínimo e os pins e remove no máximo um conjunto Go. Não abrange cópias planas nem Dropbox.
- A restauração concluída produz `restauracao_confirmada`. O backup com retenção adotada distingue `retencaoLocal: confirmada` de `retencaoLocal: sem_candidato`. Se a retenção não conclui, a saída preserva o recibo do backup confirmado, relata `backup_confirmado_retencao_nao_confirmada`, informa a recusa ou incerteza em `retencaoLocal` e retorna código `3`.

## Bloqueio e diagnóstico

A compilação normal não provisiona a seleção da instalação nem conecta um verificador de autoridade de escrita. O estado `autoridade_nao_comprovada` é uma recusa, não uma falha a contornar. Para autorizar escrita em uma instalação real, falta um verificador independente que, sob a mesma trava:

1. Vincule revisão e alvo à instalação efetiva, incluindo os pinos físicos da trava existente, do banco e do armazenamento.
2. Comprove a continuidade do journal e a ausência de pendência legada. Um inode legítimo e uma cadeia de registros válida não detectam sozinhos o retorno a um prefixo antigo.
3. Comprove a revogação persistente da capacidade de escrita de **todos** os lançadores legados e a quiescência de suas operações e processos filhos. Ausência de cron, um `flock` livre e um arquivo de aceite não são essa prova. A revogação precisa sobreviver a reinício e retorno de versão.

`status` não adquire nenhuma das travas e não escreve. Com configuração e journal legíveis, relata `retrato_sem_autoridade` ou `pendencia_sem_autoridade`; o retrato não prova continuidade nem autoriza a escrita. A saída JSON versionada omite caminhos, identificadores privados e erros dos subprocessos. Código `0` indica leitura sem pendência, operação pedida confirmada ou disparo agendado não necessário; `2`, comando inválido; `3`, recusa, cancelamento ou operação incerta.

## Ensaio opt-in

A partir do módulo Go, execute em um ambiente Linux descartável com Bubblewrap, um SDK Go e uma projeção mínima de PostgreSQL 17 e GPG em scratch privado:

```bash
bash internal/lancador/ensaiar.sh DIRETORIO_SDK ROOTFS_QA SCRATCH_PRIVADO
```

O ensaio compila separadamente o binário estável e o binário de testes. O primeiro recebe perfil protegido sintético em tmpfs e recusa backup e os dois formatos de restauração, inclusive com marcadores do operador no ambiente. O segundo fornece prova restrita à fixture e percorre o mesmo despacho com PostgreSQL 17 e GPG reais. Confere a restauração do formato Go v1 contra um retrato anterior ao backup e recusa, sob as duas travas, outro conjunto válido no catálogo que diverge do pedido autorizado. Também confere a pendência após revogação e o expurgo exclusivo do conjunto histórico elegível. Nenhum sinal de QA é aceito pelo binário estável. O ensaio do supervisor não qualifica restauração legada ponta a ponta, adoção, Compose ativo nem Dropbox.

Dois disparos em processos distintos reabrem a seleção assinada e confirmam, no mesmo journal e inode de trava operacional, um backup agendado e um manual. Cada dump cifrado é relido e conferido contra uma linha testemunha distinta no banco. Os bytes do primeiro dump cifrado, do hash publicado, do recibo e dos registros de journal permanecem inalterados após o segundo backup e o retorno de geração. A seleção de outra geração não libera o agendamento já encerrado, e o retorno não apaga a pendência nem repete a tentativa. A sonda deste ensaio é sintética, sem executar a release; o [ensaio de gerações](../geracoes/README.md) exercita separadamente ELFs de diagnóstico isolados. Nenhum dos dois qualifica a execução de escrita pela release ou ativa retomada automática.

O [ensaio combinado do corte](../adocao/README.md) consulta a autoridade de corte em outro namespace, usando o mesmo despacho one-shot e PostgreSQL 17/GPG reais. A associação entre manifesto e pedido é local à fixture: o broker de corte não recebe nem autentica o manifesto da geração. O ensaio comprova a recusa do backup diante de um prefixo antigo válido e mantém o verificador do binário estável desconectado.
