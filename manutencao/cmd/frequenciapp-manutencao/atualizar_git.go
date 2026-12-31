// Resolução de referências Git, diffs de migrações e detecção de manutenção.
package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var tempoLimiteOperacaoGitRemota = 10 * time.Minute

type alvoRevisao struct {
	Canal      string
	Tag        string
	Referencia string
	Revisao    string
}

var (
	regexTagRelease = regexp.MustCompile(`^v([0-9]+)\.([0-9]+)\.([0-9]+)$`)
	regexMigracao   = regexp.MustCompile(`^[0-9]{14}_[a-z0-9_]{1,120}$`)
	regexRevisao    = regexp.MustCompile(`^[a-f0-9]{40}$`)
	regexUidGit     = regexp.MustCompile(`^(?:0|[1-9][0-9]*)$`)
)

type tagRelease struct {
	Nome    string
	Maior   int
	Menor   int
	Patch   int
	Revisao string
}

func parseUidGit(valor string) (uint32, bool) {
	if !regexUidGit.MatchString(valor) {
		return 0, false
	}
	numero, err := strconv.ParseUint(valor, 10, 64)
	if err != nil || numero > 4294967294 {
		return 0, false
	}
	return uint32(numero), true
}

func ambienteGitComEuid(euid int) []string {
	ambiente := []string{
		"PATH=" + valorAmbiente("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"),
		"HOME=" + valorAmbiente("HOME", "/root"),
		"TMPDIR=" + valorAmbiente("TMPDIR", "/tmp"),
		"LC_ALL=C",
		"GIT_TERMINAL_PROMPT=0",
	}
	for _, chave := range []string{"SSH_AUTH_SOCK"} {
		if valor, presente := os.LookupEnv(chave); presente {
			ambiente = append(ambiente, chave+"="+valor)
		}
	}
	if euid == 0 {
		if sudoUid, presente := os.LookupEnv("SUDO_UID"); presente {
			if _, valido := parseUidGit(sudoUid); valido {
				ambiente = append(ambiente, "SUDO_UID="+sudoUid)
			}
		}
	}
	return ambiente
}

func ambienteGit() []string {
	return ambienteGitComEuid(os.Geteuid())
}

func valorAmbiente(chave, padrao string) string {
	if valor := os.Getenv(chave); valor != "" {
		return valor
	}
	return padrao
}

type resultadoGit struct {
	saida    []byte
	stderr   []byte
	err      error
	codigo   int
	executou bool
}

func confirmarIdentidadeGit(diretorio string) (*syscall.Credential, error) {
	info, err := os.Lstat(diretorio)
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return nil, falhaComDica(codigoOperacional, "falha_git", "O checkout não permite confirmar a conta operacional antes da escrita.", "Confira o diretório do checkout e as permissões de escrita.")
	}
	dono, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return nil, falhaComDica(codigoOperacional, "falha_git", "Não foi possível confirmar a conta operacional do checkout.", "Confira a propriedade do checkout.")
	}
	gitInfo, err := os.Lstat(filepath.Join(diretorio, ".git"))
	if err != nil || gitInfo.Mode()&os.ModeSymlink != 0 || (!gitInfo.IsDir() && !gitInfo.Mode().IsRegular()) {
		return nil, falhaComDica(codigoOperacional, "falha_git", "Os metadados Git do checkout não permitem confirmar a conta operacional.", "Confira a propriedade e o formato de .git.")
	}
	gitDono, ok := gitInfo.Sys().(*syscall.Stat_t)
	if !ok || gitDono.Uid != dono.Uid {
		return nil, falhaComDica(codigoOperacional, "falha_git", "O checkout e os metadados Git não pertencem à mesma conta operacional.", "Confira a propriedade do checkout e de .git antes de repetir.")
	}
	euid := os.Geteuid()
	if euid != 0 {
		if dono.Uid != uint32(euid) {
			return nil, falhaComDica(codigoOperacional, "falha_git", "O checkout não pertence à conta que executa a escrita.", "Execute com a conta dona do checkout ou confira a instalação.")
		}
		return nil, nil
	}
	if dono.Uid == 0 {
		return nil, nil
	}
	gid := dono.Gid
	if gid == 0 {
		gid = dono.Uid
	}
	return &syscall.Credential{Uid: dono.Uid, Gid: gid, Groups: []uint32{gid}}, nil
}

