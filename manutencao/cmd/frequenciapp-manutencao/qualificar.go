// Qualificação descartável do intervalo de migrações entre revisões.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"time"
)

const (
	imagemPostgresQualificacao = "postgres:17-bookworm@sha256:665dc7b37ac52a17e298511414c21d23ffa4e6a6ef6225b3e5d59c7afb35e994"
	sqlLedgerQualificacao      = `SELECT coalesce(json_agg(json_build_object('nome', migration_name, 'checksum', checksum, 'concluida', (finished_at IS NOT NULL AND rolled_back_at IS NULL)) ORDER BY migration_name), '[]') FROM public._prisma_migrations WHERE rolled_back_at IS NULL;`
	rotuloQualificacao         = "frequenciapp.qualificacao"
)

type etapaQualificacao struct {
	motivo   string
	mensagem string
}

func (e *etapaQualificacao) Error() string { return e.mensagem }

func novaEtapa(motivo, mensagem string) error {
	return &etapaQualificacao{motivo: motivo, mensagem: mensagem}
}

func assinaturaExecutor() string {
	return fmt.Sprintf("frequenciapp-manutencao %s revisao %s", versaoBinario, revisao)
}

func prepararDiretorioQualificacoes(cfg *config) error {
	diretorio := diretorioQualificacoes(cfg)
	if err := exigirDiretorioEstadoPrivado("qualificacoes", diretorio); err != nil {
		if !os.IsNotExist(err) {
			return err
		}
		if err := os.Mkdir(diretorio, 0o700); err != nil && !os.IsExist(err) {
			return novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível preparar o diretório de qualificações.")
		}
		if err := exigirDiretorioEstadoPrivado("qualificacoes", diretorio); err != nil {
			return err
		}
	}
	return sincronizarDiretorio(cfg.DiretorioEstado)
}

func comandoAtualizarQualificar(ctx context.Context, ex Executor, op *opcoes) (resposta, error) {
	caminho, err := op.caminhoConfig()
	if err != nil {
		return resposta{}, err
	}
	cfg, err := carregarConfig(caminho)
	if err != nil {
		return resposta{}, err
	}
	if bloqueio := recusarEstadoBloqueado(cfg); bloqueio != nil {
		return resposta{}, bloqueio
	}
	guarda, err := travar(cfg)
	if err != nil {
		return resposta{}, err
	}
	defer guarda.liberar()
	if bloqueio := recusarEstadoBloqueado(cfg); bloqueio != nil {
		return resposta{}, bloqueio
	}
	contexto, err := descobrirContextoAtualizacao(ctx, ex, cfg)
	if err != nil {
		return resposta{}, err
	}
	if !contexto.ledgerVivoCompativel {
		return resposta{}, falhaComDica(codigoRecusa, "ledger_incompativel", "O histórico de migrações do banco não corresponde à revisão instalada.", "Confira o histórico do banco antes de repetir a qualificação.")
	}
	if contexto.plano.SemMudanca {
		return respostaOk("atualizar qualificar", "A instalação já está na revisão candidata; qualificação não é necessária.", map[string]any{
			"qualificacao": qualificacaoPlano{Exigida: false, Estado: "nao_exigida"},
		}), nil
	}
	if !contexto.plano.Qualificacao.Exigida {
		return respostaOk("atualizar qualificar", "Nenhuma migração nova; qualificação não é necessária.", map[string]any{
			"qualificacao": contexto.plano.Qualificacao,
		}), nil
	}
	if contexto.plano.PreparacaoNecessaria || !contexto.alvo.Imagem.Preparada || contexto.preparado == nil ||
		!regexDigestImagem.MatchString(contexto.alvo.Imagem.Identidade) {
		return resposta{}, falhaComDica(codigoRecusa, "preparacao_necessaria", "A imagem candidata precisa estar preparada antes da qualificação.", "Execute atualizar preparar e repita.")
	}
	if !contexto.migracoesConhecidas {
		return resposta{}, falhaComDica(codigoRecusa, "migracoes_desconhecidas", "As migrações do intervalo não puderam ser conferidas nos objetos Git locais.", "Atualize os objetos Git da revisão candidata e repita.")
	}
	caminhoEvidencia, evidencia, err := executarFluxoQualificacao(ctx, ex, cfg, contexto, false)
	if err != nil {
		return resposta{}, err
	}
	return respostaOk("atualizar qualificar", "Migrações qualificadas em banco descartável; evidência gravada.", map[string]any{
		"qualificacao": evidencia,
		"caminho":      caminhoEvidencia,
	}), nil
}

