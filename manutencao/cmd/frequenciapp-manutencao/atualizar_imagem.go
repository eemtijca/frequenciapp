// Imagens, containers e ambiente renderizado usados pelo plano de atualização.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
)

const (
	servicoAppAtualizacao      = "app"
	servicoBackupAtualizacao   = "backup-planilhas"
	servicoWorkerAtualizacao   = "worker"
	rotuloRevisaoImagem        = "org.opencontainers.image.revision"
	rotuloProjetoCompose       = "com.docker.compose.project"
	rotuloServicoCompose       = "com.docker.compose.service"
	formatoInspectContainerApp = "{{.Id}}\n{{.Image}}\n{{.Config.Image}}\n{{.State.Running}}\n{{if .Config}}{{if .Config.Labels}}{{json .Config.Labels}}{{else}}null{{end}}{{else}}null{{end}}\n{{if .Config}}{{if .Config.Env}}{{json .Config.Env}}{{else}}null{{end}}{{else}}null{{end}}"
)

var regexDigestImagem = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)

type infoImagem struct {
	ID          string
	Labels      map[string]string
	RepoDigests []string
	Revisao     string
}

type infoContainer struct {
	ID      string
	ImageID string
	Imagem  string
	Running bool
	Labels  map[string]string
	Env     []string
	Revisao string
}

type estadoAtual struct {
	Revisao        string `json:"revisao"`
	Imagem         string `json:"imagem"`
	ImagemID       string `json:"imagemId"`
	ImagemBackup   string `json:"imagemBackup,omitempty"`
	ImagemBackupID string `json:"imagemBackupId,omitempty"`
}

func baseRepositorioImagem(imagem string) string {
	semDigest := strings.SplitN(strings.TrimSpace(imagem), "@", 2)[0]
	ultimaBarra := strings.LastIndex(semDigest, "/")
	ultimoDoisPontos := strings.LastIndex(semDigest, ":")
	if ultimoDoisPontos > ultimaBarra {
		return semDigest[:ultimoDoisPontos]
	}
	return semDigest
}