func credencialOperacionalGit(diretorio string) (*syscall.Credential, bool) {
	credencial, err := confirmarIdentidadeGit(diretorio)
	if err != nil || credencial == nil {
		return nil, false
	}
	return credencial, true
}

func executarGit(ctx context.Context, diretorio string, credencial *syscall.Credential, args ...string) resultadoGit {
	argumentos := make([]string, 0, len(args)+2)
	argumentos = append(argumentos, "-C", diretorio)
	argumentos = append(argumentos, args...)
	comando := exec.CommandContext(ctx, "git", argumentos...)
	comando.Env = ambienteGit()
	atributos := &syscall.SysProcAttr{Setpgid: true}
	if credencial != nil {
		atributos.Credential = credencial
	}
	comando.SysProcAttr = atributos
	comando.Cancel = func() error {
		if comando.Process == nil {
			return os.ErrProcessDone
		}
		return syscall.Kill(-comando.Process.Pid, syscall.SIGTERM)
	}
	comando.WaitDelay = 10 * time.Second
	var saida, stderr bytes.Buffer
	comando.Stdout = &saida
	comando.Stderr = &stderr
	err := comando.Run()
	if ctx.Err() != nil && comando.Process != nil {
		_ = syscall.Kill(-comando.Process.Pid, syscall.SIGKILL)
	}
	resultado := resultadoGit{saida: saida.Bytes(), stderr: stderr.Bytes(), err: err, executou: true}
	if err == nil {
		return resultado
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		resultado.codigo = exitErr.ExitCode()
	} else {
		resultado.codigo = -1
	}
	return resultado
}

func rodarGit(ctx context.Context, diretorio string, args ...string) resultadoGit {
	credencial, err := confirmarIdentidadeGit(diretorio)
	if err != nil {
		return resultadoGit{err: err, codigo: codigoOperacional}
	}
	return executarGit(ctx, diretorio, credencial, args...)
}

func rodarGitEscrita(ctx context.Context, diretorio string, args ...string) (resultadoGit, error) {
	credencial, err := confirmarIdentidadeGit(diretorio)
	if err != nil {
		return resultadoGit{}, err
	}
	return executarGit(ctx, diretorio, credencial, args...), nil
}

func exigirGit(ctx context.Context, diretorio, motivo string, args ...string) (string, error) {
	resultado := rodarGit(ctx, diretorio, args...)
	if resultado.err != nil {
		if f, ok := resultado.err.(*falha); ok {
			return "", f
		}
		return "", falhaComDica(codigoOperacional, motivo, "Não foi possível consultar o repositório Git da instalação.", "Confira o checkout e as referências do repositório.")
	}
	return strings.TrimSpace(string(resultado.saida)), nil
}

func exigirGitEscrita(ctx context.Context, diretorio, motivo string, args ...string) (string, error) {
	resultado, err := rodarGitEscrita(ctx, diretorio, args...)
	if err != nil {
		return "", err
	}
	if resultado.err != nil {
		return "", falhaComDica(codigoOperacional, motivo, "Não foi possível atualizar o repositório Git da instalação.", "Confira o checkout e as referências do repositório.")
	}
	return strings.TrimSpace(string(resultado.saida)), nil
}

func dividirReferenciaMain(referencia string) (string, string, error) {
	partes := strings.SplitN(strings.TrimSpace(referencia), "/", 2)
	if len(partes) != 2 || partes[0] == "" || partes[1] == "" || strings.ContainsAny(referencia, "\r\n\x00") {
		return "", "", novaFalha(codigoUso, "configuracao_invalida", "A referência main precisa estar no formato remoto/ramo.")
	}
	return partes[0], partes[1], nil
}

func lerRemotas(ctx context.Context, diretorio, remoto string, padroes ...string) (map[string]string, error) {
	args := []string{"ls-remote"}
	if len(padroes) > 0 && strings.HasPrefix(padroes[0], "--tags") {
		args = append(args, "--tags")
		padroes = padroes[1:]
	}
	args = append(args, remoto)
	args = append(args, padroes...)
	ctxRemoto, cancelar := context.WithTimeout(ctx, tempoLimiteOperacaoGitRemota)
	defer cancelar()
	saida, err := exigirGit(ctxRemoto, diretorio, "falha_git", args...)
	if err != nil {
		return nil, err
	}
	refs := make(map[string]string)
	for _, linha := range strings.Split(saida, "\n") {
		campos := strings.Fields(linha)
		if len(campos) != 2 || !regexRevisao.MatchString(campos[0]) {
			continue
		}
		refs[campos[1]] = campos[0]
	}
	return refs, nil
}

