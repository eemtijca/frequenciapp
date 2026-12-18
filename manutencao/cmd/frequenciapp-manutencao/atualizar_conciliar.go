// Atualização automática, conciliação de estado bloqueado e guardas de recuperação.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
)

const sqlQuiescenciaConciliacao = `SELECT json_build_object(
  'sessoes_em_transacao', (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state IN ('idle in transaction','idle in transaction (aborted)')),
  'sessoes_ddl_ativas', (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'active' AND query ~* '^[[:space:]]*(alter|create|drop|truncate|reindex)[[:space:]]'),
  'travas_ddl', (SELECT count(*) FROM pg_locks WHERE pid <> pg_backend_pid() AND granted AND mode = 'AccessExclusiveLock')
)::text;`

func operadorLogico() string {
	for _, chave := range []string{"SUDO_USER", "USER", "LOGNAME"} {
		if valor := strings.TrimSpace(os.Getenv(chave)); valor != "" && len(valor) <= 64 && !strings.ContainsAny(valor, "\r\n\x00") {
			return valor
		}
	}
	return "desconhecido"
}

func comandoAtualizarAutomatico(ctx context.Context, ex Executor, op *opcoes, erros io.Writer) (resposta, error) {
	caminho, err := op.caminhoConfig()
	if err != nil {
		return resposta{}, err
	}
	cfg, err := carregarConfig(caminho)
	if err != nil {
		return resposta{}, err
	}
	if !cfg.Atualizacao.Habilitada {
		return respostaMotivo("atualizar automatico", codigoSucesso, "desativado", "A atualização automática está desligada na configuração.", nil), nil
	}
	if _, _, ativo, falhaBloqueio := registroAtivo(cfg); falhaBloqueio != nil {
		return resposta{}, falhaBloqueio
	} else if ativo {
		return respostaMotivo("atualizar automatico", codigoSucesso, "estado_incerto", "Há uma atualização bloqueada; nenhuma nova tentativa foi iniciada.", map[string]any{"estadoBloqueado": true, "registro": caminhoEstadoAtualizacao(cfg)}), nil
	}
	guarda, err := travar(cfg)
	if err != nil {
		return resposta{}, err
	}
	defer guarda.liberar()
	if _, _, ativo, falhaBloqueio := registroAtivo(cfg); falhaBloqueio != nil {
		return resposta{}, falhaBloqueio
	} else if ativo {
		return respostaMotivo("atualizar automatico", codigoSucesso, "estado_incerto", "Há uma atualização bloqueada; nenhuma nova tentativa foi iniciada.", map[string]any{"estadoBloqueado": true, "registro": caminhoEstadoAtualizacao(cfg)}), nil
	}
	if err := cfg.validarCompose(ctx, ex); err != nil {
		return resposta{}, err
	}
	contexto, err := descobrirContextoAtualizacao(ctx, ex, cfg)
	if err != nil {
		f := comoFalha(err)
		if f.motivo == "ancestralidade_inconclusiva" {
			if _, errFetch := prepararFetchReferencias(ctx, cfg); errFetch != nil {
				return resposta{}, errFetch
			}
			contexto, err = descobrirContextoAtualizacao(ctx, ex, cfg)
			if err != nil {
				return resposta{}, err
			}
		} else {
			return resposta{}, err
		}
	}
	plano := contexto.plano
	if plano.SemMudanca {
		limparRetencaoAtualizacao(cfg)
		return respostaMotivo("atualizar automatico", codigoSucesso, "sem_mudanca", "A instalação já está na revisão candidata.", map[string]any{"atualizacao": plano}), nil
	}
	if plano.MigracoesDesconhecidas {
		if _, errFetch := prepararFetchReferencias(ctx, cfg); errFetch != nil {
			return resposta{}, errFetch
		}
		contexto, err = descobrirContextoAtualizacao(ctx, ex, cfg)
		if err != nil {
			return resposta{}, err
		}
		plano = contexto.plano
	}
	if plano.SemMudanca {
		limparRetencaoAtualizacao(cfg)
		return respostaMotivo("atualizar automatico", codigoSucesso, "sem_mudanca", "A instalação já está na revisão candidata.", map[string]any{"atualizacao": plano}), nil
	}
	if plano.ManutencaoDesatualizada {
		return respostaRetencaoAutomatica(cfg, &plano, "manutencao_desatualizada", "A candidata exige uma versão nova do executor de manutenção; a aplicação fica retida.")
	}
	if !plano.LedgerVivoCompativel {
		return resposta{}, falhaComDica(codigoRecusa, "ledger_incompativel", "O histórico de migrações do banco não corresponde à revisão instalada.", "Confira o histórico do banco antes de aplicar.")
	}
	if plano.MigracoesDesconhecidas {
		return respostaRetencaoAutomatica(cfg, &plano, "migracoes_retidas", "As migrações do candidato ainda são desconhecidas; a aplicação fica retida.")
	}
	permitir := cfg.Atualizacao.PermitirMigracoes
	exigeQualificacao := len(plano.MigracoesNovas) > 0 || plano.Qualificacao.Exigida
	if exigeQualificacao {
		if !permitir {
			return respostaRetencaoAutomatica(cfg, &plano, "migracoes_retidas", "A candidata contém migrações novas e a autorização automática não está ligada.")
		}
		if plano.Qualificacao.Estado != "aprovada" || plano.PreparacaoNecessaria {
			return respostaRetencaoAutomatica(cfg, &plano, "migracoes_sem_qualificacao", "A candidata contém migrações novas sem evidência de qualificação vigente.")
		}
	} else if plano.PreparacaoNecessaria {
		if plano.Canal == "main" {
			if _, err := prepararFetchReferencias(ctx, cfg); err != nil {
				return resposta{}, err
			}
			contexto, err = descobrirContextoAtualizacao(ctx, ex, cfg)
			if err != nil {
				return resposta{}, err
			}
			plano = contexto.plano
		}
		if _, err := executarPreparoAtualizacao(ctx, ex, cfg, &plano); err != nil {
			return resposta{}, err
		}
		contexto, err = descobrirContextoAtualizacao(ctx, ex, cfg)
		if err != nil {
			return resposta{}, err
		}
		plano = contexto.plano
		if plano.SemMudanca {
			return respostaMotivo("atualizar automatico", codigoSucesso, "sem_mudanca", "A instalação já está na revisão candidata.", map[string]any{"atualizacao": plano}), nil
		}
	}
	if gate := validarGatesAplicacao(&plano, permitir); gate != nil {
		return resposta{}, gate
	}
	resp, err := executarAplicacaoComTrava(ctx, ex, cfg, &plano, contexto, permitir, erros, "automatico")
	if err == nil {
		limparRetencaoAtualizacao(cfg)
	}
	return resp, err
}