func executarFluxoQualificacao(ctx context.Context, ex Executor, cfg *config, contexto *contextoAtualizacao, vincularConfiguracao bool) (string, *evidenciaQualificacao, error) {
	if err := prepararDiretorioEstado(cfg); err != nil {
		return "", nil, err
	}
	if err := prepararDiretorioQualificacoes(cfg); err != nil {
		return "", nil, err
	}
	caminhoEvidencia := caminhoEvidenciaQualificacao(cfg, contexto.atual.Revisao, contexto.alvo.Imagem.Identidade)
	evidencia, err := executarQualificacao(ctx, ex, cfg, contexto)
	if evidencia != nil && vincularConfiguracao {
		evidencia.ConfiguracaoSha256 = hashConfiguracaoAtualizacao(cfg)
	}
	if evidencia != nil {
		dados, erroSerializacao := json.MarshalIndent(evidencia, "", "  ")
		if erroSerializacao != nil {
			return "", nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível serializar a evidência de qualificação.")
		}
		if erroEscrita := escreverArquivoAtomico(caminhoEvidencia, append(dados, '\n'), 0o600, true); erroEscrita != nil {
			return "", nil, erroEscrita
		}
	}
	return caminhoEvidencia, evidencia, err
}

func ambienteQualificacao(extras ...string) []string {
	return append(ambienteCompose(), extras...)
}

func (c *config) executarDockerQualificacao(ctx context.Context, ex Executor, extras []string, stdout, stderr io.Writer, args ...string) error {
	return ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        args,
		Dir:         c.DiretorioCompose,
		Env:         ambienteQualificacao(extras...),
		Stdout:      stdout,
		Stderr:      stderr,
		SemTerminal: true,
	})
}