func commitExiste(ctx context.Context, diretorio, revisao string) bool {
	if !regexRevisao.MatchString(revisao) {
		return false
	}
	resultado := rodarGit(ctx, diretorio, "cat-file", "-e", revisao+"^{commit}")
	return resultado.err == nil
}

type resultadoAncestralidade int

const (
	ancestralNao resultadoAncestralidade = iota
	ancestralSim
	ancestralInconclusiva
)

func repositorioRaso(ctx context.Context, diretorio string) (bool, error) {
	saida, err := exigirGit(ctx, diretorio, "falha_git", "rev-parse", "--is-shallow-repository")
	if err != nil {
		return false, err
	}
	return strings.TrimSpace(saida) == "true", nil
}

func verificarAncestralidade(ctx context.Context, diretorio, candidato, base string) (resultadoAncestralidade, error) {
	if candidato == base {
		return ancestralSim, nil
	}
	if !commitExiste(ctx, diretorio, candidato) || !commitExiste(ctx, diretorio, base) {
		return ancestralInconclusiva, nil
	}
	raso, err := repositorioRaso(ctx, diretorio)
	if err != nil {
		return ancestralInconclusiva, nil
	}
	resultado := rodarGit(ctx, diretorio, "merge-base", "--is-ancestor", candidato, base)
	if resultado.err == nil {
		return ancestralSim, nil
	}
	if resultado.codigo == 1 && !raso {
		return ancestralNao, nil
	}
	return ancestralInconclusiva, nil
}

func erroAncestralidadeInconclusiva(nomeTag string) error {
	return falhaComDica(codigoOperacional, "ancestralidade_inconclusiva", "A ancestralidade da tag estável "+nomeTag+" não pôde ser demonstrada com os objetos e o histórico locais.", "Execute atualizar preparar para materializar as referências e o histórico ou atualize o repositório e repita.")
}

func listarTagsEstaveis(ctx context.Context, diretorio, remoto string) ([]tagRelease, error) {
	refs, err := lerRemotas(ctx, diretorio, remoto, "--tags", "refs/tags/v*")
	if err != nil {
		return nil, err
	}
	diretos := make(map[string]string)
	peelados := make(map[string]string)
	for ref, sha := range refs {
		if strings.HasSuffix(ref, "^{}") {
			peelados[strings.TrimSuffix(ref, "^{}")] = sha
		} else {
			diretos[ref] = sha
		}
	}
	tags := make([]tagRelease, 0)
	for ref, sha := range diretos {
		nome := strings.TrimPrefix(ref, "refs/tags/")
		combinacao := regexTagRelease.FindStringSubmatch(nome)
		if combinacao == nil {
			continue
		}
		maior, errMaior := strconv.Atoi(combinacao[1])
		menor, errMenor := strconv.Atoi(combinacao[2])
		patch, errPatch := strconv.Atoi(combinacao[3])
		if errMaior != nil || errMenor != nil || errPatch != nil {
			continue
		}
		revisao := sha
		if peelado := peelados[ref]; peelado != "" {
			revisao = peelado
		}
		if !regexRevisao.MatchString(revisao) {
			continue
		}
		tags = append(tags, tagRelease{Nome: nome, Maior: maior, Menor: menor, Patch: patch, Revisao: revisao})
	}
	sort.Slice(tags, func(i, j int) bool {
		if tags[i].Maior != tags[j].Maior {
			return tags[i].Maior > tags[j].Maior
		}
		if tags[i].Menor != tags[j].Menor {
			return tags[i].Menor > tags[j].Menor
		}
		if tags[i].Patch != tags[j].Patch {
			return tags[i].Patch > tags[j].Patch
		}
		return tags[i].Nome > tags[j].Nome
	})
	return tags, nil
}