func respostaRetencaoAutomatica(cfg *config, plano *planoAtualizacao, motivo, mensagem string) (resposta, error) {
	if err := registrarRetencaoAtualizacao(cfg, plano, motivo, mensagem); err != nil {
		return resposta{}, err
	}
	return respostaMotivo("atualizar automatico", codigoSucesso, motivo, mensagem, map[string]any{"atualizacao": plano}), nil
}

func verificarTarefaMigracaoBloqueio(ctx context.Context, ex Executor, cfg *config, reg *registroAtualizacao) (bool, *infoTarefaMigracao, error) {
	if reg.MigracaoTarefa == "" {
		return false, nil, nil
	}
	tarefa, existe, err := cfg.inspecionarTarefaMigracao(ctx, ex, reg.MigracaoTarefa)
	if err != nil {
		return false, nil, err
	}
	if !existe {
		return false, nil, nil
	}
	switch tarefa.Status {
	case "exited", "dead":
		if _, err := cfg.logsTarefaMigracao(ctx, ex, reg.MigracaoTarefa); err != nil {
			return false, tarefa, err
		}
		return false, tarefa, nil
	case "created", "running", "restarting", "paused":
		return true, tarefa, nil
	default:
		return true, tarefa, nil
	}
}

func consultarQuiescenciaBanco(ctx context.Context, ex Executor, cfg *config) error {
	if cfg.alvoBanco == "" {
		return novaFalha(codigoUso, "instalacao_incompativel", "O alvo do banco ainda não foi conferido.")
	}
	var saida, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome: "docker",
		Args: cfg.argumentosExecFixado("frequenciapp-man-conciliacao", "psql", "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1",
			"-U", cfg.UsuarioBanco, "-d", cfg.NomeBanco, "-c", sqlQuiescenciaConciliacao),
		Dir: cfg.DiretorioCompose, Env: ambienteCompose(), Stdout: &saida, Stderr: &stderr, SemTerminal: true,
	})
	if err != nil {
		return falhaComDica(codigoOperacional, "falha_banco", "Não foi possível consultar a quiescência do banco.", "Confira o serviço do banco antes de conciliar.")
	}
	texto := strings.TrimSpace(saida.String())
	var prova struct {
		SessoesEmTransacao int `json:"sessoes_em_transacao"`
		SessoesDDLAtivas   int `json:"sessoes_ddl_ativas"`
		TravasDDL          int `json:"travas_ddl"`
	}
	if err := json.Unmarshal([]byte(texto), &prova); err != nil || prova.SessoesEmTransacao < 0 || prova.SessoesDDLAtivas < 0 || prova.TravasDDL < 0 {
		return novaFalha(codigoOperacional, "falha_banco", "A consulta de quiescência do banco devolveu um resultado inválido.")
	}
	if prova.SessoesEmTransacao > 0 || prova.SessoesDDLAtivas > 0 || prova.TravasDDL > 0 {
		return falhaComDica(codigoRecusa, "banco_nao_quiescente", "Há sessão em transação, DDL ativa ou trava de DDL no banco.", "Aguarde o término comprovado das escritas antes de conciliar ou recuperar.")
	}
	return nil
}

