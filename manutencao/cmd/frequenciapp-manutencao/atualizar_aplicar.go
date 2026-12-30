// Aplicação assistida da atualização, com backup prévio, journal, migrador avulso e bloqueio seguro.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

const (
	formatoInspectContainerDetalhado = "{{.Id}}\n{{.Image}}\n{{.Config.Image}}\n{{.State.Running}}\n{{if .Config}}{{if .Config.Labels}}{{json .Config.Labels}}{{else}}null{{end}}{{else}}null{{end}}\n{{if .Config}}{{if .Config.Env}}{{json .Config.Env}}{{else}}null{{end}}{{else}}null{{end}}\n{{.State.StartedAt}}\n{{if .State.Health}}{{.State.Health.Status}}{{else}}sem-healthcheck{{end}}"
	formatoInspectTarefaMigracao     = "{{.Id}}\n{{.Image}}\n{{.State.Status}}\n{{.State.ExitCode}}\n{{.State.StartedAt}}\n{{.HostConfig.RestartPolicy.Name}}\n{{.Config.Image}}"
	formatoRedesContainer            = "{{range $nome, $_ := .NetworkSettings.Networks}}{{$nome}}\n{{end}}"
	tempoEsperaMigrador              = 300 * time.Millisecond
	faseSubidaAppIniciada            = "subida_app_iniciada"
	faseSubidaAppConcluida           = "subida_app_concluida"
	faseSubidaAppNaoIniciada         = "subida_app_nao_iniciada"
	faseSubidaWorkerIniciada         = "subida_worker_iniciada"
	faseSubidaWorkerConcluida        = "subida_worker_concluida"
	faseSubidaWorkerNaoIniciada      = "subida_worker_nao_iniciada"
	faseRollbackAppIniciada          = "rollback_app_iniciada"
	faseRollbackAppConcluida         = "rollback_app_concluida"
	faseRollbackAppNaoIniciada       = "rollback_app_nao_iniciada"
	faseRollbackWorkerIniciada       = "rollback_worker_iniciada"
	faseRollbackWorkerConcluida      = "rollback_worker_concluida"
	faseRollbackWorkerNaoIniciada    = "rollback_worker_nao_iniciada"
	faseSubidaEncerrada              = "subida_encerrada"
)

func faseSubidaEmVoo(fase string) bool {
	switch fase {
	case faseSubidaAppIniciada, faseSubidaWorkerIniciada, faseRollbackAppIniciada, faseRollbackWorkerIniciada:
		return true
	default:
		return false
	}
}