func resolverRevisaoAlvo(ctx context.Context, cfg *config) (*alvoRevisao, error) {
	diretorio := cfg.DiretorioCompose
	if _, err := exigirGit(ctx, diretorio, "checkout_nao_git", "rev-parse", "--git-dir"); err != nil {
		return nil, falhaComDica(codigoOperacional, "checkout_nao_git", "O diretório Compose não é um checkout Git.", "Use um diretório de instalação com histórico Git para consultar a atualização.")
	}
	remoto, ramo, err := dividirReferenciaMain(cfg.Atualizacao.ReferenciaMain)
	if err != nil {
		return nil, err
	}
	if cfg.Atualizacao.Canal == "main" {
		refs, err := lerRemotas(ctx, diretorio, remoto, "refs/heads/"+ramo)
		if err != nil {
			return nil, err
		}
		revisao := refs["refs/heads/"+ramo]
		if revisao == "" {
			return nil, falhaComDica(codigoOperacional, "ref_nao_resolvida", "A referência main não foi encontrada no repositório remoto.", "Confira atualizacao.referenciaMain no par ativo.")
		}
		return &alvoRevisao{Canal: "main", Referencia: cfg.Atualizacao.ReferenciaMain, Revisao: revisao}, nil
	}
	if cfg.Atualizacao.Canal != "release" {
		return nil, novaFalha(codigoUso, "configuracao_invalida", "O canal de atualização precisa ser release ou main.")
	}
	tags, err := listarTagsEstaveis(ctx, diretorio, remoto)
	if err != nil {
		return nil, err
	}
	if cfg.Atualizacao.Release != "ultima" {
		procurada := cfg.Atualizacao.Release
		for _, tag := range tags {
			if tag.Nome == procurada {
				return &alvoRevisao{Canal: "release", Tag: tag.Nome, Referencia: tag.Nome, Revisao: tag.Revisao}, nil
			}
		}
		return nil, falhaComDica(codigoOperacional, "ref_nao_resolvida", "A release configurada não foi encontrada no repositório remoto.", "Confira atualizacao.release ou aguarde a publicação da tag.")
	}
	if len(tags) == 0 {
		return nil, falhaComDica(codigoOperacional, "sem_release", "Nenhuma release estável foi publicada ainda.", "Escolha o canal main de forma explícita ou aguarde a primeira tag vX.Y.Z.")
	}
	refsMain, err := lerRemotas(ctx, diretorio, remoto, "refs/heads/"+ramo)
	if err != nil {
		return nil, err
	}
	revisaoMainRemota := refsMain["refs/heads/"+ramo]
	if revisaoMainRemota == "" || !regexRevisao.MatchString(revisaoMainRemota) {
		return nil, falhaComDica(codigoOperacional, "ref_nao_resolvida", "A branch principal não foi encontrada no repositório remoto.", "Confira atualizacao.referenciaMain no par ativo.")
	}
	for _, tag := range tags {
		if !commitExiste(ctx, diretorio, tag.Revisao) {
			return nil, erroAncestralidadeInconclusiva(tag.Nome)
		}
		resultado, err := verificarAncestralidade(ctx, diretorio, tag.Revisao, revisaoMainRemota)
		if err != nil {
			return nil, err
		}
		if resultado == ancestralInconclusiva {
			return nil, erroAncestralidadeInconclusiva(tag.Nome)
		}
		if resultado == ancestralSim {
			return &alvoRevisao{Canal: "release", Tag: tag.Nome, Referencia: tag.Nome, Revisao: tag.Revisao}, nil
		}
	}
	return nil, falhaComDica(codigoOperacional, "sem_release", "Nenhuma tag estável disponível pertence à branch principal.", "Verifique as tags publicadas ou use o canal main de forma explícita.")
}

func executarFetchReferencias(ctx context.Context, cfg *config) (string, error) {
	remoto, ramo, err := dividirReferenciaMain(cfg.Atualizacao.ReferenciaMain)
	if err != nil {
		return "", err
	}
	diretorio := cfg.DiretorioCompose
	ctxFetch, cancelar := context.WithTimeout(ctx, tempoLimiteOperacaoGitRemota)
	defer cancelar()
	raso, err := repositorioRaso(ctxFetch, diretorio)
	if err != nil {
		return "", err
	}
	argumentos := []string{"fetch", "--tags", "--prune", "--force"}
	if raso {
		argumentos = append(argumentos, "--unshallow")
	}
	argumentos = append(argumentos, remoto, "+refs/heads/"+ramo+":refs/remotes/"+remoto+"/"+ramo)
	_, err = exigirGitEscrita(ctxFetch, diretorio, "falha_git", argumentos...)
	if err != nil {
		return "", err
	}
	revisao, err := exigirGit(ctx, diretorio, "falha_git", "rev-parse", "--verify", "refs/remotes/"+remoto+"/"+ramo+"^{commit}")
	if err != nil || !regexRevisao.MatchString(revisao) {
		return "", falhaComDica(codigoOperacional, "falha_git", "Não foi possível resolver a branch principal depois do fetch.", "Confira a referência remota e os objetos do repositório.")
	}
	return revisao, nil
}