func lerSeletoresLauncher(caminho string, valores map[string]string, chaves ...string) error {
	dados, err := os.ReadFile(caminho)
	if err != nil {
		return err
	}
	for _, linha := range strings.Split(string(dados), "\n") {
		linha = strings.TrimLeft(linha, " \t")
		if resto, ok := strings.CutPrefix(linha, "export "); ok {
			linha = resto
		}
		indice := strings.IndexByte(linha, '=')
		if indice <= 0 {
			continue
		}
		chave := linha[:indice]
		if !slices.Contains(chaves, chave) {
			continue
		}
		valor := linha[indice+1:]
		if len(valor) >= 2 && valor[0] == '\'' && valor[len(valor)-1] == '\'' {
			valor = valor[1 : len(valor)-1]
		} else if len(valor) >= 2 && valor[0] == '"' && valor[len(valor)-1] == '"' {
			valor = strings.ReplaceAll(valor[1:len(valor)-1], `\"`, `"`)
			valor = strings.ReplaceAll(valor, `\\`, `\`)
		}
		valores[chave] = valor
	}
	return nil
}

func referenciaImagemValida(referencia string) bool {
	if referencia == "" || strings.HasPrefix(referencia, "-") || strings.ContainsAny(referencia, " \t\r\n\x00\"'") {
		return false
	}
	return true
}

func lerImagemBackupEstado(estadoDir string) (string, bool) {
	if estadoDir == "" || !filepath.IsAbs(estadoDir) || strings.ContainsAny(estadoDir, "\r\n\x00") {
		return "", false
	}
	caminho := filepath.Join(filepath.Clean(estadoDir), "estado.json")
	info, err := os.Lstat(caminho)
	if err != nil {
		if os.IsNotExist(err) {
			return "", true
		}
		return "", false
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() || info.Size() > limiteConfigBytes {
		return "", false
	}
	dados, err := os.ReadFile(caminho)
	if err != nil {
		return "", false
	}
	var estado struct {
		ImagemBackup string `json:"imagemBackup"`
	}
	if err := json.Unmarshal(dados, &estado); err != nil {
		return "", false
	}
	if estado.ImagemBackup == "" {
		return "", true
	}
	if !referenciaImagemValida(estado.ImagemBackup) {
		return "", false
	}
	return estado.ImagemBackup, true
}

func (c *config) seletoresLauncher() map[string]string {
	valores := make(map[string]string)
	chaves := []string{"APP_IMAGEM_BACKUP", "ESTADO_DIR", "SERVIDOR_SERVICO_APP", "SERVIDOR_SERVICO_BACKUP_PLANILHAS"}
	for _, chave := range chaves {
		if valor, presente := os.LookupEnv(chave); presente && valor != "" {
			valores[chave] = valor
		}
	}
	_ = lerSeletoresLauncher(c.ArquivoEnvCompose, valores, chaves...)
	_ = lerSeletoresLauncher(c.ArquivoEnvOperacao, valores, chaves...)
	return valores
}

func (c *config) overrideImagemBackupLauncher() (string, bool) {
	valores := c.seletoresLauncher()
	override := valores["APP_IMAGEM_BACKUP"]
	if override != "" {
		if referenciaImagemValida(override) {
			return override, true
		}
		return "", false
	}
	estadoDir := valores["ESTADO_DIR"]
	estadoDeclarado := estadoDir != ""
	if estadoDir == "" {
		estadoDir = "/var/lib/frequenciapp"
	}
	imagem, observavel := lerImagemBackupEstado(estadoDir)
	if !observavel || imagem != "" || estadoDeclarado || estadoDir == c.DiretorioEstado {
		return imagem, observavel
	}
	return lerImagemBackupEstado(c.DiretorioEstado)
}

func (c *config) servicoAppLauncher() string {
	valores := c.seletoresLauncher()
	servico, presente := valores["SERVIDOR_SERVICO_APP"]
	if !presente {
		return servicoAppAtualizacao
	}
	if !regexServico.MatchString(servico) {
		return ""
	}
	return servico
}

func (c *config) servicoBackupLauncher() string {
	valores := c.seletoresLauncher()
	servico, presente := valores["SERVIDOR_SERVICO_BACKUP_PLANILHAS"]
	if !presente {
		return servicoBackupAtualizacao
	}
	if !regexServico.MatchString(servico) {
		return ""
	}
	return servico
}

func (c *config) referenciaImagemBackupAtual(ctx context.Context, ex Executor) (string, error) {
	override, observavel := c.overrideImagemBackupLauncher()
	if !observavel {
		return "", nil
	}
	servicoBackup := c.servicoBackupLauncher()
	if servicoBackup == "" {
		return "", nil
	}
	var extras []string
	if override != "" {
		extras = append(extras, "APP_IMAGEM_BACKUP="+override)
	}
	var saida, stderr bytes.Buffer
	if err := c.executarComposeComAmbiente(ctx, ex, []string{"backup"}, extras, nil, &saida, &stderr, "config", "--format", "json"); err != nil {
		return "", nil
	}
	var modelo modeloCompose
	if err := json.Unmarshal(saida.Bytes(), &modelo); err != nil {
		return "", nil
	}
	servico, existe := modelo.Services[servicoBackup]
	if !existe {
		return "", nil
	}
	referencia := strings.TrimSpace(servico.Image)
	if !referenciaImagemValida(referencia) {
		return "", nil
	}
	return referencia, nil
}

func ambienteServicoDoModelo(modelo *modeloCompose, servico string) map[string]string {
	ambiente := make(map[string]string)
	if modelo == nil {
		return ambiente
	}
	servicoCompose := modelo.Services[servico]
	for chave, valor := range servicoCompose.Environment {
		switch v := valor.(type) {
		case string:
			ambiente[chave] = v
		case nil:
			ambiente[chave] = ""
		default:
			ambiente[chave] = fmt.Sprint(v)
		}
	}
	return ambiente
}

func (c *config) ambienteServico(servico string) map[string]string {
	return ambienteServicoDoModelo(c.modeloCompose, servico)
}

func (c *config) valorAmbienteServico(servico, chave string) (string, bool) {
	if c.modeloCompose == nil {
		return "", false
	}
	dados, existe := c.modeloCompose.Services[servico]
	if !existe {
		return "", false
	}
	valor, presente := dados.Environment[chave]
	if !presente {
		return "", false
	}
	switch v := valor.(type) {
	case string:
		return v, true
	case nil:
		return "", true
	default:
		return fmt.Sprint(v), true
	}
}

func (c *config) idsServicoEmExecucao(ctx context.Context, ex Executor, servico string) ([]string, error) {
	var saida, stderr bytes.Buffer
	if err := c.executarCompose(ctx, ex, nil, &saida, &stderr, "ps", "-q", "--no-trunc", "--status", "running", servico); err != nil {
		return nil, classificarErroCompose(err, stderr.String(), "Não foi possível consultar o serviço no daemon.")
	}
	ids := make([]string, 0)
	for _, campo := range strings.Fields(saida.String()) {
		if !regexSha256.MatchString(campo) {
			return nil, novaFalha(codigoUso, "instalacao_incompativel", "O identificador do contêiner em execução é inválido.")
		}
		ids = append(ids, campo)
	}
	return ids, nil
}

func textoLinhas(saida string) []string {
	saida = strings.TrimRight(saida, "\r\n")
	if saida == "" {
		return nil
	}
	return strings.Split(saida, "\n")
}

type inspecaoImagemDocker struct {
	ID          string                 `json:"Id"`
	Config      *estruturaConfigImagem `json:"Config"`
	RepoDigests []string               `json:"RepoDigests"`
}

type estruturaConfigImagem struct {
	Labels map[string]string `json:"Labels"`
}

func (c *config) inspecionarImagem(ctx context.Context, ex Executor, referencia string) (*infoImagem, bool, error) {
	var saida, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        []string{"image", "inspect", referencia},
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &saida,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	if err != nil {
		texto := strings.ToLower(stderr.String())
		if texto == "" && saida.Len() == 0 {
			return nil, false, nil
		}
		if strings.Contains(texto, "no such image") || strings.Contains(texto, "no such object") || strings.Contains(texto, "not found") || strings.Contains(texto, "manifest unknown") {
			return nil, false, nil
		}
		return nil, false, classificarErroImagem(err, stderr.String(), "Não foi possível inspecionar a imagem no daemon.")
	}
	dados := bytes.TrimSpace(saida.Bytes())
	if len(dados) == 0 {
		return nil, false, nil
	}
	var lista []inspecaoImagemDocker
	if err := json.Unmarshal(dados, &lista); err != nil {
		return nil, false, novaFalha(codigoOperacional, "falha_imagem", "A inspeção da imagem devolveu um formato inesperado.")
	}
	if len(lista) == 0 {
		return nil, false, nil
	}
	if len(lista) != 1 {
		return nil, false, novaFalha(codigoOperacional, "falha_imagem", "A inspeção da imagem devolveu um formato inesperado.")
	}
	item := lista[0]
	id := strings.TrimSpace(item.ID)
	if !regexDigestImagem.MatchString(id) {
		return nil, false, novaFalha(codigoOperacional, "falha_imagem", "O identificador da imagem inspecionada é inválido.")
	}
	info := &infoImagem{ID: id, Labels: map[string]string{}, RepoDigests: []string{}}
	if item.Config != nil && item.Config.Labels != nil {
		info.Labels = item.Config.Labels
	}
	if item.RepoDigests != nil {
		info.RepoDigests = item.RepoDigests
	}
	info.Revisao = info.Labels[rotuloRevisaoImagem]
	return info, true, nil
}

func (c *config) inspecionarContainer(ctx context.Context, ex Executor, id string) (*infoContainer, error) {
	var saida, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        []string{"inspect", "--format", formatoInspectContainerApp, id},
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &saida,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	if err != nil {
		return nil, classificarErroImagem(err, stderr.String(), "Não foi possível inspecionar o contêiner da aplicação.")
	}
	linhas := textoLinhas(saida.String())
	if len(linhas) != 6 {
		return nil, novaFalha(codigoOperacional, "falha_imagem", "A inspeção do contêiner devolveu um formato inesperado.")
	}
	info := &infoContainer{
		ID:      strings.TrimSpace(linhas[0]),
		ImageID: strings.TrimSpace(linhas[1]),
		Imagem:  strings.TrimSpace(linhas[2]),
		Running: strings.TrimSpace(linhas[3]) == "true",
	}
	if !regexSha256.MatchString(info.ID) || !regexDigestImagem.MatchString(info.ImageID) || !info.Running {
		return nil, novaFalha(codigoUso, "instalacao_incompativel", "O contêiner da aplicação está parado ou tem identidade inválida.")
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

func classificarErroImagem(err error, stderr, mensagem string) error {
	texto := strings.ToLower(stderr)
	if strings.Contains(texto, "cannot connect") || strings.Contains(texto, "permission denied") ||
		strings.Contains(texto, "connection refused") || strings.Contains(texto, "error during connect") ||
		strings.Contains(texto, "failed to connect") || strings.Contains(texto, "daemon") {
		return falhaComDica(codigoOperacional, "falha_docker", mensagem, "Confira o serviço do Docker e as permissões do socket.")
	}
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, exec.ErrNotFound) {
		return falhaComDica(codigoOperacional, "falha_docker", mensagem, "Confira a instalação do Docker.")
	}
	return falhaComDica(codigoOperacional, "falha_docker", mensagem, "Confira o daemon Docker e as imagens locais.")
}

func (c *config) descobrirEstadoAtual(ctx context.Context, ex Executor) (*estadoAtual, error) {
	if c.modeloCompose == nil {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "A configuração do Compose ainda não foi validada.")
	}
	servicoApp := c.servicoAppLauncher()
	if servicoApp == "" {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "O serviço da aplicação nos env-files precisa ter um nome Compose válido.")
	}
	if _, existe := c.modeloCompose.Services[servicoApp]; !existe {
		return nil, novaFalha(codigoUso, "servico_ausente", fmt.Sprintf("O serviço %s não existe no Compose efetivo.", servicoApp))
	}
	ids, err := c.idsServicoEmExecucao(ctx, ex, servicoApp)
	if err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		return nil, novaFalha(codigoUso, "instalacao_ausente", fmt.Sprintf("O serviço %s não está em execução na instalação Compose.", servicoApp))
	}
	if len(ids) > 1 {
		return nil, novaFalha(codigoUso, "instalacao_incompativel", "Há mais de um contêiner em execução para o serviço da aplicação.")
	}
	container, err := c.inspecionarContainer(ctx, ex, ids[0])
	if err != nil {
		return nil, err
	}
	if container.Labels[rotuloProjetoCompose] != c.Projeto || container.Labels[rotuloServicoCompose] != servicoApp {
		return nil, novaFalha(codigoUso, "instalacao_incompativel", "O contêiner da aplicação não pertence ao projeto e ao serviço configurados.")
	}
	if !regexRevisao.MatchString(container.Revisao) {
		return nil, falhaComDica(codigoUso, "revisao_atual_invalida", "A imagem em execução não informa a revisão Git instalada.", "Confira o rótulo org.opencontainers.image.revision ou COMMIT_SHA do contêiner.")
	}
	atual := &estadoAtual{
		Revisao:  container.Revisao,
		Imagem:   container.Imagem,
		ImagemID: container.ImageID,
	}
	referenciaBackup, err := c.referenciaImagemBackupAtual(ctx, ex)
	if err != nil {
		return nil, err
	}
	if referenciaBackup != "" {
		atual.ImagemBackup = referenciaBackup
		if info, ok, err := c.inspecionarImagem(ctx, ex, referenciaBackup); err == nil && ok {
			atual.ImagemBackupID = info.ID
		}
	}
	return atual, nil
}

func (c *config) resolverDigestRegistro(ctx context.Context, ex Executor, referencia string) (string, error) {
	var saida, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        []string{"buildx", "imagetools", "inspect", "--format", "{{json .Manifest}}", referencia},
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &saida,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	if err != nil {
		texto := strings.ToLower(stderr.String())
		if strings.Contains(texto, "not found") || strings.Contains(texto, "manifest unknown") || strings.Contains(texto, "name unknown") || strings.Contains(texto, "unauthorized") {
			return "", falhaComDica(codigoOperacional, "sem_imagem_candidata", "A imagem candidata não foi encontrada no registro.", "Confira a tag publicada e as credenciais do registro.")
		}
		return "", falhaComDica(codigoOperacional, "falha_registro", "Não foi possível consultar o resumo da imagem candidata no registro.", "Confira a rede e o acesso ao registro da imagem.")
	}
	var manifesto struct {
		Digest string `json:"digest"`
	}
	if err := json.Unmarshal(saida.Bytes(), &manifesto); err != nil || !regexDigestImagem.MatchString(manifesto.Digest) {
		return "", novaFalha(codigoOperacional, "falha_registro", "O registro não devolveu um resumo de imagem válido.")
	}
	return manifesto.Digest, nil
}

func (c *config) puxarImagemExata(ctx context.Context, ex Executor, referencia string) error {
	var saida, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        []string{"pull", referencia},
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &saida,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	if err != nil {
		texto := strings.ToLower(stderr.String() + " " + saida.String())
		if strings.Contains(texto, "not found") || strings.Contains(texto, "manifest unknown") || strings.Contains(texto, "name unknown") || strings.Contains(texto, "unauthorized") {
			return falhaComDica(codigoOperacional, "sem_imagem_candidata", "A imagem exata da candidata não pôde ser baixada do registro.", "Confira a publicação e o acesso ao registro.")
		}
		return falhaComDica(codigoOperacional, "falha_imagem", "Não foi possível baixar a imagem exata da candidata.", "Confira a rede, o espaço em disco e o daemon Docker.")
	}
	return nil
}

func (c *config) construirImagem(ctx context.Context, ex Executor, args ...string) error {
	var saida, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome:        "docker",
		Args:        append([]string{"build"}, args...),
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &saida,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	if err != nil {
		return falhaComDica(codigoOperacional, "falha_imagem", "Não foi possível construir a imagem local da candidata.", "Confira o log de construção e o espaço em disco do daemon.")
	}
	return nil
}

func (c *config) criarWorktree(ctx context.Context, revisao string) (string, func(), error) {
	credencial, err := confirmarIdentidadeGit(c.DiretorioCompose)
	if err != nil {
		return "", nil, err
	}
	base := c.DiretorioEstado
	if credencial != nil {
		base = os.TempDir()
	}
	pai, err := os.MkdirTemp(base, "preparacao-")
	if err != nil {
		return "", nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível preparar o diretório temporário da candidata.")
	}
	if err := os.Chmod(pai, 0o700); err != nil {
		_ = os.RemoveAll(pai)
		return "", nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível ajustar o modo do diretório temporário.")
	}
	if credencial != nil {
		if err := os.Chown(pai, int(credencial.Uid), int(credencial.Gid)); err != nil {
			_ = os.RemoveAll(pai)
			return "", nil, novaFalha(codigoOperacional, "falha_arquivo", "Não foi possível entregar o diretório temporário à conta operacional.")
		}
	}
	fonte := filepath.Join(pai, "fonte")
	resultado, err := rodarGitEscrita(ctx, c.DiretorioCompose, "worktree", "add", "--detach", "--quiet", fonte, revisao)
	if err != nil {
		_ = os.RemoveAll(pai)
		return "", nil, err
	}
	if resultado.err != nil {
		_ = os.RemoveAll(pai)
		return "", nil, falhaComDica(codigoOperacional, "falha_git", "Não foi possível materializar a revisão candidata em worktree temporária.", "Confira o checkout e os objetos Git da revisão.")
	}
	limpar := func() {
		_, _ = rodarGitEscrita(context.Background(), c.DiretorioCompose, "worktree", "remove", "--force", fonte)
		_ = os.RemoveAll(pai)
	}
	return fonte, limpar, nil
}

func (c *config) inspecionarPreparada(ctx context.Context, ex Executor, imagem imagemPreparada) (bool, error) {
	if imagem.Revisao == "" || !regexRevisao.MatchString(imagem.Revisao) {
		return false, nil
	}
	switch imagem.OrigemImagem {
	case "registro":
		if !regexDigestImagem.MatchString(imagem.Identidade) {
			return false, nil
		}
		referencia := baseRepositorioImagem(imagem.Referencia) + "@" + imagem.Identidade
		info, ok, err := c.inspecionarImagem(ctx, ex, referencia)
		if err != nil || !ok {
			return false, err
		}
		return info.Revisao == imagem.Revisao, nil
	case "local":
		if !regexDigestImagem.MatchString(imagem.Identidade) {
			return false, nil
		}
		info, ok, err := c.inspecionarImagem(ctx, ex, imagem.Referencia)
		if err != nil || !ok {
			return false, err
		}
		return info.ID == imagem.Identidade && info.Revisao == imagem.Revisao, nil
	default:
		return false, nil
	}
}

func (c *config) verificarImagemConstruida(ctx context.Context, ex Executor, referencia, revisao string) (string, error) {
	info, ok, err := c.inspecionarImagem(ctx, ex, referencia)
	if err != nil {
		return "", err
	}
	if !ok || !regexDigestImagem.MatchString(info.ID) || info.Revisao != revisao {
		return "", falhaComDica(codigoOperacional, "falha_imagem", "A imagem construída não corresponde à revisão candidata.", "Confira o Dockerfile, o COMMIT_SHA e o daemon Docker.")
	}
	return info.ID, nil
}

type ledgerEntrada struct {
	Nome      string `json:"nome"`
	Checksum  string `json:"checksum"`
	Concluida bool   `json:"concluida"`
}

func (c *config) consultarLedgerVivo(ctx context.Context, ex Executor) ([]ledgerEntrada, string, error) {
	if c.alvoBanco == "" {
		return nil, "", novaFalha(codigoUso, "instalacao_incompativel", "O alvo do banco ainda não foi conferido.")
	}
	const sql = `SELECT coalesce(json_agg(json_build_object('nome', migration_name, 'checksum', checksum, 'concluida', (finished_at IS NOT NULL AND rolled_back_at IS NULL)) ORDER BY migration_name), '[]') FROM public._prisma_migrations WHERE rolled_back_at IS NULL;`
	var saida, stderr bytes.Buffer
	err := ex.Executar(ctx, Comando{
		Nome: "docker",
		Args: c.argumentosExecFixado("frequenciapp-man-aprendiz-plano", "psql", "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1",
			"-U", c.UsuarioBanco, "-d", c.NomeBanco, "-c", sql),
		Dir:         c.DiretorioCompose,
		Env:         ambienteCompose(),
		Stdout:      &saida,
		Stderr:      &stderr,
		SemTerminal: true,
	})
	if err != nil {
		return nil, "", falhaComDica(codigoOperacional, "falha_banco", "Não foi possível ler o histórico de migrações do banco.", "Confira o serviço do banco e a tabela _prisma_migrations.")
	}
	texto := strings.TrimSpace(saida.String())
	if texto == "" {
		return nil, "", novaFalha(codigoOperacional, "falha_banco", "O banco não devolveu o histórico de migrações.")
	}
	var entradas []ledgerEntrada
	if err := json.Unmarshal([]byte(texto), &entradas); err != nil {
		return nil, "", novaFalha(codigoOperacional, "falha_banco", "O histórico de migrações do banco é inválido.")
	}
	for i := range entradas {
		if !regexMigracao.MatchString(entradas[i].Nome) || !validarSha256(entradas[i].Checksum) {
			return nil, "", novaFalha(codigoOperacional, "falha_banco", "O histórico de migrações do banco contém um registro inválido.")
		}
	}
	sortLedger(entradas)
	dados, err := json.Marshal(entradas)
	if err != nil {
		return nil, "", novaFalha(codigoOperacional, "falha_banco", "Não foi possível serializar o histórico de migrações.")
	}
	return entradas, hashBytes(dados), nil
}

func sortLedger(entradas []ledgerEntrada) {
	sort.Slice(entradas, func(i, j int) bool { return entradas[i].Nome < entradas[j].Nome })
}

func (c *config) workerEsperado(ctx context.Context, ex Executor) (bool, error) {
	if c.modeloCompose == nil {
		return false, nil
	}
	if _, existe := c.modeloCompose.Services[servicoWorkerAtualizacao]; !existe {
		return false, nil
	}
	ids, err := c.idsServicoEmExecucao(ctx, ex, servicoWorkerAtualizacao)
	if err != nil {
		return false, err
	}
	if len(ids) == 0 {
		return false, nil
	}
	if len(ids) > 1 {
		return false, novaFalha(codigoUso, "instalacao_incompativel", "Há mais de um contêiner em execução para o serviço worker.")
	}
	container, err := c.inspecionarContainer(ctx, ex, ids[0])
	if err != nil {
		return false, err
	}
	if container.Labels[rotuloProjetoCompose] != c.Projeto || container.Labels[rotuloServicoCompose] != servicoWorkerAtualizacao {
		return false, novaFalha(codigoUso, "instalacao_incompativel", "O contêiner worker não pertence ao projeto e ao serviço configurados.")
	}
	return true, nil
}

func schemaMigradorValido(valor string) bool {
	if valor == "" || len(valor) > 63 || valor == "$user" || strings.ContainsRune(valor, '"') {
		return false
	}
	for _, caractere := range valor {
		if caractere < 0x20 || caractere == 0x7f {
			return false
		}
	}
	return true
}

func schemaEfetivoMigrador(ambiente map[string]string, conexao *url.URL) (string, bool) {
	if valor, existe := ambiente["DATABASE_SCHEMA"]; existe && valor != "" {
		if !schemaMigradorValido(valor) {
			return "", false
		}
		return valor, true
	}
	valores, err := url.ParseQuery(conexao.RawQuery)
	if err != nil {
		return "", false
	}
	schemas := valores["schema"]
	if len(schemas) > 1 {
		return "", false
	}
	if len(schemas) == 0 {
		return "public", true
	}
	if !schemaMigradorValido(schemas[0]) {
		return "", false
	}
	return schemas[0], true
}

func (c *config) conferirMigracaoNaPartidaEfetiva() error {
	servico := c.servicoAppLauncher()
	if servico == "" {
		return novaFalha(codigoUso, "configuracao_invalida", "O serviço da aplicação nos env-files precisa ter um nome Compose válido.")
	}
	valor, presente := c.valorAmbienteServico(servico, "MIGRAR_NA_PARTIDA")
	if !presente || valor != "false" {
		return falhaComDica(codigoRecusa, "migracao_na_partida_nao_desativada", "O Compose efetivo não mantém MIGRAR_NA_PARTIDA=false no serviço da aplicação.", "Corrija os env-files ou o Compose para desativar a migração na partida e repita.")
	}
	return nil
}

func (c *config) destinoMigracaoConferido() bool {
	servicoApp := c.servicoAppLauncher()
	if servicoApp == "" {
		return false
	}
	ambiente := c.ambienteServico(servicoApp)
	valor, existe := ambiente["DIRECT_URL"]
	if !existe {
		valor = ambiente["DATABASE_URL"]
	}
	if strings.TrimSpace(valor) == "" {
		return false
	}
	conexao, err := url.Parse(valor)
	if err != nil || (conexao.Scheme != "postgres" && conexao.Scheme != "postgresql") {
		return false
	}
	if !strings.EqualFold(conexao.Hostname(), c.ServicoBanco) {
		return false
	}
	if porta := conexao.Port(); porta != "" && porta != "5432" {
		return false
	}
	if conexao.User == nil || conexao.User.Username() != c.UsuarioBanco {
		return false
	}
	if strings.TrimPrefix(conexao.Path, "/") != c.NomeBanco {
		return false
	}
	schema, ok := schemaEfetivoMigrador(ambiente, conexao)
	return ok && schema == "public"
}