func executarQualificacao(ctx context.Context, ex Executor, cfg *config, contexto *contextoAtualizacao) (*evidenciaQualificacao, error) {
	evidencia := &evidenciaQualificacao{
		Esquema:             1,
		Estado:              "aprovada",
		RevisaoInstalada:    contexto.atual.Revisao,
		RevisaoCandidata:    contexto.alvo.Revisao,
		OrigemImagem:        contexto.alvo.Imagem.OrigemImagem,
		IdentidadeCandidata: contexto.alvo.Imagem.Identidade,
		Migracoes:           append([]migracaoEvidencia(nil), contexto.migracoes...),
		LedgerFingerprint:   contexto.ledgerFingerprint,
	}
	var log bytes.Buffer
	novoToken, err := novoTokenControle()
	if err != nil {
		return nil, novaFalha(codigoOperacional, "falha_operacional", "Não foi possível identificar o ensaio de qualificação.")
	}
	token := novoToken
	nomeRede := "frequenciapp-qualif-rede-" + token
	nomeBanco := "frequenciapp-qualif-pg-" + token
	usuario := "qualificacao"
	senha, err := novoTokenControle()
	if err != nil {
		return nil, novaFalha(codigoOperacional, "falha_operacional", "Não foi possível preparar a credencial descartável do ensaio.")
	}
	banco := "qualificacao"
	limpar := func() error {
		ctxLimpeza, cancelar := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancelar()
		var problemas []string
		var lista bytes.Buffer
		var stderr bytes.Buffer
		if err := cfg.executarDockerQualificacao(ctxLimpeza, ex, nil, &lista, &stderr,
			"ps", "-aq", "--no-trunc", "--filter", "label="+rotuloQualificacao+"="+token); err != nil {
			problemas = append(problemas, "não foi possível listar os contêineres do ensaio")
		} else {
			ids := strings.Fields(lista.String())
			for _, id := range ids {
				if !regexSha256.MatchString(id) {
					problemas = append(problemas, "identificador de contêiner do ensaio inválido")
					continue
				}
				if err := cfg.executarDockerQualificacao(ctxLimpeza, ex, nil, io.Discard, &stderr, "rm", "-f", id); err != nil {
					problemas = append(problemas, "não foi possível remover um contêiner do ensaio")
				}
			}
		}
		var listaRedes, erroListaRedes bytes.Buffer
		if err := cfg.executarDockerQualificacao(ctxLimpeza, ex, nil, &listaRedes, &erroListaRedes,
			"network", "ls", "-q", "--no-trunc", "--filter", "label="+rotuloQualificacao+"="+token); err != nil {
			problemas = append(problemas, "não foi possível listar as redes do ensaio")
		} else {
			for _, id := range strings.Fields(listaRedes.String()) {
				if !regexSha256.MatchString(id) {
					problemas = append(problemas, "identificador de rede do ensaio inválido")
					continue
				}
				var stderrRede bytes.Buffer
				if err := cfg.executarDockerQualificacao(ctxLimpeza, ex, nil, io.Discard, &stderrRede, "network", "rm", id); err != nil {
					texto := strings.ToLower(stderrRede.String())
					if !strings.Contains(texto, "not found") && !strings.Contains(texto, "no such network") {
						problemas = append(problemas, "não foi possível remover uma rede do ensaio")
					}
				}
			}
		}
		var restantes, redes bytes.Buffer
		if err := cfg.executarDockerQualificacao(ctxLimpeza, ex, nil, &restantes, io.Discard,
			"ps", "-aq", "--no-trunc", "--filter", "label="+rotuloQualificacao+"="+token); err != nil || strings.TrimSpace(restantes.String()) != "" {
			problemas = append(problemas, "restaram contêineres do ensaio")
		}
		if err := cfg.executarDockerQualificacao(ctxLimpeza, ex, nil, &redes, io.Discard,
			"network", "ls", "-q", "--no-trunc", "--filter", "label="+rotuloQualificacao+"="+token); err != nil || strings.TrimSpace(redes.String()) != "" {
			problemas = append(problemas, "restaram redes do ensaio")
		}
		if len(problemas) > 0 {
			return novaEtapa("limpeza", strings.Join(problemas, "; "))
		}
		return nil
	}
	executar := func() error {
		if _, ok, err := cfg.inspecionarImagem(ctx, ex, imagemPostgresQualificacao); err != nil {
			return novaEtapa("postgres", "Não foi possível conferir a imagem PostgreSQL fixada do ensaio.")
		} else if !ok {
			if err := cfg.puxarImagemExata(ctx, ex, imagemPostgresQualificacao); err != nil {
				return novaEtapa("postgres", "Não foi possível obter a imagem PostgreSQL fixada do ensaio.")
			}
		}
		var saida, erroSaida bytes.Buffer
		if err := cfg.executarDockerQualificacao(ctx, ex, nil, &saida, &erroSaida,
			"network", "create", "--internal", "--label", rotuloQualificacao+"="+token, nomeRede); err != nil {
			return novaEtapa("rede", "Não foi possível criar a rede isolada do ensaio.")
		}
		saida.Reset()
		erroSaida.Reset()
		extras := []string{"POSTGRES_PASSWORD=" + senha}
		if err := cfg.executarDockerQualificacao(ctx, ex, extras, &saida, &erroSaida,
			"run", "-d", "--pull=never", "--name", nomeBanco, "--label", rotuloQualificacao+"="+token,
			"--network", nomeRede, "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
			"--pids-limit", "64", "--cpus", "1", "--memory", "512m", "--user", "999:999",
			"--tmpfs", "/var/lib/postgresql/data:rw,nosuid,nodev,noexec,uid=999,gid=999,mode=0700,size=256m",
			"--tmpfs", "/var/run/postgresql:rw,nosuid,nodev,noexec,uid=999,gid=999,mode=0700,size=4m",
			"--tmpfs", "/tmp:rw,nosuid,nodev,noexec,mode=1777,size=16m",
			"--env", "POSTGRES_DB="+banco, "--env", "POSTGRES_USER="+usuario, "--env", "POSTGRES_PASSWORD",
			imagemPostgresQualificacao, "postgres", "-c", "lock_timeout=5s", "-c", "statement_timeout=30s"); err != nil {
			return novaEtapa("postgres", "Não foi possível iniciar o PostgreSQL descartável do ensaio.")
		}
		if !regexSha256.MatchString(strings.TrimSpace(saida.String())) {
			return novaEtapa("postgres", "O PostgreSQL descartável não informou um identificador válido.")
		}
		if err := aguardarPostgresQualificacao(ctx, ex, cfg, nomeBanco, usuario, senha, banco); err != nil {
			return err
		}
		imagemBase := contexto.atual.ImagemID
		if !regexDigestImagem.MatchString(imagemBase) {
			return novaEtapa("base", "A imagem em execução não tem um identificador exato para o ensaio.")
		}
		esperadasBase, err := migracoesDaRevisao(ctx, cfg.DiretorioCompose, contexto.atual.Revisao)
		if err != nil {
			return novaEtapa("base", "Não foi possível conferir a árvore de migrações da revisão instalada.")
		}
		imagemCandidata := contexto.preparado.Imagem.Identidade
		if contexto.preparado.Imagem.OrigemImagem == "registro" {
			imagemCandidata = baseRepositorioImagem(contexto.preparado.Imagem.Referencia) + "@" + contexto.preparado.Imagem.Identidade
		}
		if _, err := rodarMigradorQualificacao(ctx, ex, cfg, &log, "base", imagemBase, nomeRede, nomeBanco, usuario, senha, banco, token); err != nil {
			return etapaQualificacaoComPadrao("base", "A aplicação das migrações da revisão instalada falhou no ensaio.", err)
		}
		ledgerBase, err := consultarLedgerQualificacao(ctx, ex, cfg, nomeBanco, usuario, banco)
		if err != nil {
			return err
		}
		if err := conferirLedgerBase(ledgerBase, esperadasBase); err != nil {
			return err
		}
		if _, err := rodarMigradorQualificacao(ctx, ex, cfg, &log, "intervalo", imagemCandidata, nomeRede, nomeBanco, usuario, senha, banco, token); err != nil {
			return etapaQualificacaoComPadrao("intervalo", "A aplicação das migrações da candidata falhou no ensaio.", err)
		}
		ledgerDepois, err := consultarLedgerQualificacao(ctx, ex, cfg, nomeBanco, usuario, banco)
		if err != nil {
			return err
		}
		if err := conferirLedgerIntervalo(ledgerBase, ledgerDepois, contexto.migracoes); err != nil {
			return err
		}
		resultadoIdempotente, err := rodarMigradorQualificacao(ctx, ex, cfg, &log, "idempotencia", imagemCandidata, nomeRede, nomeBanco, usuario, senha, banco, token)
		if err != nil {
			return etapaQualificacaoComPadrao("idempotencia", "A segunda aplicação das migrações da candidata falhou no ensaio.", err)
		}
		if !strings.Contains(resultadoIdempotente, "Banco já está na última revisão.") {
			return novaEtapa("idempotencia", "A segunda aplicação da candidata não confirmou a base já atualizada.")
		}
		ledgerFinal, err := consultarLedgerQualificacao(ctx, ex, cfg, nomeBanco, usuario, banco)
		if err != nil {
			return err
		}
		if !mesmoLedger(ledgerDepois, ledgerFinal) {
			return novaEtapa("ledger_divergente", "O histórico de migrações mudou na segunda aplicação idempotente.")
		}
		return nil
	}
	erroEnsaio := executar()
	erroLimpeza := limpar()
	evidencia.Executor = assinaturaExecutor()
	evidencia.CriadoEm = time.Now().UTC().Format(time.RFC3339)
	evidencia.HashLog = hashBytes(log.Bytes())
	if erroEnsaio == nil && erroLimpeza != nil {
		evidencia.Estado = "reprovada"
		evidencia.Motivo = "limpeza"
		mensagem := erroLimpeza.Error()
		if etapa, ok := erroLimpeza.(*etapaQualificacao); ok {
			mensagem = etapa.mensagem
		}
		return evidencia, falhaComDica(codigoOperacional, "qualificacao_reprovada", mensagem, "Confira os contêineres e as redes do ensaio antes de repetir.")
	}
	if erroEnsaio != nil {
		evidencia.Estado = "reprovada"
		motivo := "falha_operacional"
		mensagem := erroEnsaio.Error()
		if etapa, ok := erroEnsaio.(*etapaQualificacao); ok {
			motivo = etapa.motivo
			mensagem = etapa.mensagem
		}
		evidencia.Motivo = motivo
		if erroLimpeza != nil {
			if etapaLimpeza, ok := erroLimpeza.(*etapaQualificacao); ok {
				mensagem += " Limpeza: " + etapaLimpeza.mensagem
			} else {
				mensagem += " Limpeza: " + erroLimpeza.Error()
			}
		}
		return evidencia, falhaComDica(codigoOperacional, "qualificacao_reprovada", mensagem, "Confira as migrações, as imagens e o log do ensaio; a aplicação continua retida.")
	}
	return evidencia, nil
}