var regexRedeDocker = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]*$`)

type infoContainerDetalhado struct {
	infoContainer
	StartedAt string
	Health    string
}

type infoTarefaMigracao struct {
	ID            string
	ImageID       string
	Status        string
	ExitCode      string
	StartedAt     string
	RestartPolicy string
	Imagem        string
}

func instanteInicio(valor string) (time.Time, bool) {
	if strings.TrimSpace(valor) == "" {
		return time.Time{}, false
	}
	instante, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(valor))
	if err != nil {
		return time.Time{}, false
	}
	return instante, true
}

func tarefaCriadaSemInicio(tarefa *infoTarefaMigracao) bool {
	if tarefa == nil || tarefa.Status != "created" {
		return false
	}
	instante, ok := instanteInicio(tarefa.StartedAt)
	return ok && instante.IsZero()
}

func referenciaExataPreparada(imagem imagemPreparada) string {
	if imagem.OrigemImagem == "registro" {
		return baseRepositorioImagem(imagem.Referencia) + "@" + imagem.Identidade
	}
	return imagem.Referencia
}

func referenciaExataAlvo(imagem imagemReferencia) string {
	if imagem.OrigemImagem == "registro" {
		return baseRepositorioImagem(imagem.Referencia) + "@" + imagem.Identidade
	}
	return imagem.Referencia
}

func (c *config) extrasImagem(appRef, backupRef, revisao string) []string {
	extras := []string{"APP_IMAGEM=" + appRef}
	if backupRef != "" {
		extras = append(extras, "APP_IMAGEM_BACKUP="+backupRef)
	}
	if revisao != "" {
		extras = append(extras, "COMMIT_SHA="+revisao)
	}
	return extras
}

func (c *config) inspecionarContainerDetalhado(ctx context.Context, ex Executor, id string) (*infoContainerDetalhado, error) {
	var saida, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        []string{"inspect", "--format", formatoInspectContainerDetalhado, id},
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &saida,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	if err != nil {
		return nil, classificarErroImagem(err, stderr.String(), "Não foi possível inspecionar o estado do contêiner.")
	}
	linhas := textoLinhas(saida.String())
	if len(linhas) != 8 {
		return nil, novaFalha(codigoOperacional, "falha_imagem", "A inspeção do estado do contêiner devolveu um formato inesperado.")
	}
	info := &infoContainerDetalhado{
		infoContainer: infoContainer{
			ID:      strings.TrimSpace(linhas[0]),
			ImageID: strings.TrimSpace(linhas[1]),
			Imagem:  strings.TrimSpace(linhas[2]),
			Running: strings.TrimSpace(linhas[3]) == "true",
		},
		StartedAt: strings.TrimSpace(linhas[6]),
		Health:    strings.TrimSpace(linhas[7]),
	}
	if !regexSha256.MatchString(info.ID) || !regexDigestImagem.MatchString(info.ImageID) {
		return nil, novaFalha(codigoUso, "instalacao_incompativel", "O contêiner inspecionado tem identidade inválida.")
	}
	if err := json.Unmarshal([]byte(linhas[4]), &info.Labels); err != nil && strings.TrimSpace(linhas[4]) != "null" {
		return nil, novaFalha(codigoOperacional, "falha_imagem", "Os rótulos do contêiner são inválidos.")
	}
	if err := json.Unmarshal([]byte(linhas[5]), &info.Env); err != nil && strings.TrimSpace(linhas[5]) != "null" {
		return nil, novaFalha(codigoOperacional, "falha_imagem", "As variáveis do contêiner são inválidas.")
	}
	info.Revisao = info.Labels[rotuloRevisaoImagem]
	if info.Revisao == "" {
		for _, entrada := range info.Env {
			if valor, ok := strings.CutPrefix(entrada, "COMMIT_SHA="); ok {
				info.Revisao = valor
				break
			}
		}
	}
	return info, nil
}

func (c *config) idsServicoTodos(ctx context.Context, ex Executor, servico string) ([]string, error) {
	var saida, stderr bytes.Buffer
	if err := c.executarCompose(ctx, ex, nil, &saida, &stderr, "ps", "-q", "--all", "--no-trunc", servico); err != nil {
		return nil, classificarErroCompose(err, stderr.String(), "Não foi possível consultar o serviço no daemon.")
	}
	ids := make([]string, 0)
	for _, campo := range strings.Fields(saida.String()) {
		if !regexSha256.MatchString(campo) {
			return nil, novaFalha(codigoUso, "instalacao_incompativel", "O identificador do contêiner do serviço é inválido.")
		}
		ids = append(ids, campo)
	}
	return ids, nil
}

func conferirDestinoMigradorModelo(modelo *modeloCompose, servico string, esperado destinoMigrador) error {
	ambiente := ambienteServicoDoModelo(modelo, servico)
	destino, err := destinoMigradorDoMapa(ambiente)
	if err != nil {
		return err
	}
	if destino != esperado {
		return falhaComDica(codigoRecusa, "destino_migracao_divergente", "O destino do migrador na configuração renderizada diverge do PostgreSQL protegido pelo backup.", "Corrija DIRECT_URL e DATABASE_URL renderizados antes de aplicar.")
	}
	return nil
}

func (c *config) validarComposeAlvo(ctx context.Context, ex Executor, appRef, backupRef, revisao string) (*modeloCompose, error) {
	extras := c.extrasImagem(appRef, backupRef, revisao)
	var saida, stderr bytes.Buffer
	if err := c.executarComposeComAmbiente(ctx, ex, []string{"backup"}, extras, nil, &saida, &stderr, "config", "--format", "json"); err != nil {
		return nil, classificarErroCompose(err, stderr.String(), "A configuração renderizada do Compose não é válida para a candidata.")
	}
	var modelo modeloCompose
	if err := json.Unmarshal(saida.Bytes(), &modelo); err != nil {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "A configuração renderizada da candidata não é um JSON válido.")
	}
	servicoApp := c.servicoAppLauncher()
	if servicoApp == "" {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "O serviço da aplicação nos env-files precisa ter um nome Compose válido.")
	}
	dadosApp, existe := modelo.Services[servicoApp]
	if !existe {
		return nil, novaFalha(codigoUso, "servico_ausente", fmt.Sprintf("O serviço %s não existe no Compose da candidata.", servicoApp))
	}
	ambiente := ambienteServicoDoModelo(&modelo, servicoApp)
	if valor, presente := ambiente["MIGRAR_NA_PARTIDA"]; !presente || valor != "false" {
		return nil, falhaComDica(codigoRecusa, "migracao_na_partida_nao_desativada", "A configuração renderizada da candidata não mantém MIGRAR_NA_PARTIDA=false no serviço da aplicação.", "Corrija os env-files ou o Compose antes de aplicar; o web nunca migra na partida.")
	}
	if dadosApp.Image != appRef {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "A imagem renderizada do serviço da aplicação diverge da identidade preparada.")
	}
	if _, existe := modelo.Services[servicoWorkerAtualizacao]; existe && modelo.Services[servicoWorkerAtualizacao].Image != appRef {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "A imagem renderizada do worker diverge da identidade preparada.")
	}
	servicoBackup := c.servicoBackupLauncher()
	if backup, existe := modelo.Services[servicoBackup]; existe && backup.Image != backupRef {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "A imagem renderizada do backup de planilhas diverge da identidade preparada.")
	}
	return &modelo, nil
}

func (c *config) subirServicoAlvo(ctx context.Context, ex Executor, extras []string, servico string, recibo *reciboSubida) error {
	var saida, stderr bytes.Buffer
	err := c.executarComposeComAmbienteRecibo(ctx, ex, nil, extras, recibo, nil, &saida, &stderr,
		"up", "-d", "--no-deps", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "180", servico,
	)
	if err != nil {
		f := falhaComDica(codigoOperacional, "falha_subida", fmt.Sprintf("Não foi possível subir o serviço %s com a imagem preparada.", servico), "Confira a saúde do serviço, o log do Compose e as dependências do banco e da fila.")
		f.causa = err
		return f
	}
	return nil
}

func (c *config) pararServicoAlvo(ctx context.Context, ex Executor, extras []string, servico string) error {
	var saida, stderr bytes.Buffer
	if err := c.executarComposeComAmbiente(ctx, ex, nil, extras, nil, &saida, &stderr, "stop", servico); err != nil {
		return falhaComDica(codigoOperacional, "falha_parada", fmt.Sprintf("Não foi possível parar o serviço %s antes da migração.", servico), "Confira o estado dos serviços e repita depois de restabelecer a saúde da instalação.")
	}
	return nil
}

func (c *config) conferirImagemPorID(ctx context.Context, ex Executor, imageID string, imagem imagemPreparada) error {
	if !regexDigestImagem.MatchString(imageID) {
		return novaFalha(codigoOperacional, "falha_imagem", "O contêiner tem identificador de imagem inválido.")
	}
	switch imagem.OrigemImagem {
	case "local":
		if imageID != imagem.Identidade {
			return novaFalha(codigoOperacional, "falha_imagem", "O contêiner não usa o identificador exato da imagem local preparada.")
		}
	case "registro":
		info, ok, err := c.inspecionarImagem(ctx, ex, imageID)
		if err != nil {
			return err
		}
		if !ok || info.Revisao != imagem.Revisao {
			return novaFalha(codigoOperacional, "falha_imagem", "A imagem do contêiner não corresponde à revisão candidata.")
		}
		esperado := baseRepositorioImagem(imagem.Referencia) + "@" + imagem.Identidade
		encontrado := false
		for _, digest := range info.RepoDigests {
			if digest == esperado {
				encontrado = true
				break
			}
		}
		if !encontrado {
			return novaFalha(codigoOperacional, "falha_imagem", "A imagem do contêiner não contém o digest de manifesto planejado.")
		}
	default:
		return novaFalha(codigoOperacional, "falha_imagem", "A origem da imagem preparada é desconhecida.")
	}
	return nil
}

func (c *config) conferirImagemContainer(ctx context.Context, ex Executor, container *infoContainerDetalhado, imagem imagemPreparada) error {
	return c.conferirImagemPorID(ctx, ex, container.ImageID, imagem)
}

func (c *config) conferirServicoAlvo(ctx context.Context, ex Executor, servico string, imagem imagemPreparada) error {
	ids, err := c.idsServicoEmExecucao(ctx, ex, servico)
	if err != nil {
		return err
	}
	if len(ids) != 1 {
		return novaFalha(codigoOperacional, "falha_subida", fmt.Sprintf("O serviço %s não tem exatamente um contêiner em execução.", servico))
	}
	container, err := c.inspecionarContainerDetalhado(ctx, ex, ids[0])
	if err != nil {
		return err
	}
	if !container.Running || container.Labels[rotuloProjetoCompose] != c.Projeto || container.Labels[rotuloServicoCompose] != servico {
		return novaFalha(codigoOperacional, "falha_subida", fmt.Sprintf("O contêiner do serviço %s não pertence ao projeto e ao serviço configurados.", servico))
	}
	if container.Health != "healthy" {
		return novaFalha(codigoOperacional, "falha_subida", fmt.Sprintf("O serviço %s não está saudável depois da subida.", servico))
	}
	if container.Revisao != imagem.Revisao {
		return novaFalha(codigoOperacional, "falha_imagem", fmt.Sprintf("O serviço %s não está executando a revisão candidata.", servico))
	}
	return c.conferirImagemContainer(ctx, ex, container, imagem)
}

func (c *config) redeTarefaMigracao(ctx context.Context, ex Executor) (string, error) {
	var saida, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        []string{"inspect", "--format", formatoRedesContainer, c.alvoBanco},
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &saida,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	if err != nil {
		return "", classificarErroImagem(err, stderr.String(), "Não foi possível consultar a rede interna do banco.")
	}
	redes := strings.Fields(saida.String())
	if len(redes) != 1 || !regexRedeDocker.MatchString(redes[0]) {
		return "", novaFalha(codigoUso, "instalacao_incompativel", "O contêiner do banco precisa estar ligado a exatamente uma rede interna identificável.")
	}
	return redes[0], nil
}

func arquivoAmbienteTarefa(ambiente map[string]string) (string, func(), error) {
	if len(ambiente) == 0 {
		return "", nil, novaFalha(codigoUso, "configuracao_invalida", "O serviço da aplicação não tem ambiente renderizado para o migrador.")
	}
	chaves := make([]string, 0, len(ambiente))
	for chave := range ambiente {
		chaves = append(chaves, chave)
	}
	sort.Strings(chaves)
	var conteudo strings.Builder
	for _, chave := range chaves {
		if chave == "" || strings.ContainsAny(chave, "\r\n\x00=") {
			return "", nil, novaFalha(codigoUso, "configuracao_invalida", "O ambiente renderizado contém uma variável inválida.")
		}
		valor := ambiente[chave]
		if strings.ContainsAny(valor, "\r\n\x00") {
			return "", nil, novaFalha(codigoUso, "configuracao_invalida", "O ambiente renderizado contém um valor multilinha não suportado pelo Docker.")
		}
		conteudo.WriteString(chave)
		conteudo.WriteByte('=')
		conteudo.WriteString(valor)
		conteudo.WriteByte('\n')
	}
	diretorio, err := os.MkdirTemp("", "frequenciapp-migracao-ambiente-")
	if err != nil {
		return "", nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível preparar o arquivo privado de ambiente do migrador.")
	}
	limpar := func() { _ = os.RemoveAll(diretorio) }
	if err := os.Chmod(diretorio, 0o700); err != nil {
		limpar()
		return "", nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível ajustar o diretório do ambiente do migrador.")
	}
	caminho := filepath.Join(diretorio, "ambiente.env")
	arquivo, err := os.OpenFile(caminho, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		limpar()
		return "", nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível criar o arquivo privado de ambiente do migrador.")
	}
	if _, err := arquivo.WriteString(conteudo.String()); err != nil {
		_ = arquivo.Close()
		limpar()
		return "", nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível gravar o ambiente do migrador.")
	}
	if err := arquivo.Close(); err != nil {
		limpar()
		return "", nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível fechar o ambiente do migrador.")
	}
	return caminho, limpar, nil
}

func (c *config) criarTarefaMigracao(ctx context.Context, ex Executor, nome, imagem, rede, arquivoAmbiente string) error {
	var saida, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome: "docker",
		Args: []string{
			"create", "--name", nome, "--restart", "no", "--network", rede,
			"--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
			"--user", "node", "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,mode=1777,size=16m",
			"--entrypoint", "node", "--env-file", arquivoAmbiente, "--pull", "never", imagem, "/app/docker/app/migrar.mjs",
		},
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &saida,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	if err != nil {
		return falhaComDica(codigoOperacional, "falha_migrador", "Não foi possível criar a tarefa avulsa de migração.", "Confira o daemon Docker, a rede interna e a imagem exata da candidata.")
	}
	return nil
}

func (c *config) iniciarTarefaMigracao(ctx context.Context, ex Executor, nome string) error {
	var saida, stderr bytes.Buffer
	return ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        []string{"start", nome},
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &saida,
		Stderr:      &stderr,
		SemTerminal: true,
	})
}

func (c *config) inspecionarTarefaMigracao(ctx context.Context, ex Executor, nome string) (*infoTarefaMigracao, bool, error) {
	var saida, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        []string{"inspect", "--format", formatoInspectTarefaMigracao, nome},
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &saida,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	if err != nil {
		texto := strings.ToLower(stderr.String())
		if strings.Contains(texto, "no such") || strings.Contains(texto, "not found") {
			return nil, false, nil
		}
		return nil, false, classificarErroImagem(err, stderr.String(), "Não foi possível inspecionar a tarefa de migração da transação.")
	}
	linhas := textoLinhas(saida.String())
	if len(linhas) != 7 {
		return nil, false, novaFalha(codigoOperacional, "falha_migrador", "A inspeção da tarefa de migração devolveu um formato inesperado.")
	}
	tarefa := &infoTarefaMigracao{
		ID:            strings.TrimSpace(linhas[0]),
		ImageID:       strings.TrimSpace(linhas[1]),
		Status:        strings.TrimSpace(linhas[2]),
		ExitCode:      strings.TrimSpace(linhas[3]),
		StartedAt:     strings.TrimSpace(linhas[4]),
		RestartPolicy: strings.TrimSpace(linhas[5]),
		Imagem:        strings.TrimSpace(linhas[6]),
	}
	if !regexSha256.MatchString(tarefa.ID) || !regexDigestImagem.MatchString(tarefa.ImageID) || tarefa.Status == "" || tarefa.RestartPolicy == "" {
		return nil, false, novaFalha(codigoOperacional, "falha_migrador", "A identidade da tarefa de migração é inválida.")
	}
	return tarefa, true, nil
}

func (c *config) logsTarefaMigracao(ctx context.Context, ex Executor, nome string) (string, error) {
	var saida, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        []string{"logs", nome},
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &saida,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	if err != nil {
		return "", novaFalha(codigoOperacional, "falha_migrador", "Não foi possível capturar o log da tarefa de migração.")
	}
	return saida.String() + stderr.String(), nil
}

func (c *config) removerTarefaMigracao(ctx context.Context, ex Executor, nome string) error {
	var saida, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        []string{"rm", "-f", nome},
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &saida,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	if err != nil {
		texto := strings.ToLower(stderr.String())
		if strings.Contains(texto, "no such") || strings.Contains(texto, "not found") {
			return nil
		}
		return novaFalha(codigoOperacional, "falha_migrador", "Não foi possível remover a tarefa de migração já encerrada.")
	}
	return nil
}

func (c *config) aguardarTarefaMigracao(ctx context.Context, ex Executor, nome string) (*infoTarefaMigracao, string, error) {
	for {
		if err := ctx.Err(); err != nil {
			return nil, "", falhaComDica(codigoRecusa, "estado_incerto", "O atualizador foi interrompido enquanto a migração estava em curso.", "A transação permanece bloqueada; use atualizar conciliar depois de comprovar o término da tarefa.")
		}
		tarefa, existe, err := c.inspecionarTarefaMigracao(ctx, ex, nome)
		if err != nil {
			return nil, "", err
		}
		if !existe {
			return nil, "", falhaComDica(codigoRecusa, "estado_incerto", "A tarefa de migração da transação desapareceu antes do término comprovado.", "Preserve o estado e inspecione o daemon antes de conciliar.")
		}
		switch tarefa.Status {
		case "exited", "dead":
			logs, err := c.logsTarefaMigracao(ctx, ex, nome)
			if err != nil {
				return nil, "", err
			}
			return tarefa, hashBytes([]byte(logs)), nil
		case "created", "running", "restarting", "paused":
			select {
			case <-ctx.Done():
				continue
			case <-time.After(tempoEsperaMigrador):
			}
		default:
			return nil, "", falhaComDica(codigoRecusa, "estado_incerto", "O estado da tarefa de migração não pôde ser classificado.", "Preserve o estado e inspecione o daemon antes de conciliar.")
		}
	}
}

func executarBackupAtualizacao(ctx context.Context, ex Executor, cfg *config, montado *diretorioBackupMontado, erros io.Writer) (*backupTransacao, error) {
	if err := cfg.conferirBackupParaEfeito(ctx, ex, montado); err != nil {
		return nil, err
	}
	if err := prepararDiretorioEstado(cfg); err != nil {
		return nil, err
	}
	finalizarPendencia, err := iniciarPendencia(ex, cfg, "backup", "")
	if err != nil {
		return nil, err
	}
	resp, err := criarConjunto(ctx, ex, cfg, montado, erros)
	if erroFinal := finalizarPendencia(err); erroFinal != nil {
		return nil, erroFinal
	}
	if err != nil {
		return nil, err
	}
	conjunto, _ := resp.Dados["conjunto"].(string)
	manifestoSha, _ := resp.Dados["manifestoSha256"].(string)
	remotoConfirmado, _ := resp.Dados["remotoConfirmado"].(bool)
	confirmacaoCaminho, _ := resp.Dados["confirmacao"].(string)
	if err := validarNomeConjunto(conjunto); err != nil || !validarSha256(manifestoSha) {
		return nil, novaFalha(codigoOperacional, "falha_operacional", "O backup pré-atualização não devolveu um conjunto verificável.")
	}
	diretorio := montado.caminhoLocal(cfg.DiretorioBackup)
	manifestoAtual, bytesManifesto, err := lerManifesto(caminhoManifesto(diretorio, conjunto))
	if err != nil {
		return nil, err
	}
	if hashBytes(bytesManifesto) != manifestoSha {
		return nil, novaFalha(codigoRecusa, "divergencia_hash", "O manifesto do backup pré-atualização não confere com o hash registrado.")
	}
	if err := verificarOrigemLocal(cfg, conjunto, manifestoAtual, manifestoSha); err != nil {
		return nil, err
	}
	for _, membro := range manifestoAtual.Membros {
		if err := verificarMembroLocal(diretorio, membro); err != nil {
			return nil, err
		}
	}
	if cfg.Remoto != "" {
		if !remotoConfirmado || confirmacaoCaminho == "" {
			return nil, novaFalha(codigoOperacional, "falha_envio", "O backup pré-atualização não tem a cópia remota confirmada.")
		}
		confirmacaoAtual, err := lerConfirmacao(confirmacaoCaminho, cfg, conjunto)
		if err != nil {
			return nil, err
		}
		membro := membroDump(manifestoAtual)
		if membro == nil || confirmacaoAtual.ManifestoSha256 != manifestoSha || confirmacaoAtual.MembroSha256 != membro.Sha256 {
			return nil, novaFalha(codigoRecusa, "divergencia_hash", "A confirmação remota do backup pré-atualização diverge do manifesto.")
		}
	}
	return &backupTransacao{
		Conjunto:         conjunto,
		ManifestoSha256:  manifestoSha,
		RemotoConfirmado: remotoConfirmado,
		Confirmacao:      confirmacaoCaminho,
	}, nil
}

func ledgerEsperadoAtualizacao(base []ledgerEntrada, migracoes []migracaoEvidencia) []ledgerEntrada {
	saida := append([]ledgerEntrada(nil), base...)
	for _, migracao := range migracoes {
		saida = append(saida, ledgerEntrada{Nome: migracao.Nome, Checksum: migracao.Sha256, Concluida: true})
	}
	sortLedger(saida)
	return saida
}

func destinoMigradorDoAmbiente(cfg *config, servico string) (destinoMigrador, error) {
	return destinoMigradorDoMapa(cfg.ambienteServico(servico))
}

func destinoMigradorDoMapa(ambiente map[string]string) (destinoMigrador, error) {
	valor, existe := ambiente["DIRECT_URL"]
	if !existe {
		valor = ambiente["DATABASE_URL"]
	}
	conexao, err := url.Parse(valor)
	if err != nil || (conexao.Scheme != "postgres" && conexao.Scheme != "postgresql") || conexao.User == nil {
		return destinoMigrador{}, novaFalha(codigoRecusa, "destino_migracao_divergente", "A URL do migrador não pôde ser interpretada sem expor segredos.")
	}
	schema, ok := schemaEfetivoMigrador(ambiente, conexao)
	if !ok {
		return destinoMigrador{}, novaFalha(codigoRecusa, "destino_migracao_divergente", "O schema efetivo do migrador não pôde ser conferido.")
	}
	host := conexao.Hostname()
	if porta := conexao.Port(); porta != "" && porta != "5432" {
		host += ":" + porta
	}
	return destinoMigrador{
		Host: host, Banco: strings.TrimPrefix(conexao.Path, "/"),
		Usuario: conexao.User.Username(), Schema: schema,
	}, nil
}

func validarGatesPreparo(plano *planoAtualizacao) *falha {
	if plano.SemMudanca {
		return nil
	}
	if !plano.LedgerVivoCompativel {
		return falhaComDica(codigoRecusa, "ledger_incompativel", "O histórico de migrações do banco não corresponde à revisão instalada.", "Confira o histórico do banco antes de preparar.")
	}
	if plano.MigracoesDesconhecidas {
		return falhaComDica(codigoRecusa, "migracoes_desconhecidas", "As migrações do intervalo não puderam ser conferidas nos objetos Git locais.", "Atualize os objetos Git da revisão candidata e repita.")
	}
	if plano.ManutencaoDesatualizada {
		return falhaComDica(codigoRecusa, "manutencao_desatualizada", "A candidata exige uma versão nova do executor de manutenção.", "Atualize o par do executor pelo instalador antes de preparar.")
	}
	if plano.MigracaoNaPartidaPersistente != "false" {
		return falhaComDica(codigoRecusa, "migracao_na_partida_nao_desativada", "A configuração renderizada não mantém MIGRAR_NA_PARTIDA=false no serviço da aplicação.", "Corrija o ambiente para que o web nunca migre na partida.")
	}
	if !plano.DestinoMigracaoConferido {
		return falhaComDica(codigoRecusa, "destino_migracao_divergente", "O destino do migrador não corresponde ao PostgreSQL protegido pelo backup.", "Corrija DIRECT_URL e DATABASE_URL renderizados antes de preparar.")
	}
	return nil
}

func validarGatesPolitica(plano *planoAtualizacao, permitirMigracoes bool) *falha {
	if plano.SemMudanca {
		return nil
	}
	if !plano.LedgerVivoCompativel {
		return falhaComDica(codigoRecusa, "ledger_incompativel", "O histórico de migrações do banco não corresponde à revisão instalada.", "Confira o histórico do banco antes de aplicar.")
	}
	if plano.MigracoesDesconhecidas {
		return falhaComDica(codigoRecusa, "migracoes_desconhecidas", "As migrações do intervalo não puderam ser conferidas nos objetos Git locais.", "Execute atualizar preparar e replaneje.")
	}
	if plano.ManutencaoDesatualizada {
		return falhaComDica(codigoRecusa, "manutencao_desatualizada", "A candidata exige uma versão nova do executor de manutenção.", "Atualize o par do executor pelo instalador antes de aplicar.")
	}
	if plano.MigracaoNaPartidaPersistente != "false" {
		return falhaComDica(codigoRecusa, "migracao_na_partida_nao_desativada", "A configuração renderizada não mantém MIGRAR_NA_PARTIDA=false no serviço da aplicação.", "Corrija o ambiente para que o web nunca migre na partida.")
	}
	if !plano.DestinoMigracaoConferido {
		return falhaComDica(codigoRecusa, "destino_migracao_divergente", "O destino do migrador não corresponde ao PostgreSQL protegido pelo backup.", "Corrija DIRECT_URL e DATABASE_URL renderizados antes de aplicar.")
	}
	if plano.Qualificacao.Exigida {
		if !permitirMigracoes {
			return falhaComDica(codigoRecusa, "migracoes_nao_permitidas", "A candidata contém migrações novas e a autorização não está ligada.", "Use --permitir-migracoes no fluxo manual ou habilite permitirMigracoes na configuração.")
		}
		if plano.Qualificacao.Estado != "aprovada" {
			return falhaComDica(codigoRecusa, "migracoes_sem_qualificacao", "A candidata contém migrações novas sem evidência de qualificação vigente.", "Execute atualizar qualificar para este salto exato antes de aplicar.")
		}
	}
	return nil
}

func validarGatesAplicacao(plano *planoAtualizacao, permitirMigracoes bool) *falha {
	if plano.SemMudanca {
		return nil
	}
	if plano.PreparacaoNecessaria || !plano.Alvo.Imagem.Preparada || !plano.Alvo.ImagemBackup.Preparada {
		return falhaComDica(codigoRecusa, "preparacao_necessaria", "A imagem candidata ainda precisa ser preparada antes da aplicação.", "Execute atualizar preparar e repita.")
	}
	return validarGatesPolitica(plano, permitirMigracoes)
}

type aplicacaoAtualizacao struct {
	ctx                  context.Context
	ex                   Executor
	cfg                  *config
	plano                *planoAtualizacao
	reg                  *registroAtualizacao
	servicoApp           string
	estadoLauncherAntes  []byte
	estadoLauncherExist  bool
	parouServico         bool
	estadoLauncherAberto bool
}

func (a *aplicacaoAtualizacao) imagemAtual() imagemPreparada {
	return imagemPreparada{
		Referencia: a.plano.Atual.Imagem, OrigemImagem: "local",
		Identidade: a.plano.Atual.ImagemID, Revisao: a.plano.Atual.Revisao,
	}
}

func (a *aplicacaoAtualizacao) provarExtremoAntigo() error {
	if err := a.cfg.conferirExtremoPersistenteAntigo(a.reg); err != nil {
		return err
	}
	antiga := a.imagemAtual()
	if err := a.cfg.conferirServicoAlvo(a.ctx, a.ex, a.servicoApp, antiga); err != nil {
		return err
	}
	if a.plano.WorkerEsperado {
		if err := a.cfg.conferirServicoAlvo(a.ctx, a.ex, servicoWorkerAtualizacao, antiga); err != nil {
			return err
		}
	}
	ledger, _, err := a.cfg.consultarLedgerVivo(a.ctx, a.ex)
	if err != nil {
		return err
	}
	if !mesmoLedger(ledger, a.reg.LedgerAnterior) {
		return novaFalha(codigoRecusa, "divergencia_hash", "O histórico de migrações vivo diverge do estado anterior da transação.")
	}
	return nil
}

func (a *aplicacaoAtualizacao) registrarFaseSubida(fase string) error {
	faseAnterior := a.reg.Fase
	atualizadoEmAnterior := a.reg.AtualizadoEm
	a.reg.Fase = fase
	a.reg.AtualizadoEm = agoraUTC()
	if err := gravarRegistroAtualizacao(caminhoTransacaoAtualizacao(a.cfg), a.reg, true); err != nil {
		a.reg.Fase = faseAnterior
		a.reg.AtualizadoEm = atualizadoEmAnterior
		return err
	}
	return nil
}

func (c *config) capturarInstanciasServico(ctx context.Context, ex Executor, servico string) ([]instanciaSubida, error) {
	ids, err := c.idsServicoTodos(ctx, ex, servico)
	if err != nil {
		return nil, err
	}
	instancias := make([]instanciaSubida, 0, len(ids))
	for _, id := range ids {
		container, err := c.inspecionarContainerDetalhado(ctx, ex, id)
		if err != nil {
			return nil, err
		}
		if container.ID != id {
			return nil, novaFalha(codigoOperacional, "falha_imagem", "A inspeção do contêiner do serviço devolveu uma identidade divergente.")
		}
		instancias = append(instancias, instanciaSubida{ID: id, StartedAt: container.StartedAt})
	}
	return instancias, nil
}

func (a *aplicacaoAtualizacao) registrarFaseSubidaInicio(servico, fase string) (*reciboSubida, error) {
	if err := prepararDiretorioRecibosSubida(a.cfg); err != nil {
		return nil, err
	}
	instancias, err := a.cfg.capturarInstanciasServico(a.ctx, a.ex, servico)
	if err != nil {
		return nil, err
	}
	recibo, err := novoReciboSubida(a.cfg, a.reg.Id, fase, servico)
	if err != nil {
		return nil, err
	}
	faseAnterior := a.reg.Fase
	atualizadoEmAnterior := a.reg.AtualizadoEm
	subidaAnterior := a.reg.Subida
	agora := time.Now().UTC().Format(time.RFC3339Nano)
	a.reg.Fase = fase
	a.reg.AtualizadoEm = agora
	a.reg.Subida = &evidenciaSubida{Tentativa: recibo.Tentativa, Servico: servico, IniciadaEm: agora, Instancias: instancias}
	if err := gravarRegistroAtualizacao(caminhoTransacaoAtualizacao(a.cfg), a.reg, true); err != nil {
		a.reg.Fase = faseAnterior
		a.reg.AtualizadoEm = atualizadoEmAnterior
		a.reg.Subida = subidaAnterior
		return nil, err
	}
	return recibo, nil
}

// O restart automático muda StartedAt sem criar outro ID. Se o up não tem
// desfecho observado, só uma instância nova, iniciada após a intenção, serve
// de evidência. Para o contêiner reutilizado, o recibo conclusivo da mesma
// transação, fase, tentativa e serviço comprova que o pedido terminou.
func (c *config) inicioComprovadoDaSubida(reg *registroAtualizacao, servico string, container *infoContainerDetalhado) (time.Time, bool) {
	if reg == nil || reg.Subida == nil || reg.Subida.Servico != servico || container == nil {
		return time.Time{}, false
	}
	inicio, ok := instanteInicio(container.StartedAt)
	if !ok || inicio.IsZero() {
		return time.Time{}, false
	}
	if c != nil && c.reciboSubidaConclusivo(reg, servico) {
		return inicio, true
	}
	if reg.Subida.Instancias == nil {
		return time.Time{}, false
	}
	intencao, ok := instanteInicio(reg.Subida.IniciadaEm)
	if !ok || intencao.IsZero() {
		return time.Time{}, false
	}
	if intencao.Nanosecond() == 0 {
		// Registros sem fração não permitem ordenar eventos no mesmo segundo.
		intencao = intencao.Add(time.Second - time.Nanosecond)
	}
	if !inicio.After(intencao) {
		return time.Time{}, false
	}
	for _, anterior := range reg.Subida.Instancias {
		if anterior.ID == container.ID {
			return time.Time{}, false
		}
	}
	return inicio, true
}

func (a *aplicacaoAtualizacao) semEfeito(motivo, mensagem string, erro error) (resposta, error) {
	a.reg.Fase = "sem_efeito"
	if a.reg.MigracaoTarefa != "" {
		// O migrador não foi despachado: a ausência da tarefa não pode ser
		// confundida com uma partida cujo término é desconhecido.
		a.reg.MigradorNaoDespachado = true
	}
	if a.parouServico || a.estadoLauncherAberto {
		return a.rollback(motivo, mensagem, erro)
	}
	if falhaProva := a.provarExtremoAntigo(); falhaProva != nil {
		return a.bloquear("falha_rollback", "Não foi possível comprovar a imagem, a saúde, o ledger e a configuração anterior após a falha.", falhaProva)
	}
	if falhaRegistro := gravarDesfechoAtualizacao(a.cfg, a.reg, estadoTransacaoRevertida, motivo, mensagem); falhaRegistro != nil {
		return resposta{}, falhaRegistro
	}
	return resposta{}, erro
}

func (a *aplicacaoAtualizacao) falharSubidaRollback(faseNaoIniciada, mensagem string, err error) (resposta, error) {
	if comandoNaoIniciado(err) {
		if erroFase := a.registrarFaseSubida(faseNaoIniciada); erroFase != nil {
			return a.bloquear("falha_journal", "Não foi possível registrar a falha de subida do rollback no journal.", erroFase)
		}
	} else {
		mensagem = "A subida do rollback foi despachada, mas o atualizador não confirmou seu desfecho."
	}
	return a.bloquear("falha_rollback", mensagem, err)
}

func (a *aplicacaoAtualizacao) rollback(motivo, mensagem string, erroOriginal error) (resposta, error) {
	if a.estadoLauncherAberto {
		if err := a.cfg.restaurarReferenciaImagemPersistente(a.reg); err != nil {
			return a.bloquear("falha_rollback", "Não foi possível restaurar os env-files durante o rollback.", err)
		}
		if err := a.cfg.restaurarEstadoLauncher(a.estadoLauncherAntes, a.estadoLauncherExist); err != nil {
			return a.bloquear("falha_rollback", "Não foi possível restaurar o estado do lançador durante o rollback.", err)
		}
		a.estadoLauncherAberto = false
	}
	extrasAntigos := a.cfg.extrasImagem(a.plano.Atual.Imagem, a.plano.Atual.ImagemBackup, a.plano.Atual.Revisao)
	reciboApp, err := a.registrarFaseSubidaInicio(a.servicoApp, faseRollbackAppIniciada)
	if err != nil {
		return a.bloquear("falha_journal", "Não foi possível registrar o início da subida anterior no journal.", err)
	}
	if err := a.cfg.subirServicoAlvo(a.ctx, a.ex, extrasAntigos, a.servicoApp, reciboApp); err != nil {
		return a.falharSubidaRollback(faseRollbackAppNaoIniciada, "A subida da imagem anterior falhou durante o rollback.", err)
	}
	if err := a.registrarFaseSubida(faseRollbackAppConcluida); err != nil {
		return a.bloquear("falha_journal", "Não foi possível registrar a conclusão da subida anterior no journal.", err)
	}
	if a.plano.WorkerEsperado {
		reciboWorker, err := a.registrarFaseSubidaInicio(servicoWorkerAtualizacao, faseRollbackWorkerIniciada)
		if err != nil {
			return a.bloquear("falha_journal", "Não foi possível registrar o início da subida anterior do worker no journal.", err)
		}
		if err := a.cfg.subirServicoAlvo(a.ctx, a.ex, extrasAntigos, servicoWorkerAtualizacao, reciboWorker); err != nil {
			return a.falharSubidaRollback(faseRollbackWorkerNaoIniciada, "A subida do worker anterior falhou durante o rollback.", err)
		}
		if err := a.registrarFaseSubida(faseRollbackWorkerConcluida); err != nil {
			return a.bloquear("falha_journal", "Não foi possível registrar a conclusão da subida anterior do worker no journal.", err)
		}
	}
	if falhaProva := a.provarExtremoAntigo(); falhaProva != nil {
		return a.bloquear("falha_rollback", "O rollback não pôde comprovar a imagem, a saúde, o ledger e a configuração anterior.", falhaProva)
	}
	a.parouServico = false
	f := comoFalha(erroOriginal)
	if mensagem != "" {
		f.mensagem = mensagem
	}
	f.mensagem += " O rollback da imagem anterior foi executado."
	if f.dados == nil {
		f.dados = map[string]any{}
	}
	f.dados["rollbackExecutado"] = true
	f.dados["transacao"] = a.reg.Id
	f.dados["backup"] = a.reg.Backup.Conjunto
	a.reg.Fase = "revertida"
	if err := gravarDesfechoAtualizacao(a.cfg, a.reg, estadoTransacaoRevertida, f.motivo, f.mensagem); err != nil {
		return resposta{}, err
	}
	return resposta{}, f
}

func (a *aplicacaoAtualizacao) bloquear(motivo, mensagem string, erro error) (resposta, error) {
	if erro != nil && mensagem == "" {
		mensagem = comoFalha(erro).mensagem
	}
	if mensagem == "" {
		mensagem = "A atualização parou depois de iniciar o candidato; o estado é incerto."
	}
	if err := gravarEstadoBloqueado(a.cfg, a.reg, mensagem); err != nil {
		return resposta{}, err
	}
	f := falhaComDica(codigoRecusa, "estado_incerto", mensagem, "Inspecione os contêineres, o banco, o backup "+a.reg.Backup.Conjunto+" e use atualizar conciliar depois de comprovar a quiescência.")
	f.dados = map[string]any{
		"estadoBloqueado": true, "transacao": a.reg.Id, "registro": caminhoEstadoAtualizacao(a.cfg),
		"backup": a.reg.Backup.Conjunto, "motivoOriginal": motivo,
	}
	if a.reg.MigracaoTarefa != "" {
		f.dados["migracaoTarefa"] = a.reg.MigracaoTarefa
	}
	if erro != nil {
		f.dados["detalhe"] = comoFalha(erro).mensagem
	}
	return resposta{}, f
}

func executarAplicacaoComTrava(ctx context.Context, ex Executor, cfg *config, montado *diretorioBackupMontado, plano *planoAtualizacao, contexto *contextoAtualizacao, permitirMigracoes bool, erros io.Writer, origem string) (resposta, error) {
	if plano.SemMudanca {
		comando := "atualizar aplicar"
		if origem == "automatico" {
			comando = "atualizar automatico"
		}
		return respostaMotivo(comando, codigoSucesso, "sem_mudanca", "A instalação já está na revisão candidata.", map[string]any{"atualizacao": plano}), nil
	}
	if gate := validarGatesAplicacao(plano, permitirMigracoes); gate != nil {
		return resposta{}, gate
	}
	if plano.PlanoHash == nil || !validarSha256(*plano.PlanoHash) {
		return resposta{}, falhaComDica(codigoRecusa, "plano_desatualizado", "O plano não fechou o hash com as duas identidades preparadas.", "Replaneje e prepare a candidata antes de aplicar.")
	}
	preparado := contexto.preparado
	if preparado == nil || !origemValida(preparado.Imagem, plano.Alvo.Revisao) || !origemValida(preparado.ImagemBackup, plano.Alvo.Revisao) {
		return resposta{}, falhaComDica(codigoRecusa, "preparacao_necessaria", "O candidato preparado não corresponde ao plano atual.", "Execute atualizar preparar e replaneje.")
	}
	servicoApp := cfg.servicoAppLauncher()
	if servicoApp == "" {
		return resposta{}, novaFalha(codigoUso, "configuracao_invalida", "O serviço da aplicação nos env-files precisa ter um nome Compose válido.")
	}
	imagemAntiga := imagemPreparada{
		Referencia: plano.Atual.Imagem, OrigemImagem: "local",
		Identidade: plano.Atual.ImagemID, Revisao: plano.Atual.Revisao,
	}
	if err := cfg.conferirServicoAlvo(ctx, ex, servicoApp, imagemAntiga); err != nil {
		return resposta{}, err
	}
	if plano.WorkerEsperado {
		if err := cfg.conferirServicoAlvo(ctx, ex, servicoWorkerAtualizacao, imagemAntiga); err != nil {
			return resposta{}, err
		}
	}
	anterior, existia, err := cfg.lerEstadoLauncherBruto()
	if err != nil {
		return resposta{}, err
	}
	linhasEnvCompose, err := capturarLinhasImagemAmbiente(cfg.ArquivoEnvCompose)
	if err != nil {
		return resposta{}, err
	}
	linhasEnvOperacao, err := capturarLinhasImagemAmbiente(cfg.ArquivoEnvOperacao)
	if err != nil {
		return resposta{}, err
	}
	backupInfo, err := executarBackupAtualizacao(ctx, ex, cfg, montado, erros)
	if err != nil {
		return resposta{}, err
	}
	idTransacao, err := novoIdTransacao()
	if err != nil {
		return resposta{}, err
	}
	destino, err := destinoMigradorDoAmbiente(cfg, servicoApp)
	if err != nil {
		return resposta{}, err
	}
	reg := &registroAtualizacao{
		Esquema:                1,
		Estado:                 estadoTransacaoEmAndamento,
		Motivo:                 "ok",
		Id:                     idTransacao,
		PlanoHash:              *plano.PlanoHash,
		CriadoEm:               agoraUTC(),
		AtualizadoEm:           agoraUTC(),
		Executor:               assinaturaExecutor(),
		Canal:                  plano.Canal,
		Tag:                    plano.Alvo.Tag,
		Referencia:             plano.Alvo.Referencia,
		Atual:                  plano.Atual,
		Candidato:              *preparado,
		MigracoesNovas:         append([]string(nil), plano.MigracoesNovas...),
		WorkerEsperado:         plano.WorkerEsperado,
		DestinoMigrador:        destino,
		LedgerAnterior:         append([]ledgerEntrada(nil), contexto.ledgerVivo...),
		LedgerEsperado:         ledgerEsperadoAtualizacao(contexto.ledgerVivo, contexto.migracoes),
		LedgerFingerprint:      contexto.ledgerFingerprint,
		Backup:                 *backupInfo,
		Fase:                   "journal",
		EstadoLauncherExistia:  existia,
		EstadoLauncherAnterior: append([]byte(nil), anterior...),
		EnvComposeLinhas:       linhasEnvCompose,
		EnvOperacaoLinhas:      linhasEnvOperacao,
	}
	if len(plano.MigracoesNovas) > 0 {
		reg.MigracaoTarefa = "frequenciapp-migrador-" + idTransacao
	}
	if err := cfg.conferirMontagemBackup(ctx, ex, montado); err != nil {
		return resposta{}, err
	}
	caminhoJournal := caminhoTransacaoAtualizacao(cfg)
	if err := gravarRegistroAtualizacao(caminhoJournal, reg, false); err != nil {
		return resposta{}, err
	}
	appRef := referenciaExataPreparada(preparado.Imagem)
	backupRef := referenciaExataPreparada(preparado.ImagemBackup)
	extras := cfg.extrasImagem(appRef, backupRef, plano.Alvo.Revisao)
	aplicacao := &aplicacaoAtualizacao{
		ctx: ctx, ex: ex, cfg: cfg, plano: plano, reg: reg, servicoApp: servicoApp,
		estadoLauncherAntes: anterior, estadoLauncherExist: existia,
	}

	appPreparada := preparado.Imagem
	backupPreparada := preparado.ImagemBackup
	for _, imagem := range []imagemPreparada{appPreparada, backupPreparada} {
		ok, err := cfg.inspecionarPreparada(ctx, ex, imagem)
		if err != nil {
			return aplicacao.semEfeito(comoFalha(err).motivo, "", err)
		}
		if !ok {
			return aplicacao.semEfeito("preparacao_necessaria", "A imagem preparada sumiu ou divergiu antes da aplicação.", falhaComDica(codigoRecusa, "preparacao_necessaria", "A imagem preparada sumiu ou divergiu antes da aplicação.", "Execute atualizar preparar e replaneje."))
		}
	}
	modeloAlvo, err := cfg.validarComposeAlvo(ctx, ex, appRef, backupRef, plano.Alvo.Revisao)
	if err != nil {
		return aplicacao.semEfeito(comoFalha(err).motivo, "", err)
	}
	if err := conferirDestinoMigradorModelo(modeloAlvo, servicoApp, reg.DestinoMigrador); err != nil {
		return aplicacao.semEfeito(comoFalha(err).motivo, "", err)
	}
	if err := cfg.conferirMontagemBackup(ctx, ex, montado); err != nil {
		return aplicacao.semEfeito(comoFalha(err).motivo, "", err)
	}

	if len(plano.MigracoesNovas) > 0 {
		aplicacao.parouServico = true
		extrasAntigos := cfg.extrasImagem(plano.Atual.Imagem, plano.Atual.ImagemBackup, plano.Atual.Revisao)
		if err := cfg.pararServicoAlvo(ctx, ex, extrasAntigos, servicoApp); err != nil {
			return aplicacao.semEfeito("falha_parada", "", err)
		}
		if plano.WorkerEsperado {
			if err := cfg.pararServicoAlvo(ctx, ex, extrasAntigos, servicoWorkerAtualizacao); err != nil {
				return aplicacao.semEfeito("falha_parada", "", err)
			}
		}
		rede, err := cfg.redeTarefaMigracao(ctx, ex)
		if err != nil {
			return aplicacao.semEfeito("falha_rede", "", err)
		}
		arquivoAmbiente, limparAmbiente, err := arquivoAmbienteTarefa(ambienteServicoDoModelo(modeloAlvo, servicoApp))
		if err != nil {
			return aplicacao.semEfeito("falha_ambiente", "", err)
		}
		err = cfg.criarTarefaMigracao(ctx, ex, reg.MigracaoTarefa, appRef, rede, arquivoAmbiente)
		limparAmbiente()
		if err != nil {
			return aplicacao.semEfeito("falha_migrador", "", err)
		}
		tarefa, existe, err := cfg.inspecionarTarefaMigracao(ctx, ex, reg.MigracaoTarefa)
		if err != nil {
			return aplicacao.bloquear("migrador_invalido", "Não foi possível inspecionar a tarefa de migração recém-criada.", err)
		}
		if !existe {
			return aplicacao.bloquear("migrador_invalido", "A tarefa de migração recém-criada não foi encontrada no daemon.", nil)
		}
		if !tarefaCriadaSemInicio(tarefa) {
			return aplicacao.bloquear("migrador_invalido", "A tarefa de migração não está no estado criado e sem início comprovado.", nil)
		}
		falhaConfiguracaoTarefa := func(mensagem string, causa error) (resposta, error) {
			_ = cfg.removerTarefaMigracao(context.Background(), ex, reg.MigracaoTarefa)
			return aplicacao.semEfeito("migrador_invalido", "", falhaComDica(codigoOperacional, "falha_migrador", mensagem, "Confira o daemon Docker e a imagem da candidata."))
		}
		if tarefa.RestartPolicy != "no" || tarefa.Imagem != appRef {
			return falhaConfiguracaoTarefa("A tarefa de migração não usa a imagem exata e a política sem reinício.", nil)
		}
		if err := cfg.conferirImagemPorID(context.Background(), ex, tarefa.ImageID, appPreparada); err != nil {
			return falhaConfiguracaoTarefa("A imagem efetiva da tarefa de migração diverge da imagem preparada.", err)
		}
		reg.Fase = "migracao_iniciada"
		if err := gravarRegistroAtualizacao(caminhoJournal, reg, true); err != nil {
			_ = cfg.removerTarefaMigracao(context.Background(), ex, reg.MigracaoTarefa)
			return aplicacao.semEfeito("falha_journal", "", err)
		}
		if err := cfg.iniciarTarefaMigracao(ctx, ex, reg.MigracaoTarefa); err != nil {
			if comandoNaoIniciado(err) {
				_ = cfg.removerTarefaMigracao(context.Background(), ex, reg.MigracaoTarefa)
				return aplicacao.semEfeito("falha_migrador", "", falhaComDica(codigoOperacional, "falha_migrador", "Não foi possível iniciar a tarefa avulsa de migração.", "Confira o daemon Docker e a imagem da candidata."))
			}
			return aplicacao.bloquear("falha_migrador", "Não foi possível confirmar o início da tarefa de migração.", falhaComDica(codigoOperacional, "falha_migrador", "Não foi possível iniciar a tarefa avulsa de migração.", "Inspecione o contêiner da transação antes de repetir."))
		}
		tarefaFinal, hashLog, err := cfg.aguardarTarefaMigracao(ctx, ex, reg.MigracaoTarefa)
		if err != nil {
			if ctx.Err() != nil {
				return resposta{}, err
			}
			return aplicacao.bloquear("falha_migrador", "A tarefa de migração não pôde ser acompanhada até o término.", err)
		}
		reg.HashLogMigracao = hashLog
		if tarefaFinal.ExitCode != "0" {
			return aplicacao.bloquear("migrador_falhou", fmt.Sprintf("A tarefa de migração terminou com código %s e log %s.", tarefaFinal.ExitCode, hashLog[:12]), nil)
		}
		ledgerAtual, _, err := cfg.consultarLedgerVivo(ctx, ex)
		if err != nil {
			return aplicacao.bloquear("ledger_ilegivel", "Não foi possível conferir o histórico de migrações depois da tarefa avulsa.", err)
		}
		if !mesmoLedger(ledgerAtual, reg.LedgerEsperado) {
			return aplicacao.bloquear("ledger_divergente", "O histórico de migrações depois da tarefa avulsa diverge do intervalo esperado.", nil)
		}
		reg.Fase = "migracao_concluida"
		if err := gravarRegistroAtualizacao(caminhoJournal, reg, true); err != nil {
			return aplicacao.bloquear("falha_journal", "Não foi possível registrar a conclusão da migração no journal.", err)
		}
	}

	aplicacao.estadoLauncherAberto = true
	if err := cfg.atualizarReferenciaImagemPersistente(appRef, backupRef, plano.Alvo.Revisao); err != nil {
		if len(plano.MigracoesNovas) > 0 {
			return aplicacao.bloquear("falha_estado", "A migração foi iniciada, mas os env-files não puderam ser atualizados.", err)
		}
		return aplicacao.semEfeito("falha_estado", "", err)
	}
	if err := cfg.gravarEstadoLauncher(plano, plano.Atual, plano.Alvo.Revisao, appRef, backupRef, anterior, existia); err != nil {
		if len(plano.MigracoesNovas) > 0 {
			return aplicacao.bloquear("falha_estado", "A migração foi iniciada, mas a referência persistente da imagem não pôde ser atualizada.", err)
		}
		return aplicacao.semEfeito("falha_estado", "", err)
	}
	if err := cfg.conferirExtremoPersistenteCandidato(reg); err != nil {
		if len(plano.MigracoesNovas) > 0 {
			return aplicacao.bloquear("falha_estado", "A migração foi iniciada, mas a configuração persistente da candidata não foi comprovada.", err)
		}
		return aplicacao.semEfeito("falha_estado", "", err)
	}
	reciboApp, err := aplicacao.registrarFaseSubidaInicio(servicoApp, faseSubidaAppIniciada)
	if err != nil {
		return aplicacao.bloquear("falha_journal", "Não foi possível registrar o início da subida da aplicação no journal.", err)
	}
	if err := cfg.subirServicoAlvo(ctx, ex, extras, servicoApp, reciboApp); err != nil {
		if comandoNaoIniciado(err) {
			if erroFase := aplicacao.registrarFaseSubida(faseSubidaAppNaoIniciada); erroFase != nil {
				return aplicacao.bloquear("falha_journal", "Não foi possível registrar a falha anterior ao início da subida da aplicação no journal.", erroFase)
			}
			if len(plano.MigracoesNovas) > 0 {
				return aplicacao.bloquear("falha_subida", "A subida da aplicação não foi despachada após a migração; o rollback não foi executado.", err)
			}
			return aplicacao.rollback("falha_subida", "", err)
		}
		return aplicacao.bloquear("falha_subida", "A subida da aplicação foi despachada, mas o atualizador não confirmou seu desfecho.", err)
	}
	if err := aplicacao.registrarFaseSubida(faseSubidaAppConcluida); err != nil {
		return aplicacao.bloquear("falha_journal", "Não foi possível registrar a conclusão da subida da aplicação no journal.", err)
	}
	if err := cfg.conferirServicoAlvo(ctx, ex, servicoApp, appPreparada); err != nil {
		return aplicacao.bloquear("falha_imagem", "O serviço da aplicação não confirmou a imagem e a saúde da candidata.", err)
	}
	if plano.WorkerEsperado {
		reciboWorker, err := aplicacao.registrarFaseSubidaInicio(servicoWorkerAtualizacao, faseSubidaWorkerIniciada)
		if err != nil {
			return aplicacao.bloquear("falha_journal", "Não foi possível registrar o início da subida do worker no journal.", err)
		}
		if err := cfg.subirServicoAlvo(ctx, ex, extras, servicoWorkerAtualizacao, reciboWorker); err != nil {
			if comandoNaoIniciado(err) {
				if erroFase := aplicacao.registrarFaseSubida(faseSubidaWorkerNaoIniciada); erroFase != nil {
					return aplicacao.bloquear("falha_journal", "Não foi possível registrar a falha anterior ao início da subida do worker no journal.", erroFase)
				}
				return aplicacao.bloquear("falha_worker", "O worker não subiu com a imagem da candidata.", err)
			}
			return aplicacao.bloquear("falha_worker", "A subida do worker foi despachada, mas o atualizador não confirmou seu desfecho.", err)
		}
		if err := aplicacao.registrarFaseSubida(faseSubidaWorkerConcluida); err != nil {
			return aplicacao.bloquear("falha_journal", "Não foi possível registrar a conclusão da subida do worker no journal.", err)
		}
		if err := cfg.conferirServicoAlvo(ctx, ex, servicoWorkerAtualizacao, appPreparada); err != nil {
			return aplicacao.bloquear("falha_worker", "O worker não confirmou a imagem e a saúde da candidata.", err)
		}
	}
	ledgerFinal, fingerprintFinal, err := cfg.consultarLedgerVivo(ctx, ex)
	if err != nil {
		return aplicacao.bloquear("ledger_ilegivel", "Não foi possível conferir o histórico de migrações depois da subida.", err)
	}
	if !mesmoLedger(ledgerFinal, reg.LedgerEsperado) {
		return aplicacao.bloquear("ledger_divergente", "O histórico de migrações depois da subida diverge do esperado.", nil)
	}
	reg.LedgerEsperado = ledgerFinal
	if err := gravarDesfechoAtualizacao(cfg, reg, estadoTransacaoAplicada, "ok", "Atualização aplicada."); err != nil {
		return resposta{}, err
	}
	if reg.MigracaoTarefa != "" {
		_ = cfg.removerTarefaMigracao(context.Background(), ex, reg.MigracaoTarefa)
	}
	comando := "atualizar aplicar"
	if origem == "automatico" {
		comando = "atualizar automatico"
	}
	dados := map[string]any{
		"transacao":      reg.Id,
		"backup":         reg.Backup.Conjunto,
		"revisao":        plano.Alvo.Revisao,
		"imagem":         appRef,
		"imagemBackup":   backupRef,
		"workerEsperado": plano.WorkerEsperado,
		"ledger":         fingerprintFinal,
		"decisao":        "aplicada",
	}
	mensagem := fmt.Sprintf("Atualização aplicada para a revisão %s; backup %s preservado.", resumirRevisao(plano.Alvo.Revisao), reg.Backup.Conjunto)
	return respostaOk(comando, mensagem, dados), nil
}

func respostaMotivo(comando string, codigo int, motivo, mensagem string, dados map[string]any) resposta {
	return resposta{
		Esquema: 1, Ok: true, Comando: comando, Codigo: codigo, Motivo: motivo,
		Mensagem: mensagem, Dados: dados,
	}
}

func comandoAtualizarAplicar(ctx context.Context, ex Executor, op *opcoes, entrada io.Reader, erros io.Writer) (resposta, error) {
	caminho, err := op.caminhoConfig()
	if err != nil {
		return resposta{}, err
	}
	cfg, err := carregarConfig(caminho)
	if err != nil {
		return resposta{}, err
	}
	interativo := !op.json && ehTerminal(entrada)
	if !interativo {
		if !op.confirmar {
			return resposta{}, falhaComDica(codigoUso, "confirmacao_ausente", "A aplicação da atualização exige --confirmar em modo máquina.", "Replaneje, revise o planoHash e repita com --plano-hash e --confirmar.")
		}
		if op.planoHash == "" {
			return resposta{}, falhaComDica(codigoUso, "uso_invalido", "A aplicação da atualização exige --plano-hash em modo máquina.", "Informe o planoHash exibido pelo plano apresentado.")
		}
	}
	if bloqueio := recusarEstadoBloqueado(cfg); bloqueio != nil {
		return resposta{}, bloqueio
	}
	if err := cfg.validarCompose(ctx, ex); err != nil {
		return resposta{}, err
	}
	contextoInicial, err := descobrirContextoAtualizacao(ctx, ex, cfg)
	if err != nil {
		return resposta{}, err
	}
	planoInicial := contextoInicial.plano
	permitir := cfg.Atualizacao.PermitirMigracoes || op.permitirMigracoes
	if planoInicial.SemMudanca {
		return respostaMotivo("atualizar aplicar", codigoSucesso, "sem_mudanca", "A instalação já está na revisão candidata.", map[string]any{"atualizacao": planoInicial}), nil
	}
	if gate := validarGatesAplicacao(&planoInicial, permitir); gate != nil {
		return resposta{}, gate
	}
	if planoInicial.PlanoHash == nil {
		return resposta{}, falhaComDica(codigoRecusa, "preparacao_necessaria", "A candidata ainda não está preparada para aplicar.", "Execute atualizar preparar e replaneje.")
	}
	if interativo {
		fmt.Fprintf(erros, "%s\n", montarMensagemPlano(&planoInicial))
		fmt.Fprintf(erros, "Backup prévio verificado será criado antes da troca.\nPlano hash: %s\n", *planoInicial.PlanoHash)
		leitor := bufio.NewReader(entrada)
		confirmado, err := pedirConfirmacao(leitor, erros, "Digite SIM para aplicar a atualização: ")
		if err != nil {
			return resposta{}, err
		}
		if !confirmado {
			return resposta{}, novaFalha(codigoUso, "confirmacao_ausente", "A aplicação da atualização não foi autorizada.")
		}
	} else if op.planoHash != *planoInicial.PlanoHash {
		return resposta{}, falhaComDica(codigoRecusa, "plano_desatualizado", "O plano apresentado mudou desde a leitura.", "Replaneje e revise o novo planoHash antes de aplicar.")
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
	if bloqueio := recusarEstadoBloqueado(cfg); bloqueio != nil {
		return resposta{}, bloqueio
	}
	contexto, err := descobrirContextoAtualizacao(ctx, ex, cfg)
	if err != nil {
		return resposta{}, err
	}
	plano := contexto.plano
	if plano.PlanoHash == nil || plano.SemMudanca {
		return resposta{}, falhaComDica(codigoRecusa, "plano_desatualizado", "O plano mudou desde a leitura e não está mais aplicável.", "Replaneje e revise o novo planoHash.")
	}
	esperado := ""
	if interativo {
		esperado = *planoInicial.PlanoHash
	} else {
		esperado = op.planoHash
	}
	if *plano.PlanoHash != esperado {
		return resposta{}, falhaComDica(codigoRecusa, "plano_desatualizado", "O plano apresentado divergiu do plano resolvido sob a trava.", "Replaneje e revise o novo planoHash antes de aplicar.")
	}
	permitir = cfg.Atualizacao.PermitirMigracoes || op.permitirMigracoes
	return executarAplicacaoComTrava(ctx, ex, cfg, montado, &plano, contexto, permitir, erros, "manual")
}