func verificarConjuntoAtualizacao(ctx context.Context, ex Executor, cfg *config, conjunto string, remotoObrigatorio bool) error {
	if err := validarNomeConjunto(conjunto); err != nil {
		return err
	}
	manifestoAtual, bytesManifesto, err := lerManifesto(caminhoManifesto(cfg.DiretorioBackup, conjunto))
	if err != nil {
		return err
	}
	hashLocal := hashBytes(bytesManifesto)
	if err := verificarOrigemLocal(cfg, conjunto, manifestoAtual, hashLocal); err != nil {
		return err
	}
	for _, membro := range manifestoAtual.Membros {
		if err := verificarMembroLocal(cfg.DiretorioBackup, membro); err != nil {
			return err
		}
	}
	if remotoObrigatorio {
		if cfg.Remoto == "" {
			return novaFalha(codigoRecusa, "sem_destino_remoto", "O backup exige cópia remota, mas o destino remoto não está configurado.")
		}
		confirmacaoAtual, err := lerConfirmacao(caminhoConfirmacao(cfg, conjunto), cfg, conjunto)
		if err != nil {
			return err
		}
		membro := membroDump(manifestoAtual)
		if membro == nil || confirmacaoAtual.ManifestoSha256 != hashLocal || confirmacaoAtual.MembroSha256 != membro.Sha256 {
			return novaFalha(codigoRecusa, "divergencia_hash", "A confirmação remota diverge do manifesto local do backup.")
		}
		resultado, err := verificarRemoto(ctx, ex, cfg, conjunto)
		if err != nil {
			return err
		}
		if resultado.ManifestoSha256 != hashLocal {
			return novaFalha(codigoRecusa, "divergencia_hash", "O manifesto remoto diverge do backup preservado.")
		}
	}
	return nil
}