func aguardarPostgresQualificacao(ctx context.Context, ex Executor, cfg *config, nome, usuario, senha, banco string) error {
	prazo := time.Now().Add(60 * time.Second)
	extras := []string{"PGPASSWORD=" + senha}
	for {
		if err := ctx.Err(); err != nil {
			return novaEtapa("postgres", "O ensaio foi cancelado antes de o PostgreSQL ficar pronto.")
		}
		var saida, erroSaida bytes.Buffer
		err := cfg.executarDockerQualificacao(ctx, ex, extras, &saida, &erroSaida,
			"exec", "--user", "postgres", "--env", "PGPASSWORD", nome, "psql",
			"-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", "5432",
			"-U", usuario, "-d", banco, "-c", "SELECT 1")
		if err == nil && strings.TrimSpace(saida.String()) == "1" {
			return nil
		}
		if time.Now().After(prazo) {
			return novaEtapa("postgres", "O PostgreSQL descartável não ficou pronto no prazo.")
		}
		select {
		case <-ctx.Done():
			return novaEtapa("postgres", "O ensaio foi cancelado antes de o PostgreSQL ficar pronto.")
		case <-time.After(500 * time.Millisecond):
		}
	}
}

func etapaQualificacaoComPadrao(fase, mensagem string, err error) error {
	if etapa, ok := err.(*etapaQualificacao); ok {
		return etapa
	}
	return novaEtapa(fase, mensagem)
}

