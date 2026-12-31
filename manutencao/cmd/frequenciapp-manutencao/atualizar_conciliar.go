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
	"path/filepath"
	"strconv"
	"strings"
)

const sqlQuiescenciaConciliacao = `SELECT json_build_object(
  'sessoes_em_transacao', (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND (state IN ('idle in transaction','idle in transaction (aborted)') OR (state = 'active' AND xact_start IS NOT NULL))),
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

func decidirAtualizacaoAutomatica(cfg *config, plano *planoAtualizacao) (preparar, aplicar bool, retida *resposta, err error) {
	if plano.SemMudanca {
		limparRetencaoAtualizacao(cfg)
		r := respostaMotivo("atualizar automatico", codigoSucesso, "sem_mudanca", "A instalação já está na revisão candidata.", map[string]any{"atualizacao": plano})
		return false, false, &r, nil
	}
	if !plano.LedgerVivoCompativel {
		return false, false, nil, falhaComDica(codigoRecusa, "ledger_incompativel", "O histórico de migrações do banco não corresponde à revisão instalada.", "Confira o histórico do banco antes de aplicar.")
	}
	if plano.MigracoesDesconhecidas {
		r, err := respostaRetencaoAutomatica(cfg, plano, "migracoes_retidas", "As migrações do intervalo ainda não estão comprovadas nos objetos locais; a aplicação fica retida.")
		if err != nil {
			return false, false, nil, err
		}
		return false, false, &r, nil
	}
	if plano.ManutencaoDesatualizada {
		r, err := respostaRetencaoAutomatica(cfg, plano, "manutencao_desatualizada", "A candidata exige uma versão nova do executor de manutenção; a aplicação fica retida.")
		if err != nil {
			return false, false, nil, err
		}
		return false, false, &r, nil
	}
	permitir := cfg.Atualizacao.PermitirMigracoes
	exigeQualificacao := len(plano.MigracoesNovas) > 0 || plano.Qualificacao.Exigida
	if exigeQualificacao {
		if !permitir {
			r, err := respostaRetencaoAutomatica(cfg, plano, "migracoes_retidas", "A candidata contém migrações novas e a autorização automática não está ligada.")
			if err != nil {
				return false, false, nil, err
			}
			return false, false, &r, nil
		}
		if plano.Qualificacao.Estado != "aprovada" || plano.PreparacaoNecessaria {
			r, err := respostaRetencaoAutomatica(cfg, plano, "migracoes_sem_qualificacao", "A candidata contém migrações novas sem evidência de qualificação vigente.")
			if err != nil {
				return false, false, nil, err
			}
			return false, false, &r, nil
		}
		return false, true, nil, nil
	}
	if plano.PreparacaoNecessaria {
		return true, false, nil, nil
	}
	return false, true, nil, nil
}

func respostaRetencaoAutomatica(cfg *config, plano *planoAtualizacao, motivo, mensagem string) (resposta, error) {
	if err := registrarRetencaoDetalhada(cfg, plano, motivo, "", mensagem, nil); err != nil {
		return resposta{}, err
	}
	return respostaMotivo("atualizar automatico", codigoSucesso, motivo, mensagem, map[string]any{"atualizacao": plano}), nil
}

func respostaEstadoIncertoAutomatico(cfg *config) resposta {
	return respostaMotivo("atualizar automatico", codigoSucesso, "estado_incerto", "Há uma atualização bloqueada; nenhuma nova tentativa foi iniciada.", map[string]any{"estadoBloqueado": true, "registro": caminhoEstadoAtualizacao(cfg)})
}

func erroLedgerIncompativelAtualizacao() error {
	return falhaComDica(codigoRecusa, "ledger_incompativel", "O histórico de migrações do banco não corresponde à revisão instalada.", "Confira o histórico do banco antes de aplicar.")
}

func erroAlvoAdmiteFetch(err error) bool {
	f, ok := err.(*falha)
	return ok && f.motivo == "ancestralidade_inconclusiva"
}

func retencaoEsperaCompativel(cfg *config, plano *planoAtualizacao, retencao *retencaoAtualizacao) bool {
	if retencao == nil || retencao.Motivo != "aguardando_aplicacao" ||
		retencao.Automacao != "completa" || cfg.Atualizacao.Automacao != "completa" {
		return false
	}
	if plano == nil || plano.PlanoHash == nil || retencao.PlanoHash != *plano.PlanoHash {
		return false
	}
	if retencao.Canal != plano.Canal || retencao.Revisao != plano.Alvo.Revisao ||
		retencao.RevisaoInstalada != plano.Atual.Revisao {
		return false
	}
	if retencao.ImagemIdentidade != plano.Alvo.Imagem.Identidade ||
		retencao.ImagemBackupIdentidade != plano.Alvo.ImagemBackup.Identidade {
		return false
	}
	if retencao.ConfiguracaoSha256 == "" || retencao.ConfiguracaoSha256 != hashConfiguracaoAtualizacao(cfg) {
		return false
	}
	if retencao.EvidenciaSha256 == "" || retencao.EvidenciaSha256 != plano.Qualificacao.EvidenciaSha256 {
		return false
	}
	return plano.Qualificacao.Estado == "aprovada"
}

func registrarEsperaAplicacao(cfg *config, contexto *contextoAtualizacao, caminhoEvidencia string) (resposta, error) {
	plano := contexto.plano
	if plano.PlanoHash == nil {
		return resposta{}, falhaComDica(codigoRecusa, "plano_desatualizado", "O plano qualificado não possui hash para aguardar a aplicação.", "Execute atualizar plano e repita.")
	}
	mensagem := "Migrações qualificadas em banco descartável; a aplicação ocorre na próxima invocação."
	err := registrarRetencaoDetalhada(cfg, &plano, "aguardando_aplicacao", "qualificacao", mensagem, func(retencao *retencaoAtualizacao) {
		retencao.RevisaoInstalada = contexto.atual.Revisao
		retencao.ImagemIdentidade = contexto.alvo.Imagem.Identidade
		retencao.ImagemBackupIdentidade = contexto.alvo.ImagemBackup.Identidade
		retencao.PlanoHash = *plano.PlanoHash
		retencao.ConfiguracaoSha256 = hashConfiguracaoAtualizacao(cfg)
		retencao.EvidenciaSha256 = plano.Qualificacao.EvidenciaSha256
	})
	if err != nil {
		return resposta{}, err
	}
	return respostaMotivo("atualizar automatico", codigoSucesso, "aguardando_aplicacao", mensagem, map[string]any{
		"atualizacao":      plano,
		"caminhoEvidencia": caminhoEvidencia,
	}), nil
}

func revalidarEAgirAutomatico(ctx context.Context, ex Executor, cfg *config, montado *diretorioBackupMontado, local *estadoLocalAtualizacao, alvo alvoAtualizacao, plano *planoAtualizacao, permitirMigracoes bool, erros io.Writer) (resposta, error) {
	if gate := validarGatesAplicacao(plano, permitirMigracoes); gate != nil {
		return resposta{}, gate
	}
	if plano.PlanoHash == nil || !validarSha256(*plano.PlanoHash) {
		return resposta{}, falhaComDica(codigoRecusa, "plano_desatualizado", "O plano não fechou o hash com as duas identidades preparadas.", "Replaneje e prepare a candidata antes de aplicar.")
	}
	localAtual, err := descobrirEstadoLocalAtualizacao(ctx, ex, cfg)
	if err != nil {
		return resposta{}, err
	}
	if !localAtual.ledgerVivoCompativel {
		return resposta{}, erroLedgerIncompativelAtualizacao()
	}
	contextoAtual, err := montarContextoAtualizacao(ctx, ex, cfg, localAtual, alvo, false)
	if err != nil {
		return resposta{}, err
	}
	if contextoAtual.plano.PlanoHash == nil || *contextoAtual.plano.PlanoHash != *plano.PlanoHash {
		return resposta{}, falhaComDica(codigoRecusa, "plano_desatualizado", "O plano da atualização mudou antes da aplicação.", "Replaneje a atualização antes de aplicar.")
	}
	if gate := validarGatesAplicacao(&contextoAtual.plano, permitirMigracoes); gate != nil {
		return resposta{}, gate
	}
	resp, err := executarAplicacaoComTrava(ctx, ex, cfg, montado, &contextoAtual.plano, contextoAtual, permitirMigracoes, erros, "automatico")
	if err == nil {
		limparRetencaoAtualizacao(cfg)
	}
	return resp, err
}

func executarAutomaticoManual(ctx context.Context, ex Executor, cfg *config, montado *diretorioBackupMontado, local *estadoLocalAtualizacao, alvo alvoAtualizacao, contexto *contextoAtualizacao, erros io.Writer) (resposta, error) {
	preparou := false
	for {
		plano := contexto.plano
		if plano.SemMudanca {
			limparRetencaoAtualizacao(cfg)
			return respostaMotivo("atualizar automatico", codigoSucesso, "sem_mudanca", "A instalação já está na revisão candidata.", map[string]any{"atualizacao": plano}), nil
		}
		if !plano.LedgerVivoCompativel {
			return resposta{}, erroLedgerIncompativelAtualizacao()
		}
		if plano.MigracoesDesconhecidas {
			return respostaRetencaoAutomatica(cfg, &plano, "migracoes_retidas", "As migrações do intervalo ainda não estão comprovadas nos objetos locais; a aplicação fica retida.")
		}
		if plano.ManutencaoDesatualizada {
			return respostaRetencaoAutomatica(cfg, &plano, "manutencao_desatualizada", "A candidata exige uma versão nova do executor de manutenção; a aplicação fica retida.")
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
			return revalidarEAgirAutomatico(ctx, ex, cfg, montado, local, alvo, &plano, permitir, erros)
		}
		if plano.PreparacaoNecessaria {
			if preparou {
				return resposta{}, falhaComDica(codigoRecusa, "preparacao_necessaria", "A imagem candidata efetiva ainda precisa ser preparada antes de aplicar.", "Execute atualizar preparar e replaneje.")
			}
			if gate := validarGatesPolitica(&plano, cfg.Atualizacao.PermitirMigracoes); gate != nil {
				return resposta{}, gate
			}
			if err := cfg.conferirBackupParaEfeito(ctx, ex, montado); err != nil {
				return resposta{}, err
			}
			if _, err := executarPreparoAtualizacao(ctx, ex, cfg, &plano); err != nil {
				return resposta{}, err
			}
			preparou = true
			var err error
			contexto, err = montarContextoAtualizacao(ctx, ex, cfg, local, alvo, false)
			if err != nil {
				return resposta{}, err
			}
			continue
		}
		return revalidarEAgirAutomatico(ctx, ex, cfg, montado, local, alvo, &plano, permitir, erros)
	}
}

func executarAutomacaoNaoManual(ctx context.Context, ex Executor, cfg *config, montado *diretorioBackupMontado, local *estadoLocalAtualizacao, alvo alvoAtualizacao, contexto *contextoAtualizacao, erros io.Writer) (resposta, error) {
	plano := contexto.plano
	if plano.SemMudanca {
		limparRetencaoAtualizacao(cfg)
		return respostaMotivo("atualizar automatico", codigoSucesso, "sem_mudanca", "A instalação já está na revisão candidata.", map[string]any{"atualizacao": plano}), nil
	}
	if plano.MigracoesDesconhecidas {
		return respostaRetencaoAutomatica(cfg, &plano, "migracoes_retidas", "As migrações do intervalo ainda não estão comprovadas nos objetos locais; a aplicação fica retida.")
	}
	if plano.ManutencaoDesatualizada {
		return respostaRetencaoAutomatica(cfg, &plano, "manutencao_desatualizada", "A candidata exige uma versão nova do executor de manutenção; a aplicação fica retida.")
	}
	if gate := validarGatesPreparo(&plano); gate != nil {
		return resposta{}, gate
	}
	if plano.PreparacaoNecessaria {
		if err := cfg.conferirBackupParaEfeito(ctx, ex, montado); err != nil {
			return resposta{}, err
		}
		if _, err := executarPreparoAtualizacao(ctx, ex, cfg, &plano); err != nil {
			return resposta{}, err
		}
		var err error
		contexto, err = montarContextoAtualizacao(ctx, ex, cfg, local, alvo, false)
		if err != nil {
			return resposta{}, err
		}
		plano = contexto.plano
		if plano.SemMudanca {
			limparRetencaoAtualizacao(cfg)
			return respostaMotivo("atualizar automatico", codigoSucesso, "sem_mudanca", "A instalação já está na revisão candidata.", map[string]any{"atualizacao": plano}), nil
		}
		if plano.PreparacaoNecessaria {
			return resposta{}, falhaComDica(codigoRecusa, "preparacao_necessaria", "A imagem candidata efetiva ainda precisa ser preparada antes de aplicar.", "Execute atualizar preparar e replaneje.")
		}
		if plano.MigracoesDesconhecidas {
			return respostaRetencaoAutomatica(cfg, &plano, "migracoes_retidas", "As migrações do intervalo ainda não estão comprovadas nos objetos locais; a aplicação fica retida.")
		}
		if plano.ManutencaoDesatualizada {
			return respostaRetencaoAutomatica(cfg, &plano, "manutencao_desatualizada", "A candidata exige uma versão nova do executor de manutenção; a aplicação fica retida.")
		}
		if gate := validarGatesPreparo(&plano); gate != nil {
			return resposta{}, gate
		}
	}
	permitir := cfg.Atualizacao.PermitirMigracoes
	exigeQualificacao := len(plano.MigracoesNovas) > 0 || plano.Qualificacao.Exigida
	if exigeQualificacao {
		if !permitir {
			return respostaRetencaoAutomatica(cfg, &plano, "migracoes_retidas", "A candidata contém migrações novas e a autorização automática não está ligada.")
		}
		if plano.Qualificacao.Estado != "aprovada" {
			if cfg.Atualizacao.Automacao == "preparo" {
				return respostaRetencaoAutomatica(cfg, &plano, "migracoes_sem_qualificacao", "A candidata contém migrações novas sem evidência de qualificação vigente.")
			}
			if plano.PreparacaoNecessaria || !plano.Alvo.Imagem.Preparada || contexto.preparado == nil || !regexDigestImagem.MatchString(plano.Alvo.Imagem.Identidade) {
				return resposta{}, falhaComDica(codigoRecusa, "preparacao_necessaria", "A imagem candidata precisa estar preparada antes da qualificação.", "Execute atualizar preparar e repita.")
			}
			caminhoEvidencia, evidencia, err := executarFluxoQualificacao(ctx, ex, cfg, contexto, true)
			if err != nil {
				if evidencia != nil && evidencia.Estado == "reprovada" {
					mensagem := "A qualificação das migrações foi reprovada no banco descartável."
					if falhaErro := comoFalha(err); falhaErro != nil && falhaErro.mensagem != "" {
						mensagem = falhaErro.mensagem
					}
					return respostaRetencaoAutomatica(cfg, &plano, "qualificacao_reprovada", mensagem)
				}
				return resposta{}, err
			}
			if evidencia == nil || evidencia.Estado != "aprovada" {
				return resposta{}, falhaComDica(codigoOperacional, "qualificacao_reprovada", "A qualificação não devolveu uma evidência aprovada.", "Confira o ensaio de qualificação antes de repetir.")
			}
			contextoQualificado, err := montarContextoAtualizacao(ctx, ex, cfg, local, alvo, false)
			if err != nil {
				return resposta{}, err
			}
			if contextoQualificado.plano.Qualificacao.Estado != "aprovada" {
				return resposta{}, falhaComDica(codigoRecusa, "qualificacao_reprovada", "A evidência de qualificação não foi reconhecida depois de gravada.", "Confira o estado do par e da evidência.")
			}
			return registrarEsperaAplicacao(cfg, contextoQualificado, caminhoEvidencia)
		}
	}
	return revalidarEAgirAutomatico(ctx, ex, cfg, montado, local, alvo, &plano, permitir, erros)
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
		return respostaEstadoIncertoAutomatico(cfg), nil
	}
	montado, err := cfg.abrirBackupParaEfeito(ctx, ex)
	if err != nil {
		return resposta{}, err
	}
	defer montado.fechar()
	guarda, err := travar(cfg)
	if err != nil {
		return resposta{}, err
	}
	defer guarda.liberar()
	if _, _, ativo, falhaBloqueio := registroAtivo(cfg); falhaBloqueio != nil {
		return resposta{}, falhaBloqueio
	} else if ativo {
		return respostaEstadoIncertoAutomatico(cfg), nil
	}
	local, err := descobrirEstadoLocalAtualizacao(ctx, ex, cfg)
	if err != nil {
		return resposta{}, err
	}
	if cfg.Atualizacao.Automacao != "manual" && local.baseConhecida && !local.ledgerVivoCompativel {
		return resposta{}, erroLedgerIncompativelAtualizacao()
	}
	if err := cfg.conferirBackupParaEfeito(ctx, ex, montado); err != nil {
		return resposta{}, err
	}
	atualizarLocalAposFetch := func() error {
		local, err = descobrirEstadoLocalAtualizacao(ctx, ex, cfg)
		if err != nil {
			return err
		}
		if cfg.Atualizacao.Automacao != "manual" && local.baseConhecida && !local.ledgerVivoCompativel {
			return erroLedgerIncompativelAtualizacao()
		}
		return nil
	}
	alvo, err := resolverAlvoAtualizacao(ctx, ex, cfg)
	buscou := false
	if err != nil {
		if cfg.Atualizacao.Automacao != "manual" && erroAlvoAdmiteFetch(err) && !buscou {
			if _, erroFetch := executarFetchReferencias(ctx, cfg); erroFetch != nil {
				return resposta{}, erroFetch
			}
			buscou = true
			if err := atualizarLocalAposFetch(); err != nil {
				return resposta{}, err
			}
			alvo, err = resolverAlvoAtualizacao(ctx, ex, cfg)
		}
		if err != nil {
			return resposta{}, err
		}
	}
	contexto, err := montarContextoAtualizacao(ctx, ex, cfg, local, alvo, false)
	if err != nil {
		return resposta{}, err
	}
	if cfg.Atualizacao.Automacao != "manual" && contexto.plano.MigracoesDesconhecidas && !buscou {
		if _, erroFetch := executarFetchReferencias(ctx, cfg); erroFetch != nil {
			return resposta{}, erroFetch
		}
		buscou = true
		if err := atualizarLocalAposFetch(); err != nil {
			return resposta{}, err
		}
		alvo, err = resolverAlvoAtualizacao(ctx, ex, cfg)
		if err != nil {
			return resposta{}, err
		}
		contexto, err = montarContextoAtualizacao(ctx, ex, cfg, local, alvo, false)
		if err != nil {
			return resposta{}, err
		}
	}
	if cfg.Atualizacao.Automacao == "completa" {
		retencao := lerRetencaoAtualizacao(cfg)
		if retencao != nil && retencao.Motivo == "aguardando_aplicacao" && !retencaoEsperaCompativel(cfg, &contexto.plano, retencao) {
			limparRetencaoAtualizacao(cfg)
			contexto, err = montarContextoAtualizacao(ctx, ex, cfg, local, alvo, true)
			if err != nil {
				return resposta{}, err
			}
		}
	}
	if cfg.Atualizacao.Automacao == "manual" {
		return executarAutomaticoManual(ctx, ex, cfg, montado, local, alvo, contexto, erros)
	}
	return executarAutomacaoNaoManual(ctx, ex, cfg, montado, local, alvo, contexto, erros)
}

func faseAdmiteInicioMigrador(fase string) bool {
	switch fase {
	case "", "journal", "sem_efeito":
		return false
	default:
		return true
	}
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
		if reg.MigradorNaoDespachado {
			return false, nil, nil
		}
		if faseAdmiteInicioMigrador(reg.Fase) {
			return true, nil, nil
		}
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

func verificarConjuntoAtualizacao(ctx context.Context, ex Executor, cfg *config, conjunto string, remotoObrigatorio bool) (*manifesto, string, error) {
	return verificarConjuntoAtualizacaoComProvaRemota(ctx, ex, cfg, conjunto, remotoObrigatorio, false)
}

func verificarConjuntoAtualizacaoComProvaRemota(ctx context.Context, ex Executor, cfg *config, conjunto string, remotoObrigatorio, permitirRemotoSemLocal bool) (*manifesto, string, error) {
	if err := validarNomeConjunto(conjunto); err != nil {
		return nil, "", err
	}
	caminhoLocal := caminhoManifesto(cfg.DiretorioBackup, conjunto)
	if !permitirRemotoSemLocal || !remotoObrigatorio || cfg.Remoto == "" {
		manifestoAtual, bytesManifesto, err := lerManifesto(caminhoLocal)
		if err != nil {
			return nil, "", err
		}
		hashLocal := hashBytes(bytesManifesto)
		if err := verificarOrigemLocal(cfg, conjunto, manifestoAtual, hashLocal); err != nil {
			return nil, "", err
		}
		for _, membro := range manifestoAtual.Membros {
			if err := verificarMembroLocal(cfg.DiretorioBackup, membro); err != nil {
				return nil, "", err
			}
		}
		if remotoObrigatorio {
			if cfg.Remoto == "" {
				return nil, "", novaFalha(codigoRecusa, "sem_destino_remoto", "O backup exige cópia remota, mas o destino remoto não está configurado.")
			}
			confirmacaoAtual, err := lerConfirmacao(caminhoConfirmacao(cfg, conjunto), cfg, conjunto)
			if err != nil {
				return nil, "", err
			}
			membro := membroDump(manifestoAtual)
			if membro == nil || confirmacaoAtual.ManifestoSha256 != hashLocal || confirmacaoAtual.MembroSha256 != membro.Sha256 {
				return nil, "", novaFalha(codigoRecusa, "divergencia_hash", "A confirmação remota diverge do manifesto local do backup.")
			}
			resultado, err := verificarRemoto(ctx, ex, cfg, conjunto)
			if err != nil {
				return nil, "", err
			}
			if resultado.ManifestoSha256 != hashLocal {
				return nil, "", novaFalha(codigoRecusa, "divergencia_hash", "O manifesto remoto diverge do backup preservado.")
			}
		}
		return manifestoAtual, hashLocal, nil
	}
	var manifestoLocal *manifesto
	var hashLocal string
	_, erroManifesto := os.Lstat(caminhoLocal)
	localPresente := erroManifesto == nil
	if localPresente {
		var bytesManifesto []byte
		var err error
		manifestoLocal, bytesManifesto, err = lerManifesto(caminhoLocal)
		if err != nil {
			return nil, "", err
		}
		hashLocal = hashBytes(bytesManifesto)
		if err := verificarOrigemLocal(cfg, conjunto, manifestoLocal, hashLocal); err != nil {
			return nil, "", err
		}
		for _, membro := range manifestoLocal.Membros {
			_, erroMembro := os.Lstat(filepath.Join(cfg.DiretorioBackup, membro.Nome))
			if os.IsNotExist(erroMembro) {
				continue
			}
			if err := verificarMembroLocal(cfg.DiretorioBackup, membro); err != nil {
				return nil, "", err
			}
		}
	} else if !os.IsNotExist(erroManifesto) {
		_, _, err := lerManifesto(caminhoLocal)
		return nil, "", err
	}
	confirmacaoAtual, err := lerConfirmacao(caminhoConfirmacao(cfg, conjunto), cfg, conjunto)
	if err != nil {
		return nil, "", err
	}
	resultado, err := verificarRemoto(ctx, ex, cfg, conjunto)
	if err != nil {
		return nil, "", err
	}
	if !validarSha256(resultado.ManifestoSha256) || resultado.Manifesto == nil {
		return nil, "", novaFalha(codigoRecusa, "divergencia_hash", "O manifesto remoto não tem um hash verificável.")
	}
	var manifestoVerificado *manifesto
	var hashVerificado string
	if localPresente {
		manifestoVerificado = manifestoLocal
		hashVerificado = hashLocal
		if resultado.ManifestoSha256 != hashLocal {
			return nil, "", novaFalha(codigoRecusa, "divergencia_hash", "O manifesto remoto diverge do backup preservado.")
		}
	} else {
		manifestoVerificado = resultado.Manifesto
		hashVerificado = resultado.ManifestoSha256
	}
	membro := membroDump(manifestoVerificado)
	if membro == nil {
		return nil, "", novaFalha(codigoRecusa, "formato_invalido", "O manifesto do backup não informa o membro do dump.")
	}
	if confirmacaoAtual.ManifestoSha256 != resultado.ManifestoSha256 || confirmacaoAtual.MembroSha256 != membro.Sha256 {
		return nil, "", novaFalha(codigoRecusa, "divergencia_hash", "A confirmação remota diverge do manifesto e do membro do backup.")
	}
	return manifestoVerificado, hashVerificado, nil
}

func verificarBackupTransacao(ctx context.Context, ex Executor, cfg *config, backup backupTransacao) error {
	return verificarBackupTransacaoComProvaRemota(ctx, ex, cfg, backup, false)
}

func verificarBackupTransacaoComProvaRemota(ctx context.Context, ex Executor, cfg *config, backup backupTransacao, permitirRemotoSemLocal bool) error {
	_, hash, err := verificarConjuntoAtualizacaoComProvaRemota(ctx, ex, cfg, backup.Conjunto, backup.RemotoConfirmado, permitirRemotoSemLocal)
	if err != nil {
		return err
	}
	if hash != backup.ManifestoSha256 {
		return novaFalha(codigoRecusa, "divergencia_hash", "O manifesto do backup pré-atualização diverge do hash registrado no journal.")
	}
	return nil
}

func verificarConjuntoEventoRecuperacao(ctx context.Context, ex Executor, cfg *config, evento *eventoRecuperacao, remoto bool) error {
	if evento == nil || validarNomeConjunto(evento.Conjunto) != nil || !validarSha256(evento.ManifestoSha256) || !validarSha256(evento.MembroSha256) {
		return novaFalha(codigoRecusa, "divergencia_hash", "O evento de recuperação não identifica um conjunto e um membro verificáveis.")
	}
	if remoto {
		if cfg.Remoto == "" {
			return novaFalha(codigoRecusa, "sem_destino_remoto", "O evento de recuperação remoto não tem destino configurado.")
		}
		confirmacaoAtual, err := lerConfirmacao(caminhoConfirmacao(cfg, evento.Conjunto), cfg, evento.Conjunto)
		if err != nil {
			return err
		}
		if confirmacaoAtual.ManifestoSha256 != evento.ManifestoSha256 || confirmacaoAtual.MembroSha256 != evento.MembroSha256 {
			return novaFalha(codigoRecusa, "divergencia_hash", "A confirmação remota diverge do conjunto restaurado na recuperação.")
		}
		resultado, err := verificarRemoto(ctx, ex, cfg, evento.Conjunto)
		if err != nil {
			return err
		}
		if resultado.ManifestoSha256 != evento.ManifestoSha256 {
			return novaFalha(codigoRecusa, "divergencia_hash", "O manifesto remoto diverge do conjunto restaurado na recuperação.")
		}
		membro := membroDump(resultado.Manifesto)
		if membro == nil || membro.Sha256 != evento.MembroSha256 {
			return novaFalha(codigoRecusa, "divergencia_hash", "O membro remoto diverge do conjunto restaurado na recuperação.")
		}
		return nil
	}
	manifestoAtual, bytesManifesto, err := lerManifesto(caminhoManifesto(cfg.DiretorioBackup, evento.Conjunto))
	if err != nil {
		return err
	}
	hashLocal := hashBytes(bytesManifesto)
	if hashLocal != evento.ManifestoSha256 {
		return novaFalha(codigoRecusa, "divergencia_hash", "O manifesto local diverge do conjunto consumido na recuperação.")
	}
	if err := verificarOrigemLocal(cfg, evento.Conjunto, manifestoAtual, hashLocal); err != nil {
		return err
	}
	for _, membro := range manifestoAtual.Membros {
		if err := verificarMembroLocal(cfg.DiretorioBackup, membro); err != nil {
			return err
		}
	}
	membro := membroDump(manifestoAtual)
	if membro == nil || membro.Sha256 != evento.MembroSha256 {
		return novaFalha(codigoRecusa, "divergencia_hash", "O membro local diverge do conjunto consumido na recuperação.")
	}
	return nil
}

func consultarOidBancoVivo(ctx context.Context, ex Executor, cfg *config) (uint32, error) {
	saida, err := consultaOneShot(ctx, ex, cfg, cfg.NomeBanco, "SELECT oid::text FROM pg_database WHERE datname = current_database();")
	if err != nil {
		return 0, err
	}
	numero, erro := strconv.ParseUint(strings.TrimSpace(saida), 10, 32)
	if erro != nil || numero == 0 {
		return 0, novaFalha(codigoOperacional, "falha_banco", "O banco vivo não informou um identificador válido.")
	}
	return uint32(numero), nil
}

func verificarEventoBackupRecuperacao(ctx context.Context, ex Executor, cfg *config, evento *eventoRecuperacao) error {
	return verificarConjuntoEventoRecuperacao(ctx, ex, cfg, evento, evento.RemotoConfirmado)
}

func verificarEventoRestauracao(ctx context.Context, ex Executor, cfg *config, evento *eventoRecuperacao) error {
	if evento == nil || evento.Origem != "local" && evento.Origem != "remoto" ||
		!bancoScratchValido(evento.BancoRestaurado) || evento.OidRestaurado == 0 {
		return novaFalha(codigoRecusa, "formato_invalido", "O evento de restauração não informa a origem e o destino restaurados.")
	}
	if err := verificarConjuntoEventoRecuperacao(ctx, ex, cfg, evento, evento.Origem == "remoto"); err != nil {
		return err
	}
	return conferirOidRestaurado(ctx, ex, cfg, evento.OidRestaurado)
}

func conferirOidRestaurado(ctx context.Context, ex Executor, cfg *config, esperado uint32) error {
	oidVivo, err := consultarOidBancoVivo(ctx, ex, cfg)
	if err != nil {
		return err
	}
	if oidVivo != esperado {
		return novaFalha(codigoRecusa, "divergencia_hash", "O banco vivo não corresponde ao destino restaurado na recuperação.")
	}
	return nil
}

func eventosRecuperacaoParaConciliacao(eventos []eventoRecuperacao) (*eventoRecuperacao, *eventoRecuperacao) {
	indiceRestauracao := -1
	for i := len(eventos) - 1; i >= 0; i-- {
		if eventos[i].Tipo == "recuperacao_restauracao" {
			indiceRestauracao = i
			break
		}
	}
	if indiceRestauracao < 0 {
		return nil, nil
	}
	var backup *eventoRecuperacao
	for i := indiceRestauracao - 1; i >= 0; i-- {
		if eventos[i].Tipo == "recuperacao_backup" {
			backup = &eventos[i]
			break
		}
	}
	return &eventos[indiceRestauracao], backup
}

func imagemAtualRegistro(reg *registroAtualizacao) imagemPreparada {
	return imagemPreparada{
		Referencia: reg.Atual.Imagem, OrigemImagem: "local",
		Identidade: reg.Atual.ImagemID, Revisao: reg.Atual.Revisao,
	}
}

func (c *config) containerCorrespondeImagem(container *infoContainerDetalhado, imagem imagemPreparada, revisao string) bool {
	if container == nil {
		return false
	}
	if container.Revisao == revisao {
		return true
	}
	if container.ImageID == imagem.Identidade {
		return true
	}
	return container.Imagem != "" && container.Imagem == referenciaExataPreparada(imagem)
}

func (c *config) conferirSubidaEncerradaParaRecuperacao(ctx context.Context, ex Executor, reg *registroAtualizacao) error {
	if !faseSubidaEmVoo(reg.Fase) {
		return nil
	}
	pendente, alvo, revisao := servicoPendenteDaSubida(c, reg)
	if pendente == "" {
		return falhaComDica(codigoRecusa, "estado_incerto", "A fase de subida em voo não identifica um serviço pendente; o bloqueio permanece.", "Preserve o estado e inspecione o daemon.")
	}
	rotuloAlvo := "candidato"
	if strings.HasPrefix(reg.Fase, "rollback_") {
		rotuloAlvo = "anterior"
	}
	servicos := []string{c.servicoAppLauncher()}
	switch reg.Fase {
	case faseSubidaWorkerIniciada, faseRollbackWorkerIniciada:
		if reg.WorkerEsperado || pendente != c.servicoAppLauncher() {
			servicos = append(servicos, pendente)
		}
	}
	visto := false
	for _, servico := range servicos {
		if servico == pendente {
			visto = true
		}
	}
	if !visto {
		servicos = append(servicos, pendente)
	}
	for _, servico := range servicos {
		if servico == "" {
			return falhaComDica(codigoRecusa, "estado_incerto", "A subida foi despachada sem um serviço de aplicação identificável; o bloqueio permanece.", "Confira a configuração do Compose e repita.")
		}
		ids, err := c.idsServicoTodos(ctx, ex, servico)
		if err != nil {
			return falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível inspecionar o serviço "+servico+" após a subida despachada; o bloqueio permanece.", "Confira o daemon Docker e repita.")
		}
		if len(ids) != 1 {
			return falhaComDica(codigoRecusa, "estado_incerto", "A subida despachada não tem um único contêiner identificável para o serviço "+servico+"; o bloqueio permanece.", "Aguarde o término da subida e comprove o estado antes de recuperar.")
		}
		container, err := c.inspecionarContainerDetalhado(ctx, ex, ids[0])
		if err != nil {
			return falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível comprovar o contêiner do serviço "+servico+" após a subida despachada; o bloqueio permanece.", "Confira o contêiner e repita.")
		}
		if container.ID != ids[0] || container.Labels[rotuloProjetoCompose] != c.Projeto || container.Labels[rotuloServicoCompose] != servico {
			return falhaComDica(codigoRecusa, "estado_incerto", "O contêiner do serviço "+servico+" não pertence ao projeto configurado após a subida despachada; o bloqueio permanece.", "Preserve o estado e inspecione o daemon.")
		}
		if container.Running {
			return falhaComDica(codigoRecusa, "escritores_ativos", fmt.Sprintf("O serviço %s precisa estar parado e drenado para a recuperação.", servico), "Pare o app e o worker e comprove a ausência de sessões ativas antes de repetir.")
		}
		if !c.containerCorrespondeImagem(container, alvo, revisao) {
			return falhaComDica(codigoRecusa, "estado_incerto", "A subida foi despachada e não há prova de partida do contêiner "+rotuloAlvo+" do serviço "+servico+"; o bloqueio permanece.", "Aguarde o término da subida e comprove o estado antes de recuperar.")
		}
		if err := c.conferirImagemPorID(ctx, ex, container.ImageID, alvo); err != nil {
			return falhaComDica(codigoRecusa, "estado_incerto", "A imagem do contêiner do serviço "+servico+" não foi confirmada como a "+rotuloAlvo+" após a subida despachada; o bloqueio permanece.", "Confira a imagem e repita.")
		}
		instante, ok := instanteInicio(container.StartedAt)
		if !ok || instante.IsZero() {
			return falhaComDica(codigoRecusa, "estado_incerto", "A subida foi despachada e o contêiner do serviço "+servico+" continua criado sem início comprovado; o bloqueio permanece.", "Aguarde o término da subida ou comprove o estado antes de recuperar.")
		}
		if servico == pendente {
			if _, ok := c.inicioComprovadoDaSubida(reg, servico, container); !ok {
				return falhaComDica(codigoRecusa, "estado_incerto", "O serviço "+servico+" não tem um novo contêiner iniciado após a intenção nem recibo conclusivo da subida; o bloqueio permanece.", "O reinício do mesmo contêiner sem recibo não comprova o término da subida pendente. Preserve o registro.")
			}
		}
	}
	return nil
}

func servicoPendenteDaSubida(c *config, reg *registroAtualizacao) (string, imagemPreparada, string) {
	switch reg.Fase {
	case faseSubidaAppIniciada:
		return c.servicoAppLauncher(), reg.Candidato.Imagem, reg.Candidato.Revisao
	case faseSubidaWorkerIniciada:
		return servicoWorkerAtualizacao, reg.Candidato.Imagem, reg.Candidato.Revisao
	case faseRollbackAppIniciada:
		return c.servicoAppLauncher(), imagemAtualRegistro(reg), reg.Atual.Revisao
	case faseRollbackWorkerIniciada:
		return servicoWorkerAtualizacao, imagemAtualRegistro(reg), reg.Atual.Revisao
	}
	return "", imagemPreparada{}, ""
}

func mesmaInstanciaSubida(a, b instanciaSubida) bool {
	return a.ID == b.ID && strings.TrimSpace(a.StartedAt) == strings.TrimSpace(b.StartedAt)
}

func (c *config) observarInstanciaSubidaEmExecucao(ctx context.Context, ex Executor, servico string) (instanciaSubida, error) {
	ids, err := c.idsServicoEmExecucao(ctx, ex, servico)
	if err != nil {
		return instanciaSubida{}, falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível inspecionar o serviço "+servico+" após a subida pendente; o bloqueio permanece.", "Confira o daemon Docker e repita.")
	}
	if len(ids) != 1 {
		return instanciaSubida{}, falhaComDica(codigoRecusa, "estado_incerto", "A subida pendente não tem um único contêiner em execução para o serviço "+servico+"; o bloqueio permanece.", "Aguarde o término comprovado da subida e repita.")
	}
	container, err := c.inspecionarContainerDetalhado(ctx, ex, ids[0])
	if err != nil {
		return instanciaSubida{}, falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível comprovar o contêiner do serviço "+servico+" após a subida pendente; o bloqueio permanece.", "Confira o contêiner e repita.")
	}
	if container.ID != ids[0] || container.Labels[rotuloProjetoCompose] != c.Projeto || container.Labels[rotuloServicoCompose] != servico || !container.Running {
		return instanciaSubida{}, falhaComDica(codigoRecusa, "estado_incerto", "O contêiner do serviço "+servico+" não pertence ao projeto configurado após a subida pendente; o bloqueio permanece.", "Preserve o estado e inspecione o daemon.")
	}
	return instanciaSubida{ID: container.ID, StartedAt: strings.TrimSpace(container.StartedAt)}, nil
}

func (c *config) conferirInstanciaSubidaEmExecucao(ctx context.Context, ex Executor, reg *registroAtualizacao, referencia *instanciaSubida) error {
	servico, alvo, revisao := servicoPendenteDaSubida(c, reg)
	if servico == "" {
		return falhaComDica(codigoRecusa, "estado_incerto", "A subida pendente não identifica um serviço verificável; o bloqueio permanece.", "Preserve o estado e inspecione o daemon.")
	}
	ids, err := c.idsServicoEmExecucao(ctx, ex, servico)
	if err != nil {
		return falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível inspecionar o serviço "+servico+" após a subida pendente; o bloqueio permanece.", "Confira o daemon Docker e repita.")
	}
	if len(ids) != 1 {
		return falhaComDica(codigoRecusa, "estado_incerto", "A subida pendente não tem um único contêiner em execução para o serviço "+servico+"; o bloqueio permanece.", "Aguarde o término comprovado da subida e repita.")
	}
	container, err := c.inspecionarContainerDetalhado(ctx, ex, ids[0])
	if err != nil {
		return falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível comprovar o contêiner do serviço "+servico+" após a subida pendente; o bloqueio permanece.", "Confira o contêiner e repita.")
	}
	if container.ID != ids[0] || container.Labels[rotuloProjetoCompose] != c.Projeto || container.Labels[rotuloServicoCompose] != servico || !container.Running {
		return falhaComDica(codigoRecusa, "estado_incerto", "O contêiner do serviço "+servico+" não pertence ao projeto configurado após a subida pendente; o bloqueio permanece.", "Preserve o estado e inspecione o daemon.")
	}
	observada := instanciaSubida{ID: container.ID, StartedAt: strings.TrimSpace(container.StartedAt)}
	if referencia != nil && !mesmaInstanciaSubida(*referencia, observada) {
		return falhaComDica(codigoRecusa, "estado_incerto", "A instância do serviço "+servico+" mudou desde a observação do banco; o bloqueio permanece.", "Repita a conciliação sem reiniciar o serviço.")
	}
	if !c.containerCorrespondeImagem(container, alvo, revisao) {
		return falhaComDica(codigoRecusa, "estado_incerto", "O contêiner do serviço "+servico+" não corresponde à imagem da subida pendente; o bloqueio permanece.", "Aguarde o término comprovado da subida e repita.")
	}
	if err := c.conferirImagemPorID(ctx, ex, container.ImageID, alvo); err != nil {
		return falhaComDica(codigoRecusa, "estado_incerto", "A imagem do contêiner do serviço "+servico+" não foi confirmada após a subida pendente; o bloqueio permanece.", "Confira a imagem e repita.")
	}
	if _, ok := c.inicioComprovadoDaSubida(reg, servico, container); !ok {
		return falhaComDica(codigoRecusa, "estado_incerto", "O serviço "+servico+" não tem um novo contêiner iniciado após a intenção nem recibo conclusivo da subida; o bloqueio permanece.", "O reinício do mesmo contêiner sem recibo não comprova o término da subida pendente. Preserve o registro.")
	}
	if container.Health != "healthy" {
		return falhaComDica(codigoRecusa, "estado_incerto", "A partida observada não está saudável; o bloqueio permanece.", "Aguarde a saúde do serviço e repita a conciliação.")
	}
	return nil
}

func (c *config) escritoresDrenados(ctx context.Context, ex Executor, reg *registroAtualizacao) error {
	caminhoRegistro := ""
	if _, caminho, _, falhaBloqueio := registroAtivo(c); falhaBloqueio == nil {
		caminhoRegistro = caminho
	}
	return c.escritoresDrenadosComRegistro(ctx, ex, reg, caminhoRegistro)
}

func (c *config) escritoresDrenadosComRegistro(ctx context.Context, ex Executor, reg *registroAtualizacao, caminhoRegistro string) error {
	if emAndamento, _, err := verificarTarefaMigracaoBloqueio(ctx, ex, c, reg); err != nil {
		return falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível inspecionar a tarefa de migração da transação.", "Preserve o estado até comprovar o término de qualquer tarefa avulsa.")
	} else if emAndamento {
		return falhaComDica(codigoRecusa, "migracao_em_andamento", "A tarefa de migração da transação ainda está em andamento ou criada sem desfecho.", "Aguarde o término comprovado da tarefa antes de recuperar.")
	}
	if faseSubidaEmVoo(reg.Fase) {
		if err := c.conferirSubidaEncerradaParaRecuperacao(ctx, ex, reg); err != nil {
			return err
		}
		reg.Fase = faseSubidaEncerrada
		reg.AtualizadoEm = agoraUTC()
		if caminhoRegistro == "" {
			return falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível registrar a prova de término da subida sem o caminho do registro.", "Preserve o estado e comprove o contêiner antes de repetir.")
		}
		if err := gravarRegistroAtualizacao(caminhoRegistro, reg, true); err != nil {
			return falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível registrar a prova de término da subida no journal.", "Preserve o estado e comprove o contêiner antes de repetir.")
		}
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

func revalidacaoConciliacaoIncerta(mensagem, dica string, causa error) *falha {
	f := falhaComDica(codigoRecusa, "estado_incerto", mensagem, dica)
	f.causa = causa
	return f
}

// Depois do SIM, nada do que sustenta a classificação pode ter mudado antes
// da gravação do desfecho.
func (c *config) revalidarConciliacaoConfirmada(ctx context.Context, ex Executor, reg *registroAtualizacao, extremo string, instanciaProva *instanciaSubida, oidRestaurado uint32) error {
	if extremo != "anterior" && extremo != "candidato" {
		return revalidacaoConciliacaoIncerta("A classificação confirmada não identifica um extremo seguro; o bloqueio permanece.", "Repita a conciliação.", nil)
	}
	if err := c.validarCompose(ctx, ex); err != nil {
		return revalidacaoConciliacaoIncerta("A configuração renderizada não foi revalidada depois da confirmação; o bloqueio permanece.", "Confira o Compose e repita a conciliação.", err)
	}
	ledger, _, err := c.consultarLedgerVivo(ctx, ex)
	if err != nil {
		return revalidacaoConciliacaoIncerta("Não foi possível reler o histórico vivo do banco depois da confirmação; o bloqueio permanece.", "Confira o serviço do banco e repita.", err)
	}
	for _, entrada := range ledger {
		if !entrada.Concluida {
			return falhaComDica(codigoRecusa, "migracao_em_andamento", "Há item de migração iniciado e não concluído no histórico do banco depois da confirmação; o bloqueio permanece.", "Aguarde o término comprovado e repita.")
		}
	}
	esperado := reg.LedgerEsperado
	if extremo == "anterior" {
		esperado = reg.LedgerAnterior
	}
	if !mesmoLedger(ledger, esperado) {
		return revalidacaoConciliacaoIncerta("O histórico de migrações mudou depois da confirmação; o bloqueio permanece.", "Repita a conciliação.", nil)
	}
	if err := consultarQuiescenciaBanco(ctx, ex, c); err != nil {
		if f, ok := err.(*falha); ok && f.motivo == "banco_nao_quiescente" {
			return f
		}
		return revalidacaoConciliacaoIncerta("Não foi possível revalidar a quiescência do banco depois da confirmação; o bloqueio permanece.", "Confira o serviço do banco e repita.", err)
	}
	if oidRestaurado != 0 {
		// Um ledger igual não identifica o banco promovido. Termine as consultas
		// ao banco antes da última inspeção dos serviços e da partida em prova.
		if err := conferirOidRestaurado(ctx, ex, c, oidRestaurado); err != nil {
			return revalidacaoConciliacaoIncerta("O banco vivo não foi confirmado como o destino restaurado depois do SIM; o bloqueio permanece.", "Confira o banco em uso antes de repetir.", err)
		}
	}
	var imagem imagemPreparada
	if extremo == "anterior" {
		if err := c.conferirExtremoPersistenteAntigo(reg); err != nil {
			return revalidacaoConciliacaoIncerta("A configuração persistente anterior não foi revalidada depois da confirmação; o bloqueio permanece.", "Confira os env-files e o estado do lançador e repita.", err)
		}
		imagem = imagemAtualRegistro(reg)
	} else {
		if err := c.conferirExtremoPersistenteCandidato(reg); err != nil {
			return revalidacaoConciliacaoIncerta("A configuração persistente da candidata não foi revalidada depois da confirmação; o bloqueio permanece.", "Confira os env-files e o estado do lançador e repita.", err)
		}
		imagem = reg.Candidato.Imagem
	}
	if err := c.conferirServicoAlvo(ctx, ex, c.servicoAppLauncher(), imagem); err != nil {
		return revalidacaoConciliacaoIncerta("A imagem ou a saúde do serviço da aplicação mudou depois da confirmação; o bloqueio permanece.", "Confira o serviço e repita a conciliação.", err)
	}
	if reg.WorkerEsperado {
		if err := c.conferirServicoAlvo(ctx, ex, servicoWorkerAtualizacao, imagem); err != nil {
			return revalidacaoConciliacaoIncerta("A imagem ou a saúde do worker mudou depois da confirmação; o bloqueio permanece.", "Confira o worker e repita a conciliação.", err)
		}
	}
	if faseSubidaEmVoo(reg.Fase) {
		if instanciaProva == nil {
			return revalidacaoConciliacaoIncerta("A subida pendente não tem instância observada para revalidar; o bloqueio permanece.", "Repita a conciliação.", nil)
		}
		if err := c.conferirInstanciaSubidaEmExecucao(ctx, ex, reg, instanciaProva); err != nil {
			return err
		}
	}
	return nil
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
	// A partida observada antes e depois das consultas ao banco precisa ser a
	// mesma; a ordenação entre intenção e partida fica na prova de término.
	var instanciaAntesBanco *instanciaSubida
	servicoObservadoBanco := ""
	if faseSubidaEmVoo(reg.Fase) {
		servico, _, _ := servicoPendenteDaSubida(cfg, reg)
		if servico == "" {
			return resposta{}, falhaComDica(codigoRecusa, "estado_incerto", "A fase de subida em voo não identifica um serviço pendente; o bloqueio permanece.", "Preserve o estado e inspecione o daemon.")
		}
		instancia, err := cfg.observarInstanciaSubidaEmExecucao(ctx, ex, servico)
		if err != nil {
			return resposta{}, err
		}
		instanciaAntesBanco = &instancia
		servicoObservadoBanco = servico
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
	var instanciaBanco *instanciaSubida
	if instanciaAntesBanco != nil {
		depois, err := cfg.observarInstanciaSubidaEmExecucao(ctx, ex, servicoObservadoBanco)
		if err != nil {
			return resposta{}, err
		}
		if !mesmaInstanciaSubida(*instanciaAntesBanco, depois) {
			return resposta{}, falhaComDica(codigoRecusa, "estado_incerto", "A instância do serviço "+servicoObservadoBanco+" mudou durante a conferência do banco; o bloqueio permanece.", "Repita a conciliação sem reiniciar o serviço.")
		}
		instanciaBanco = &depois
	}
	restauracao, backupRecuperacao := eventosRecuperacaoParaConciliacao(reg.Eventos)
	backupRecuperacaoConferido := false
	if backupRecuperacao != nil {
		if err := verificarEventoBackupRecuperacao(ctx, ex, cfg, backupRecuperacao); err == nil {
			backupRecuperacaoConferido = true
		}
	}
	restauracaoConferida := false
	if restauracao != nil && backupRecuperacaoConferido {
		if err := verificarEventoRestauracao(ctx, ex, cfg, restauracao); err == nil {
			conjuntoAnterior := restauracao.Conjunto == reg.Backup.Conjunto && restauracao.ManifestoSha256 == reg.Backup.ManifestoSha256
			conjuntoRecuperacao := backupRecuperacao != nil &&
				restauracao.Conjunto == backupRecuperacao.Conjunto &&
				restauracao.ManifestoSha256 == backupRecuperacao.ManifestoSha256 &&
				restauracao.MembroSha256 == backupRecuperacao.MembroSha256
			if conjuntoAnterior || conjuntoRecuperacao {
				restauracaoConferida = true
			}
		}
	}
	if err := verificarBackupTransacaoComProvaRemota(ctx, ex, cfg, reg.Backup, restauracaoConferida && backupRecuperacaoConferido); err != nil {
		return resposta{}, falhaComDica(codigoRecusa, "estado_incerto", "O backup pré-atualização não pôde ser reconferido; o bloqueio permanece.", "Preserve o backup e o registro; verifique local e remoto antes de conciliar.")
	}
	atual, err := cfg.descobrirEstadoAtual(ctx, ex)
	if err != nil {
		return resposta{}, falhaComDica(codigoRecusa, "estado_incerto", "Não foi possível comprovar um aplicativo saudável; o bloqueio permanece.", "Inspecione o app, o worker e o banco antes de conciliar.")
	}
	operador := operadorLogico()
	evidencias := []string{"backup " + reg.Backup.Conjunto + " conferido"}
	classificacao := ""
	extremoClassificado := ""
	var oidRestaurado uint32
	oldImagem := imagemAtualRegistro(reg)
	oldValido := atual.Revisao == reg.Atual.Revisao && atual.ImagemID == reg.Atual.ImagemID &&
		mesmoLedger(ledgerAtual, reg.LedgerAnterior)
	if oldValido {
		if err := cfg.conferirExtremoPersistenteAntigo(reg); err != nil {
			oldValido = false
		}
	}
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
		if err := cfg.conferirExtremoPersistenteCandidato(reg); err != nil {
			candidatoValido = false
		}
	}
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
	if backupRecuperacaoConferido && backupRecuperacao != nil {
		evidencias = append(evidencias, "backup de recuperação "+backupRecuperacao.Conjunto+" conferido")
	}
	if restauracaoConferida && restauracao != nil {
		evidencias = append(evidencias, "restauração "+restauracao.Conjunto+" conferida", "destino restaurado em uso")
	}
	provaSubidaPendente := false
	if faseSubidaEmVoo(reg.Fase) {
		prova := false
		if reg.Fase == faseSubidaAppIniciada || reg.Fase == faseSubidaWorkerIniciada {
			prova = candidatoValido
		} else {
			prova = oldValido
		}
		if !prova {
			return resposta{}, falhaComDica(codigoRecusa, "estado_incerto", "A subida já foi despachada e não há prova de término compatível com o destino; o bloqueio permanece.", "Aguarde o término comprovado da subida e repita a conciliação.")
		}
		if err := cfg.conferirInstanciaSubidaEmExecucao(ctx, ex, reg, instanciaBanco); err != nil {
			return resposta{}, err
		}
		provaSubidaPendente = true
	}
	if restauracaoConferida && backupRecuperacaoConferido && (oldValido || candidatoValido) {
		classificacao = "recuperada"
		oidRestaurado = restauracao.OidRestaurado
		if oldValido {
			extremoClassificado = "anterior"
			evidencias = append(evidencias, "app anterior íntegro e saudável", "ledger igual ao estado anterior")
		} else {
			extremoClassificado = "candidato"
			evidencias = append(evidencias, "app candidato íntegro e saudável", "ledger igual ao estado esperado")
		}
	}
	if classificacao == "" && oldValido && len(reg.Eventos) == 0 {
		classificacao = "abortada_sem_efeito"
		extremoClassificado = "anterior"
		evidencias = append(evidencias, "app anterior íntegro e saudável", "ledger igual ao estado anterior")
	}
	if classificacao == "" && candidatoValido && len(reg.Eventos) == 0 {
		classificacao = "aplicada_confirmada"
		extremoClassificado = "candidato"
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
		if err := cfg.revalidarConciliacaoConfirmada(ctx, ex, reg, extremoClassificado, instanciaBanco, oidRestaurado); err != nil {
			return resposta{}, err
		}
	}
	reg.Decisao = classificacao
	reg.Evidencias = evidencias
	reg.Operador = operador
	if provaSubidaPendente {
		reg.Fase = faseSubidaEncerrada
		reg.AtualizadoEm = agoraUTC()
	}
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