func verificarBackupTransacao(ctx context.Context, ex Executor, cfg *config, backup backupTransacao) error {
	if err := verificarConjuntoAtualizacao(ctx, ex, cfg, backup.Conjunto, backup.RemotoConfirmado); err != nil {
		return err
	}
	manifestoAtual, bytesManifesto, err := lerManifesto(caminhoManifesto(cfg.DiretorioBackup, backup.Conjunto))
	if err != nil {
		return err
	}
	if hashBytes(bytesManifesto) != backup.ManifestoSha256 {
		return novaFalha(codigoRecusa, "divergencia_hash", "O manifesto do backup pré-atualização diverge do hash registrado no journal.")
	}
	_ = manifestoAtual
	return nil
}

func eventoRecuperacaoRestauracao(eventos []eventoRecuperacao) *eventoRecuperacao {
	for i := len(eventos) - 1; i >= 0; i-- {
		if eventos[i].Tipo == "recuperacao_restauracao" {
			return &eventos[i]
		}
	}
	return nil
}

func eventoRecuperacaoBackup(eventos []eventoRecuperacao) *eventoRecuperacao {
	for i := len(eventos) - 1; i >= 0; i-- {
		if eventos[i].Tipo == "recuperacao_backup" {
			return &eventos[i]
		}
	}
	return nil
}

func (c *config) escritoresDrenados(ctx context.Context, ex Executor, reg *registroAtualizacao) error {
	if emAndamento, _, err := verificarTarefaMigracaoBloqueio(ctx, ex, c, reg); err != nil {
		return falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível inspecionar a tarefa de migração da transação.", "Preserve o estado até comprovar o término de qualquer tarefa avulsa.")
	} else if emAndamento {
		return falhaComDica(codigoRecusa, "migracao_em_andamento", "A tarefa de migração da transação ainda está em andamento ou criada sem desfecho.", "Aguarde o término comprovado da tarefa antes de recuperar.")
	}
	servicos := []string{c.servicoAppLauncher()}
	if c.modeloCompose != nil {
		if _, existe := c.modeloCompose.Services[servicoWorkerAtualizacao]; existe {
			servicos = append(servicos, servicoWorkerAtualizacao)
		}
	}
	for _, servico := range servicos {
		if servico == "" {
			continue
		}
		ids, err := c.idsServicoTodos(ctx, ex, servico)
		if err != nil {
			return err
		}
		for _, id := range ids {
			container, err := c.inspecionarContainerDetalhado(ctx, ex, id)
			if err != nil {
				return err
			}
			if container.Running {
				return falhaComDica(codigoRecusa, "escritores_ativos", fmt.Sprintf("O serviço %s precisa estar parado e drenado para a recuperação.", servico), "Pare o app e o worker e comprove a ausência de sessões ativas antes de repetir.")
			}
		}
	}
	ledger, _, err := c.consultarLedgerVivo(ctx, ex)
	if err != nil {
		return err
	}
	for _, entrada := range ledger {
		if !entrada.Concluida {
			return falhaComDica(codigoRecusa, "migracao_em_andamento", "Há item de migração iniciado e não concluído no histórico do banco.", "Aguarde o término comprovado da migração antes de recuperar.")
		}
	}
	return consultarQuiescenciaBanco(ctx, ex, c)
}