func rodarMigradorQualificacao(ctx context.Context, ex Executor, cfg *config, log *bytes.Buffer, fase, imagem, nomeRede, nomePg, usuario, senha, banco, token string) (string, error) {
	if _, existe, err := cfg.inspecionarImagem(ctx, ex, imagem); err != nil {
		return "", novaEtapa(fase, "Não foi possível conferir a imagem do migrador antes do ensaio.")
	} else if !existe {
		return "", novaEtapa(fase, "A imagem do migrador não está disponível localmente; a obtenção automática não é permitida.")
	}
	urlBanco := fmt.Sprintf("postgresql://%s:%s@%s:5432/%s?schema=public", usuario, senha, nomePg, banco)
	var saida, erroSaida bytes.Buffer
	err := cfg.executarDockerQualificacao(ctx, ex, []string{"DIRECT_URL=" + urlBanco}, &saida, &erroSaida,
		"run", "--rm", "--pull=never", "--label", rotuloQualificacao+"="+token,
		"--network", nomeRede, "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
		"--user", "node", "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,mode=1777,size=16m",
		"--entrypoint", "node", "--env", "DIRECT_URL", imagem, "/app/docker/app/migrar.mjs")
	combinado := saida.String() + erroSaida.String()
	fmt.Fprintf(log, "[%s]\n%s\n", fase, combinado)
	if err != nil {
		return combinado, err
	}
	return combinado, nil
}