func prepararFetchReferencias(ctx context.Context, cfg *config) (string, error) {
	return executarFetchReferencias(ctx, cfg)
}

type migracaoEvidencia struct {
	Nome   string `json:"nome"`
	Sha256 string `json:"sha256"`
}

func migracoesDaRevisao(ctx context.Context, diretorio, revisao string) ([]migracaoEvidencia, error) {
	saida, err := exigirGit(ctx, diretorio, "falha_git", "ls-tree", "-r", "--name-only", revisao, "--", "prisma/migrations")
	if err != nil {
		return nil, err
	}
	nomes := make([]string, 0)
	for _, linha := range strings.Split(saida, "\n") {
		linha = strings.TrimSpace(linha)
		partes := strings.Split(linha, "/")
		if len(partes) != 4 || partes[0] != "prisma" || partes[1] != "migrations" || partes[3] != "migration.sql" {
			continue
		}
		if regexMigracao.MatchString(partes[2]) {
			nomes = append(nomes, partes[2])
		}
	}
	sort.Strings(nomes)
	migracoes := make([]migracaoEvidencia, 0, len(nomes))
	for _, nome := range nomes {
		resultado := rodarGit(ctx, diretorio, "show", revisao+":prisma/migrations/"+nome+"/migration.sql")
		if resultado.err != nil {
			return nil, falhaComDica(codigoOperacional, "falha_git", "Não foi possível ler uma migração da revisão instalada.", "Confira os objetos Git da revisão instalada.")
		}
		migracoes = append(migracoes, migracaoEvidencia{Nome: nome, Sha256: hashBytes(resultado.saida)})
	}
	return migracoes, nil
}

func migracoesEntre(ctx context.Context, diretorio, base, alvo string) ([]migracaoEvidencia, bool, error) {
	if !commitExiste(ctx, diretorio, base) || !commitExiste(ctx, diretorio, alvo) {
		return nil, false, nil
	}
	saida, err := exigirGit(ctx, diretorio, "falha_git", "diff", "--name-only", base+".."+alvo, "--", "prisma/migrations")
	if err != nil {
		return nil, true, err
	}
	nomes := make(map[string]struct{})
	for _, linha := range strings.Split(saida, "\n") {
		linha = strings.TrimSpace(linha)
		if linha == "" {
			continue
		}
		const prefixo = "prisma/migrations/"
		if !strings.HasPrefix(linha, prefixo) {
			continue
		}
		resto := strings.TrimPrefix(linha, prefixo)
		partes := strings.Split(resto, "/")
		if len(partes) == 0 || !regexMigracao.MatchString(partes[0]) {
			continue
		}
		nomes[partes[0]] = struct{}{}
	}
	lista := make([]string, 0, len(nomes))
	for nome := range nomes {
		lista = append(lista, nome)
	}
	sort.Strings(lista)
	migracoes := make([]migracaoEvidencia, 0, len(lista))
	for _, nome := range lista {
		resultado := rodarGit(ctx, diretorio, "show", alvo+":prisma/migrations/"+nome+"/migration.sql")
		if resultado.err != nil {
			return nil, true, falhaComDica(codigoOperacional, "falha_git", "Não foi possível ler uma migração da revisão candidata.", "Confira os objetos Git da revisão candidata.")
		}
		migracoes = append(migracoes, migracaoEvidencia{Nome: nome, Sha256: hashBytes(resultado.saida)})
	}
	return migracoes, true, nil
}

func manutencaoDesatualizada(ctx context.Context, diretorio, revisaoBinario, revisaoCandidata string) bool {
	if revisaoBinario == revisaoCandidata {
		return false
	}
	if !regexRevisao.MatchString(revisaoBinario) || !commitExiste(ctx, diretorio, revisaoBinario) || !commitExiste(ctx, diretorio, revisaoCandidata) {
		return true
	}
	saida, err := exigirGit(ctx, diretorio, "falha_git", "diff", "--name-only", revisaoBinario+".."+revisaoCandidata, "--", "manutencao")
	if err != nil {
		return true
	}
	return strings.TrimSpace(saida) != ""
}