func comandoAtualizarConciliar(ctx context.Context, ex Executor, op *opcoes, entrada io.Reader, erros io.Writer) (resposta, error) {
	caminho, err := op.caminhoConfig()
	if err != nil {
		return resposta{}, err
	}
	cfg, err := carregarConfig(caminho)
	if err != nil {
		return resposta{}, err
	}
	regInicial, _, ativo, falhaBloqueio := registroAtivo(cfg)
	if falhaBloqueio != nil {
		return resposta{}, falhaBloqueio
	}
	if !ativo || regInicial == nil {
		return respostaOk("atualizar conciliar", "Não há atualização bloqueada para conciliar.", map[string]any{"bloqueado": false}), nil
	}
	guarda, err := travar(cfg)
	if err != nil {
		return resposta{}, err
	}
	defer guarda.liberar()
	reg, _, ativo, falhaBloqueio := registroAtivo(cfg)
	if falhaBloqueio != nil {
		return resposta{}, falhaBloqueio
	}
	if !ativo || reg == nil {
		return respostaOk("atualizar conciliar", "Não há atualização bloqueada para conciliar.", map[string]any{"bloqueado": false}), nil
	}
	if err := cfg.validarCompose(ctx, ex); err != nil {
		return resposta{}, err
	}
	if emAndamento, tarefa, err := verificarTarefaMigracaoBloqueio(ctx, ex, cfg, reg); err != nil {
		return resposta{}, falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível inspecionar a tarefa de migração da transação; o bloqueio permanece.", "Preserve o estado até comprovar o término da tarefa.")
	} else if emAndamento {
		status := "criada sem início comprovado"
		if tarefa != nil {
			status = tarefa.Status
		}
		return resposta{}, falhaComDica(codigoRecusa, "migracao_em_andamento", "A tarefa de migração da transação ainda está em andamento ("+status+"); o bloqueio permanece.", "Aguarde o término comprovado da tarefa e repita.")
	}
	ledgerAtual, _, err := cfg.consultarLedgerVivo(ctx, ex)
	if err != nil {
		return resposta{}, falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível ler o histórico vivo do banco; o bloqueio permanece.", "Confira o serviço do banco e repita.")
	}
	for _, entrada := range ledgerAtual {
		if !entrada.Concluida {
			return resposta{}, falhaComDica(codigoRecusa, "migracao_em_andamento", "Há item de migração iniciado e não concluído no histórico do banco; o bloqueio permanece.", "Aguarde o término comprovado e repita.")
		}
	}
	if err := consultarQuiescenciaBanco(ctx, ex, cfg); err != nil {
		if f, ok := err.(*falha); ok && f.motivo == "banco_nao_quiescente" {
			return resposta{}, f
		}
		return resposta{}, falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível comprovar a quiescência do banco; o bloqueio permanece.", "Confira o serviço do banco e repita.")
	}
	if err := verificarBackupTransacao(ctx, ex, cfg, reg.Backup); err != nil {
		return resposta{}, falhaComDica(codigoRecusa, "estado_incerto", "O backup pré-atualização não pôde ser reconferido; o bloqueio permanece.", "Preserve o backup e o registro; verifique local e remoto antes de conciliar.")
	}
	atual, err := cfg.descobrirEstadoAtual(ctx, ex)
	if err != nil {
		return resposta{}, falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível comprovar um aplicativo saudável; o bloqueio permanece.", "Inspecione o app, o worker e o banco antes de conciliar.")
	}
	operador := operadorLogico()
	evidencias := []string{"backup " + reg.Backup.Conjunto + " conferido"}
	classificacao := ""
	oldImagem := imagemPreparada{
		Referencia: reg.Atual.Imagem, OrigemImagem: "local",
		Identidade: reg.Atual.ImagemID, Revisao: reg.Atual.Revisao,
	}
	oldValido := atual.Revisao == reg.Atual.Revisao && atual.ImagemID == reg.Atual.ImagemID &&
		mesmoLedger(ledgerAtual, reg.LedgerAnterior)
	if oldValido {
		if err := cfg.conferirServicoAlvo(ctx, ex, cfg.servicoAppLauncher(), oldImagem); err != nil {
			oldValido = false
		}
		if oldValido && reg.WorkerEsperado {
			if err := cfg.conferirServicoAlvo(ctx, ex, servicoWorkerAtualizacao, oldImagem); err != nil {
				oldValido = false
			}
		}
	}
	candidatoValido := atual.Revisao == reg.Candidato.Revisao &&
		mesmoLedger(ledgerAtual, reg.LedgerEsperado)
	if candidatoValido {
		if err := cfg.conferirServicoAlvo(ctx, ex, cfg.servicoAppLauncher(), reg.Candidato.Imagem); err != nil {
			candidatoValido = false
		}
		if candidatoValido && reg.WorkerEsperado {
			if err := cfg.conferirServicoAlvo(ctx, ex, servicoWorkerAtualizacao, reg.Candidato.Imagem); err != nil {
				candidatoValido = false
			}
		}
	}
	restauracao := eventoRecuperacaoRestauracao(reg.Eventos)
	backupRecuperacao := eventoRecuperacaoBackup(reg.Eventos)
	if restauracao != nil && restauracao.Conjunto != "" && backupRecuperacao != nil && backupRecuperacao.Conjunto != "" && oldValido {
		if err := verificarConjuntoAtualizacao(ctx, ex, cfg, backupRecuperacao.Conjunto, backupRecuperacao.RemotoConfirmado); err == nil {
			evidencias = append(evidencias, "backup de recuperação "+backupRecuperacao.Conjunto+" conferido")
			if errRestauracao := verificarConjuntoAtualizacao(ctx, ex, cfg, restauracao.Conjunto, restauracao.Origem == "remoto" || restauracao.RemotoConfirmado); errRestauracao == nil {
				classificacao = "recuperada"
				evidencias = append(evidencias, "restauração "+restauracao.Conjunto+" conferida", "app anterior íntegro e saudável", "ledger igual ao estado anterior")
			}
		}
	}
	if classificacao == "" && oldValido {
		classificacao = "abortada_sem_efeito"
		evidencias = append(evidencias, "app anterior íntegro e saudável", "ledger igual ao estado anterior")
	}
	if classificacao == "" && candidatoValido {
		classificacao = "aplicada_confirmada"
		evidencias = append(evidencias, "app candidato íntegro e saudável", "ledger igual ao estado esperado")
	}
	if classificacao == "" {
		return resposta{}, falhaComDica(codigoRecusa, "estado_incerto", "O estado real não corresponde a nenhum extremo seguro do journal; o bloqueio permanece.", "Inspecione app, worker, banco e backup; a via restante é o runbook de recuperação e uma nova conciliação.")
	}
	relatorio := fmt.Sprintf("Conciliação da transação %s\nClassificação: %s\nEvidências: %s\nBackup: %s\n", reg.Id, classificacao, strings.Join(evidencias, "; "), reg.Backup.Conjunto)
	if !op.confirmar {
		if op.json || !ehTerminal(entrada) {
			f := falhaComDica(codigoUso, "confirmacao_ausente", "A conciliação exige --confirmar em modo máquina.", "Revise a classificação e repita com --confirmar.")
			f.dados = map[string]any{"classificacao": classificacao, "transacao": reg.Id, "evidencias": evidencias}
			return resposta{}, f
		}
		fmt.Fprint(erros, relatorio)
		leitor := bufio.NewReader(entrada)
		confirmado, err := pedirConfirmacao(leitor, erros, "Digite SIM para registrar a conciliação: ")
		if err != nil {
			return resposta{}, err
		}
		if !confirmado {
			return resposta{}, novaFalha(codigoUso, "confirmacao_ausente", "A conciliação não foi autorizada.")
		}
	}
	reg.Decisao = classificacao
	reg.Evidencias = evidencias
	reg.Operador = operador
	if err := gravarDesfechoAtualizacao(cfg, reg, estadoTransacaoConciliada, "ok", "Estado conciliado como "+classificacao+"."); err != nil {
		return resposta{}, err
	}
	if reg.MigracaoTarefa != "" {
		_ = cfg.removerTarefaMigracao(context.Background(), ex, reg.MigracaoTarefa)
	}
	mensagem := fmt.Sprintf("Transação %s conciliada como %s; o bloqueio foi liberado.", reg.Id, classificacao)
	return respostaOk("atualizar conciliar", mensagem, map[string]any{
		"transacao": reg.Id, "classificacao": classificacao, "decisao": classificacao,
		"evidencias": evidencias, "operador": operador, "backup": reg.Backup.Conjunto,
		"registro": caminhoEstadoAtualizacao(cfg),
	}), nil
}
