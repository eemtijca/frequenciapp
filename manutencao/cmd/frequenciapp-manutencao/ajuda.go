// Ajuda curta em português, com exemplos copiáveis por comando.
package main

import "fmt"

func comandosDisponiveis() []string {
	return []string{"situacao", "backup", "verificar", "confirmar-remoto", "restaurar", "atualizar", "validar-config", "versao"}
}

func subcomandosDisponiveis() []string {
	return []string{"atualizar plano", "atualizar preparar", "atualizar qualificar", "atualizar aplicar", "atualizar automatico", "atualizar conciliar"}
}

func ajudaComando(comando string) string {
	switch comando {
	case "situacao":
		return `Situação do backup e da configuração de manutenção.

Uso:
  frequenciapp-manutencao situacao [--config P] [--json]

A leitura mostra o inventário local e o histórico de confirmações separado, sem consultar a rede, reler dumps ou alterar arquivos. Em --json, a saída é um único objeto.
`
	case "backup":
		return `Cria um conjunto cifrado do banco e publica a cópia remota, quando configurada.

Uso:
  frequenciapp-manutencao backup [--config P] [--json]
  frequenciapp-manutencao backup --simular [--config P] [--json]
  frequenciapp-manutencao backup --recuperacao --transacao ID --confirmar [--config P] [--json]

O backup usa streaming do pg_dump para o cifrador, sem arquivo em texto claro.
--simular valida a configuração e o Compose sem criar conjunto, trava ou arquivo.
--recuperacao só vale sob bloqueio, exige a transação do journal e os escritores drenados.
`
	case "verificar":
		return `Confere o manifesto e os membros de um conjunto, sem escrever estado.

Uso:
  frequenciapp-manutencao verificar --conjunto NOME [--config P] [--json]
  frequenciapp-manutencao verificar --conjunto NOME --remoto [--config P] [--json]

A verificação é somente leitura e nunca grava confirmação. A origem remota exige remoto e arquivoRclone na configuração. Não há fallback entre local e remoto.
`
	case "confirmar-remoto":
		return `Relê o conjunto remoto e grava a confirmação separada do manifesto.

Uso:
  frequenciapp-manutencao confirmar-remoto --conjunto NOME --confirmar [--config P] [--json]

Use somente quando o manifesto remoto já tiver sido publicado e puder ser relido, com o manifesto espelho local presente. O comando não republica nem altera o manifesto.
`
	case "restaurar":
		return `Restaura um conjunto em um banco scratch novo e vazio.

Uso:
  frequenciapp-manutencao restaurar --conjunto NOME --origem local --confirmar [--identidade ARQUIVO] [--config P] [--json]
  frequenciapp-manutencao restaurar --conjunto NOME --origem remoto --confirmar [--identidade ARQUIVO] [--config P] [--json]
  frequenciapp-manutencao restaurar --conjunto NOME --origem local --recuperacao --transacao ID --confirmar [--identidade ARQUIVO] [--config P] [--json]

A origem precisa de evidência do backup para o projeto e o banco configurados. Para origem remota, informe o conjunto exato e use também o manifesto espelho e a confirmação da custódia local.
Use um papel dedicado com CREATEDB, acesso a postgres e sem CONNECT no banco protegido. Sem prova dessa separação no serviço em uso, use uma instância descartável isolada conforme o README.
Não é solicitado descarte quando o vazio, a identidade ou o término não puderem ser comprovados. Se a resposta a um descarte se perdeu, o resultado é incerto. O runbook legado não vale para este formato.
No ramo age, informe a identidade privada com --identidade.
`
	case "validar-config":
		return `Valida a configuração, o estado local, o Compose efetivo e a instalação em execução no daemon, sem consultar o banco.

Uso:
  frequenciapp-manutencao validar-config [--config P] [--json]
`
	case "versao":
		return `Mostra a versão, a revisão e os esquemas de configuração lidos.

Uso:
  frequenciapp-manutencao versao [--json]
`
	case "atualizar":
		return `Consulta o plano de atualização, prepara a imagem candidata, qualifica migrações, aplica e concilia.

Uso:
  frequenciapp-manutencao atualizar [plano] [--config P] [--json]
  frequenciapp-manutencao atualizar preparar [--config P] [--json]
  frequenciapp-manutencao atualizar qualificar [--config P] [--json]
  frequenciapp-manutencao atualizar aplicar [--plano-hash H] [--permitir-migracoes] [--confirmar] [--config P] [--json]
  frequenciapp-manutencao atualizar automatico [--config P] [--json]
  frequenciapp-manutencao atualizar conciliar [--confirmar] [--config P] [--json]

O plano é somente leitura: não busca referências Git, não constrói nem baixa imagens e não escreve estado. Sem a imagem candidata preparada, devolve preparacaoNecessaria e planoHash nulo.
Preparar materializa a imagem exata no daemon, e qualificar executa o intervalo de migrações em PostgreSQL 17 descartável e grava a evidência local ligada ao resumo da imagem e ao histórico do banco.
Aplicar cria backup prévio verificado, grava o journal antes de qualquer troca, usa migrador avulso destacado quando há migrações e sobe com --no-build --pull never. Em modo máquina exige --plano-hash e --confirmar; em terminal pede SIM.
A política em automacao define o comportamento do automatico: manual mantém o contrato atual, sem busca nem qualificação automática; preparo busca a ponta remota e prepara a candidata, mas não qualifica migrações; completa faz o mesmo e, com permitirMigracoes, qualifica em banco descartável e termina em aguardando_aplicacao para a invocação seguinte aplicar.
Automatico sai sem efeito com desativado, sem_mudanca, migracoes_retidas, migracoes_sem_qualificacao, qualificacao_reprovada, aguardando_aplicacao, manutencao_desatualizada ou estado_incerto.
Conciliar só libera um estado bloqueado depois de demonstrar quiescência e classificar o estado real entre os extremos seguros, inclusive o desfecho recuperado.
`
	default:
		return fmt.Sprintf(`frequenciapp-manutencao: backup, restauração e atualização do banco.

Comandos:
  situacao          Mostra o último conjunto e a configuração.
  backup            Cria e publica um conjunto cifrado.
  verificar         Confere um conjunto local ou remoto.
  confirmar-remoto  Grava a confirmação de uma cópia remota conferida.
  restaurar         Restaura em banco scratch, sem tocar no banco vivo.
  atualizar         Consulta, prepara e qualifica a atualização.
  validar-config    Valida a configuração e o Compose, sem banco.
  versao            Mostra a versão e a revisão.

Opções gerais:
  --config P        Configuração explícita. Sem ela, usa manutencao.json ao lado do executável real.
  --json            Emite um único objeto JSON.
  --ajuda           Mostra esta ajuda. Use --ajuda depois do comando para ver as flags.

Arquivos e códigos:
  As mensagens em português e o código de saída distinguem sucesso (0), falha operacional (1),
  uso ou configuração (2), trava ocupada (3) e recusa de segurança (4).
`)
	}
}