func consultarLedgerQualificacao(ctx context.Context, ex Executor, cfg *config, nomePg, usuario, banco string) ([]ledgerEntrada, error) {
	var saida, erroSaida bytes.Buffer
	if err := cfg.executarDockerQualificacao(ctx, ex, nil, &saida, &erroSaida,
		"exec", "--user", "postgres", nomePg, "psql", "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1",
		"-U", usuario, "-d", banco, "-c", sqlLedgerQualificacao); err != nil {
		return nil, novaEtapa("ledger", "Não foi possível consultar o histórico de migrações do banco descartável.")
	}
	texto := strings.TrimSpace(saida.String())
	if texto == "" {
		return nil, novaEtapa("ledger", "O banco descartável não devolveu o histórico de migrações.")
	}
	var entradas []ledgerEntrada
	if err := json.Unmarshal([]byte(texto), &entradas); err != nil {
		return nil, novaEtapa("ledger", "O histórico de migrações do banco descartável é inválido.")
	}
	for _, entrada := range entradas {
		if !regexMigracao.MatchString(entrada.Nome) || !validarSha256(entrada.Checksum) {
			return nil, novaEtapa("ledger", "O histórico de migrações do banco descartável contém um registro inválido.")
		}
	}
	sortLedger(entradas)
	return entradas, nil
}

func conferirLedgerBase(base []ledgerEntrada, esperadas []migracaoEvidencia) error {
	if len(base) != len(esperadas) {
		return novaEtapa("ledger_divergente", "O histórico da base instalada no ensaio diverge da revisão em execução.")
	}
	for i, esperada := range esperadas {
		if base[i].Nome != esperada.Nome || base[i].Checksum != esperada.Sha256 || !base[i].Concluida {
			return novaEtapa("ledger_divergente", "O histórico da base instalada no ensaio diverge da revisão em execução.")
		}
	}
	return nil
}

func conferirLedgerIntervalo(base, final []ledgerEntrada, esperadas []migracaoEvidencia) error {
	if len(final) != len(base)+len(esperadas) || len(final) < len(base) {
		return novaEtapa("ledger_divergente", "O histórico final do ensaio não corresponde ao prefixo mais o intervalo esperado.")
	}
	for i := range base {
		if final[i] != base[i] || !base[i].Concluida {
			return novaEtapa("ledger_divergente", "O prefixo do histórico do ensaio divergiu da revisão instalada.")
		}
	}
	for i, esperada := range esperadas {
		atual := final[len(base)+i]
		if atual.Nome != esperada.Nome || atual.Checksum != esperada.Sha256 || !atual.Concluida {
			return novaEtapa("ledger_divergente", "O intervalo aplicado no ensaio diverge das migrações esperadas.")
		}
	}
	return nil
}

func mesmoLedger(a, b []ledgerEntrada) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
