<!-- Contrato do coordenador que liga a seleção de gerações à rotina Go. -->

# Coordenador do ciclo de manutenção

`ciclomanutencao.Backup` é a entrada interna reutilizável de um disparo local, manual ou agendado. Não é um comando, serviço ou configuração de adoção. O chamador confiável fornece a política de seleção, o probador isolado, a adoção e a conferência independente da autoridade. O manifesto retornado identifica a geração usada naquela chamada, não é um recibo de autorização e não muda o formato do journal.

A trava de seleção cobre a releitura da ativa, autenticação dos bytes, diagnóstico e execução síncrona da rotina. A ordem é sempre trava de seleção antes da operacional. A release só entra no diagnóstico, sem banco, credenciais, journal operacional ou opções de partida. Apenas o coordenador confiável chama a rotina Go, com o modo e a adoção definidos fora da release. A conferência independente precisa vincular manifesto exato, modo e adoção, e comprovar a continuidade do journal e a exclusão dos escritores legados sob a trava original. Um diagnóstico positivo não substitui essa conferência.

A rotina preserva a agenda e o journal entre gerações. Não há fallback, nova tentativa ou reconciliação em caso de erro. Reverter a seleção não apaga uma operação pendente e não dá autoridade sobre o banco. O lançador estável continua sem esse coordenador e sem verificador que possa autorizar escrita na instalação real.

## Ensaio descartável

A partir de `infra/servidor/manutencao`, executar `bash internal/ciclomanutencao/ensaiar.sh DIRETORIO_SDK ROOTFS_QA SCRATCH_PRIVADO`. Usar Go 1.26 e a projeção descartável PostgreSQL 17/GPG sob o scratch privado, conforme o [ensaio de recuperação](../copia/README.md). Não usar root, projeção da raiz do host ou ferramentas da instalação operacional.

O ensaio autentica dois ELFs distintos e roda a sonda real de diagnóstico no Bubblewrap, sem rede externa. O probador e o PostgreSQL ficam em namespaces irmãos; só transitam a versão, o hash do ELF e a resposta limitada da sonda pelo canal de teste. O PostgreSQL não escuta em TCP. O coordenador gera dois backups GPG distintos, um agendado e um manual. Uma testemunha lida por SQL é conferida no conteúdo decifrado de cada dump e os hashes são conferidos contra as intenções e os desfechos persistidos.

Os controles recusam autoridade ausente, de outra geração ou de outro modo; novo disparo agendado no mesmo dia; binário adulterado; e candidata assinada que tenta emitir opções de escrita em vez do diagnóstico. A revogação após a intenção conserva a pendência e impede outro backup mesmo após retorno de geração. O ensaio não restaura outro banco, não qualifica a escrita da própria release, não ativa agendamento e não envolve Docker, Dropbox, migrações ou produção.
