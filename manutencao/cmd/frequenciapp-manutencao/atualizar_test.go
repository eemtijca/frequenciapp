// Contratos do plano, preparação e qualificação da atualização.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

type imagemFalsa struct {
	id          string
	revisao     string
	repoDigests []string
}

type executorAtualizacaoFalso struct {
	mu                 sync.Mutex
	chamadas           []Comando
	composicaoJSON     string
	hashCompose        string
	dbID               string
	appID              string
	workerID           string
	workerAtivo        bool
	imagemIDAtual      string
	imagemRefAtual     string
	revisaoAtual       string
	imagens            map[string]imagemFalsa
	pullImagens        map[string]imagemFalsa
	digests            map[string]string
	pullFalha          map[string]bool
	buildFalha         bool
	buildIDs           map[string]string
	revisaoBuild       string
	ledgerVivo         []ledgerEntrada
	ledgerQualificacao []ledgerEntrada
	baseLedger         []ledgerEntrada
	intervalo          []ledgerEntrada
	baseImagemID       string
	execucoesCandidata int
	falharMigrador     string
	containers         map[string]string
	redes              map[string]string
	contador           int
}

func novoExecutorAtualizacaoFalso() *executorAtualizacaoFalso {
	return &executorAtualizacaoFalso{
		hashCompose:    hashComposeTeste,
		dbID:           strings.Repeat("d", 64),
		appID:          strings.Repeat("e", 64),
		imagemIDAtual:  "sha256:" + strings.Repeat("a", 64),
		imagemRefAtual: "exemplo/frequenciapp:local",
		imagens:        map[string]imagemFalsa{},
		pullImagens:    map[string]imagemFalsa{},
		digests:        map[string]string{},
		pullFalha:      map[string]bool{},
		buildIDs:       map[string]string{},
		containers:     map[string]string{},
		redes:          map[string]string{},
		composicaoJSON: `{"name":"frequenciapp-teste","services":{"db":{"image":"postgres:17-alpine"},"app":{"image":"exemplo/frequenciapp:local","environment":{"MIGRAR_NA_PARTIDA":"false","DIRECT_URL":"postgresql://frequencia:senha@db:5432/frequencia?schema=public"}},"backup-planilhas":{"image":"exemplo/frequenciapp-backup:local"}}}`,
	}
}

func escreverSaida(c Comando, texto string) error {
	if c.Stdout == nil || texto == "" {
		return nil
	}
	_, err := io.WriteString(c.Stdout, texto)
	return err
}

func escreverErro(c Comando, texto string) {
	if c.Stderr != nil {
		_, _ = io.WriteString(c.Stderr, texto)
	}
}

func contemSequencia(args []string, sequencia ...string) bool {
	for i := 0; i+len(sequencia) <= len(args); i++ {
		ok := true
		for j := range sequencia {
			if args[i+j] != sequencia[j] {
				ok = false
				break
			}
		}
		if ok {
			return true
		}
	}
	return false
}

func valorApos(args []string, chave string) string {
	for i := 0; i+1 < len(args); i++ {
		if args[i] == chave {
			return args[i+1]
		}
	}
	return ""
}

func valorLabel(args []string) string {
	for i := 0; i+1 < len(args); i++ {
		if args[i] == "--label" || args[i] == "--filter" {
			valor := strings.TrimPrefix(args[i+1], "label=")
			if token, ok := strings.CutPrefix(valor, rotuloQualificacao+"="); ok {
				return token
			}
		}
	}
	return ""
}

func (e *executorAtualizacaoFalso) Executar(ctx context.Context, c Comando) error {
	_ = ctx
	e.mu.Lock()
	defer e.mu.Unlock()
	cp := c
	cp.Args = append([]string(nil), c.Args...)
	e.chamadas = append(e.chamadas, cp)
	switch {
	case len(c.Args) > 0 && c.Args[0] == "compose":
		return e.executarComposeFalso(c)
	case len(c.Args) >= 2 && c.Args[0] == "image" && c.Args[1] == "inspect":
		return e.executarImagemInspectFalsa(c)
	case len(c.Args) >= 3 && c.Args[0] == "buildx" && c.Args[1] == "imagetools" && c.Args[2] == "inspect":
		return e.executarDigestFalso(c)
	case len(c.Args) >= 2 && c.Args[0] == "pull":
		return e.executarPullFalso(c)
	case len(c.Args) >= 2 && c.Args[0] == "build":
		return e.executarBuildFalso(c)
	case len(c.Args) >= 2 && c.Args[0] == "network":
		return e.executarNetworkFalso(c)
	case len(c.Args) >= 2 && c.Args[0] == "ps":
		return e.executarDockerPsFalso(c)
	case len(c.Args) >= 2 && c.Args[0] == "rm":
		if len(c.Args) >= 3 {
			delete(e.containers, c.Args[len(c.Args)-1])
		}
		return nil
	case len(c.Args) >= 2 && c.Args[0] == "run":
		return e.executarRunFalso(c)
	case len(c.Args) >= 2 && c.Args[0] == "exec":
		return e.executarExecFalso(c)
	case len(c.Args) >= 2 && c.Args[0] == "inspect":
		return e.executarInspectContainerFalso(c)
	default:
		return nil
	}
}

func (e *executorAtualizacaoFalso) Iniciar(context.Context, Comando) (Processo, error) {
	return nil, errors.New("iniciar não suportado no dublê")
}

func (e *executorAtualizacaoFalso) executarComposeFalso(c Comando) error {
	args := c.Args
	if contemSequencia(args, "config", "--format", "json") {
		return escreverSaida(c, e.composicaoJSON)
	}
	if index := indexDe(args, "--hash"); index >= 0 && index+1 < len(args) {
		return escreverSaida(c, args[index+1]+" "+e.hashCompose+"\n")
	}
	if contemSequencia(args, "ps", "-q") {
		servico := args[len(args)-1]
		id := ""
		switch servico {
		case "db":
			id = e.dbID
		case "app":
			id = e.appID
		case "worker":
			if e.workerAtivo {
				id = e.workerID
			}
		}
		return escreverSaida(c, id+"\n")
	}
	if contemSequencia(args, "inspect", "--format") {
		return nil
	}
	return nil
}

func indexDe(args []string, valor string) int {
	for i, arg := range args {
		if arg == valor {
			return i
		}
	}
	return -1
}

func (e *executorAtualizacaoFalso) executarImagemInspectFalsa(c Comando) error {
	referencia := c.Args[len(c.Args)-1]
	imagem, ok := e.imagens[referencia]
	if !ok {
		escreverErro(c, "Error response from daemon: No such image: "+referencia)
		return errors.New("exit status 1")
	}
	labels := map[string]string{}
	if imagem.revisao != "" {
		labels[rotuloRevisaoImagem] = imagem.revisao
	}
	labelsJSON, _ := json.Marshal(labels)
	digestsJSON, _ := json.Marshal(imagem.repoDigests)
	return escreverSaida(c, imagem.id+"\n"+string(labelsJSON)+"\n"+string(digestsJSON)+"\n")
}

func (e *executorAtualizacaoFalso) executarDigestFalso(c Comando) error {
	referencia := c.Args[len(c.Args)-1]
	digest, ok := e.digests[referencia]
	if !ok {
		escreverErro(c, "manifest unknown")
		return errors.New("exit status 1")
	}
	return escreverSaida(c, fmt.Sprintf(`{"digest":%q}`, digest))
}

func (e *executorAtualizacaoFalso) executarPullFalso(c Comando) error {
	referencia := c.Args[len(c.Args)-1]
	if e.pullFalha[referencia] {
		escreverErro(c, "manifest unknown")
		return errors.New("exit status 1")
	}
	if imagem, ok := e.pullImagens[referencia]; ok {
		e.imagens[referencia] = imagem
	}
	return nil
}

func (e *executorAtualizacaoFalso) executarBuildFalso(c Comando) error {
	if e.buildFalha {
		escreverErro(c, "build falhou")
		return errors.New("exit status 1")
	}
	tag := valorApos(c.Args, "-t")
	if tag == "" {
		return nil
	}
	id := e.buildIDs[tag]
	if id == "" {
		e.contador++
		id = fmt.Sprintf("sha256:%064x", e.contador)
	}
	revisao := e.revisaoBuild
	for _, arg := range c.Args {
		if valor, ok := strings.CutPrefix(arg, "COMMIT_SHA="); ok {
			revisao = valor
		}
	}
	e.imagens[tag] = imagemFalsa{id: id, revisao: revisao}
	return nil
}

func (e *executorAtualizacaoFalso) executarNetworkFalso(c Comando) error {
	switch c.Args[1] {
	case "create":
		nome := c.Args[len(c.Args)-1]
		e.redes[valorLabel(c.Args)] = nome
		return nil
	case "rm":
		for label, nome := range e.redes {
			if nome == c.Args[len(c.Args)-1] {
				delete(e.redes, label)
				return nil
			}
		}
		escreverErro(c, "network not found")
		return errors.New("exit status 1")
	case "ls":
		token := valorLabel(c.Args)
		if nome, ok := e.redes[token]; ok {
			return escreverSaida(c, nome+"\n")
		}
		return nil
	}
	return nil
}

func (e *executorAtualizacaoFalso) executarDockerPsFalso(c Comando) error {
	token := valorLabel(c.Args)
	for id, label := range e.containers {
		if label == token {
			if err := escreverSaida(c, id+"\n"); err != nil {
				return err
			}
		}
	}
	return nil
}

func (e *executorAtualizacaoFalso) executarRunFalso(c Comando) error {
	if contemSequencia(c.Args, "run", "--rm") {
		return e.executarMigradorFalso(c)
	}
	token := valorLabel(c.Args)
	e.contador++
	id := fmt.Sprintf("%064x", e.contador)
	e.containers[id] = token
	return escreverSaida(c, id+"\n")
}

func (e *executorAtualizacaoFalso) executarMigradorFalso(c Comando) error {
	imagem := ""
	for i, arg := range c.Args {
		if arg == "--env" && i+1 < len(c.Args) && c.Args[i+1] == "DIRECT_URL" {
			imagem = c.Args[len(c.Args)-2]
			break
		}
	}
	if imagem == "" {
		return errors.New("migrador sem imagem")
	}
	theEnv := strings.Join(c.Env, "\n")
	if !strings.Contains(theEnv, "DIRECT_URL=postgresql://") {
		escreverErro(c, "DIRECT_URL ausente")
		return errors.New("exit status 1")
	}
	if e.falharMigrador == imagem {
		escreverErro(c, "falha sintética do migrador")
		return errors.New("exit status 1")
	}
	if imagem == e.baseImagemID {
		e.ledgerQualificacao = append([]ledgerEntrada(nil), e.baseLedger...)
		return escreverSaida(c, "[migrar] Aplicada: base\n")
	}
	e.execucoesCandidata++
	if e.execucoesCandidata == 1 {
		e.ledgerQualificacao = append(append([]ledgerEntrada(nil), e.baseLedger...), e.intervalo...)
		return escreverSaida(c, "[migrar] Aplicada: intervalo\n")
	}
	return escreverSaida(c, "[migrar] Banco já está na última revisão.\n")
}

func (e *executorAtualizacaoFalso) executarExecFalso(c Comando) error {
	if contemSequencia(c.Args, "--user", "postgres", "pg_isready") {
		return nil
	}
	if contemSequencia(c.Args, "psql") {
		if contemSequencia(c.Args, "--user", "postgres") {
			entradas := e.ledgerQualificacao
			if entradas == nil {
				entradas = []ledgerEntrada{}
			}
			dados, _ := json.Marshal(entradas)
			return escreverSaida(c, string(dados)+"\n")
		}
		entradas := e.ledgerVivo
		if entradas == nil {
			entradas = []ledgerEntrada{}
		}
		dados, _ := json.Marshal(entradas)
		return escreverSaida(c, string(dados)+"\n")
	}
	return nil
}

func (e *executorAtualizacaoFalso) executarInspectContainerFalso(c Comando) error {
	formato := valorApos(c.Args, "--format")
	id := c.Args[len(c.Args)-1]
	if formato != formatoInspectContainerApp {
		if id == e.dbID {
			return escreverSaida(c, e.hashCompose+"|frequenciapp-teste|db|"+e.dbID+"|true\n")
		}
		return nil
	}
	servico := "app"
	revisao := e.revisaoAtual
	imagemID := e.imagemIDAtual
	if id == e.workerID {
		servico = "worker"
	} else if id != e.appID {
		return nil
	}
	labels := map[string]string{
		rotuloProjetoCompose: "frequenciapp-teste",
		rotuloServicoCompose: servico,
		rotuloRevisaoImagem:  revisao,
	}
	labelsJSON, _ := json.Marshal(labels)
	env := []string{"COMMIT_SHA=" + revisao}
	envJSON, _ := json.Marshal(env)
	return escreverSaida(c, id+"\n"+imagemID+"\n"+e.imagemRefAtual+"\ntrue\n"+string(labelsJSON)+"\n"+string(envJSON)+"\n")
}

func (e *executorAtualizacaoFalso) comandosCom(substring string) []Comando {
	e.mu.Lock()
	defer e.mu.Unlock()
	resultado := make([]Comando, 0)
	for _, chamada := range e.chamadas {
		if strings.Contains(strings.Join(chamada.Args, " "), substring) {
			resultado = append(resultado, chamada)
		}
	}
	return resultado
}

func (e *executorAtualizacaoFalso) contemChamada(substring string) bool {
	return len(e.comandosCom(substring)) > 0
}

func gitTeste(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	saida, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %s em %s: %v\n%s", strings.Join(args, " "), dir, err, saida)
	}
	return strings.TrimSpace(string(saida))
}

func gitSemErroTeste(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	saida, err := cmd.Output()
	if err != nil {
		t.Fatalf("git %s em %s: %v", strings.Join(args, " "), dir, err)
	}
	return string(saida)
}

func escreverArquivoRepo(t *testing.T, dir, caminho, conteudo string) {
	t.Helper()
	completo := filepath.Join(dir, caminho)
	if err := os.MkdirAll(filepath.Dir(completo), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(completo, []byte(conteudo), 0o644); err != nil {
		t.Fatal(err)
	}
}

func prepararRepoAtualizacao(t *testing.T, a *ambienteTeste, migracaoBase string) (string, string) {
	t.Helper()
	gitTeste(t, a.Dir, "init", "-b", "main")
	gitTeste(t, a.Dir, "config", "user.email", "qa@escola.exemplo")
	gitTeste(t, a.Dir, "config", "user.name", "QA")
	gitTeste(t, a.Dir, "add", ".")
	gitTeste(t, a.Dir, "commit", "-m", "base")
	if migracaoBase != "" {
		escreverArquivoRepo(t, a.Dir, "prisma/migrations/"+migracaoBase+"/migration.sql", "SELECT 1;\n")
		gitTeste(t, a.Dir, "add", ".")
		gitTeste(t, a.Dir, "commit", "-m", "migracao base")
	}
	base := gitTeste(t, a.Dir, "rev-parse", "HEAD")
	remoto := filepath.Join(t.TempDir(), "remoto.git")
	if err := os.MkdirAll(remoto, 0o755); err != nil {
		t.Fatal(err)
	}
	gitTeste(t, remoto, "init", "--bare")
	gitTeste(t, remoto, "symbolic-ref", "HEAD", "refs/heads/main")
	gitTeste(t, a.Dir, "remote", "add", "origin", remoto)
	gitTeste(t, a.Dir, "push", "origin", "main")
	gitTeste(t, a.Dir, "fetch", "origin")
	return base, remoto
}

func criarCommitCandidato(t *testing.T, dir, arquivo, conteudo, nomeMigracao string) string {
	t.Helper()
	escreverArquivoRepo(t, dir, arquivo, conteudo)
	if nomeMigracao != "" {
		escreverArquivoRepo(t, dir, "prisma/migrations/"+nomeMigracao+"/migration.sql", "SELECT 2;\n")
	}
	gitTeste(t, dir, "add", ".")
	gitTeste(t, dir, "commit", "-m", "candidata")
	return gitTeste(t, dir, "rev-parse", "HEAD")
}

func recarregarConfigTeste(t *testing.T, a *ambienteTeste) {
	t.Helper()
	gravarMapaConfig(t, a.Caminho, a.Mapa)
	cfg, err := carregarConfig(a.Caminho)
	if err != nil {
		t.Fatal(err)
	}
	a.CFG = cfg
}

func configurarReleaseTeste(t *testing.T, a *ambienteTeste, release string) {
	t.Helper()
	a.Mapa["atualizacao"].(map[string]any)["canal"] = "release"
	a.Mapa["atualizacao"].(map[string]any)["release"] = release
	recarregarConfigTeste(t, a)
}

func fixarRevisaoTeste(t *testing.T, valor string) {
	t.Helper()
	anterior := revisao
	revisao = valor
	t.Cleanup(func() { revisao = anterior })
}

func TestPlanoEPreparoReleaseQualificado(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, remoto := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	candidato := criarCommitCandidato(t, a.Dir, "app.txt", "nova\n", "20261217000000_nova")
	gitTeste(t, a.Dir, "tag", "v1.0.0", candidato)
	gitTeste(t, a.Dir, "tag", "v9.0.0-rc1", candidato)
	gitTeste(t, a.Dir, "push", "origin", "main", "--tags")
	gitTeste(t, a.Dir, "fetch", "origin")
	_ = remoto
	configurarReleaseTeste(t, a, "ultima")

	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	digestApp := "sha256:" + strings.Repeat("1", 64)
	digestBackup := "sha256:" + strings.Repeat("2", 64)
	ex.digests["exemplo/frequenciapp:1.0.0"] = digestApp
	ex.digests["exemplo/frequenciapp-backup:1.0.0"] = digestBackup
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	ex.pullImagens["exemplo/frequenciapp@"+digestApp] = imagemFalsa{id: "sha256:" + strings.Repeat("3", 64), revisao: candidato, repoDigests: []string{"exemplo/frequenciapp@" + digestApp}}
	ex.pullImagens["exemplo/frequenciapp-backup@"+digestBackup] = imagemFalsa{id: "sha256:" + strings.Repeat("4", 64), revisao: candidato, repoDigests: []string{"exemplo/frequenciapp-backup@" + digestBackup}}

	antesMain := gitTeste(t, a.Dir, "rev-parse", "origin/main")
	antesRefs := gitSemErroTeste(t, a.Dir, "show-ref")
	resp, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano release: %v", err)
	}
	var plano planoAtualizacao
	dados, _ := json.Marshal(resp.Dados["atualizacao"])
	if err := json.Unmarshal(dados, &plano); err != nil {
		t.Fatal(err)
	}
	if plano.Alvo.Tag != "v1.0.0" || plano.Alvo.Revisao != candidato {
		t.Fatalf("alvo inesperado: %+v", plano.Alvo)
	}
	if !plano.PreparacaoNecessaria || !plano.BuildNecessario || plano.PlanoHash != nil {
		t.Fatalf("plano deveria exigir preparação sem hash: %+v", plano)
	}
	if len(plano.MigracoesNovas) != 1 || plano.MigracoesNovas[0] != "20261217000000_nova" {
		t.Fatalf("migrações novas: %v", plano.MigracoesNovas)
	}
	if plano.ManutencaoDesatualizada || !plano.Qualificacao.Exigida || plano.Qualificacao.Estado != "ausente" {
		t.Fatalf("classificação inesperada: %+v", plano)
	}
	if plano.Aplicavel || !contains(plano.Impedimentos, "preparacao_necessaria") {
		t.Fatalf("aplicabilidade inesperada: %+v", plano.Impedimentos)
	}
	if _, err := os.Stat(a.CFG.DiretorioEstado); !os.IsNotExist(err) {
		t.Fatalf("plano criou estado: %v", err)
	}
	if ex.contemChamada("pull ") || ex.contemChamada(" build ") {
		t.Fatal("plano baixou ou construiu imagem")
	}
	if gitTeste(t, a.Dir, "rev-parse", "origin/main") != antesMain || gitSemErroTeste(t, a.Dir, "show-ref") != antesRefs {
		t.Fatal("plano alterou refs Git")
	}

	resp, err = comandoAtualizarPreparar(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("preparar release: %v", err)
	}
	if ex.contemChamada("build ") {
		t.Fatal("preparar release construiu imagem")
	}
	preparado := lerCandidatoPreparado(a.CFG)
	if preparado == nil || preparado.Imagem.Identidade != digestApp || preparado.ImagemBackup.Identidade != digestBackup {
		t.Fatalf("preparado ausente ou incompleto: %+v", preparado)
	}
	info, err := os.Stat(caminhoPreparado(a.CFG))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("arquivo preparado: %v, modo %v", err, info)
	}

	instantesPreparado, _ := os.ReadFile(caminhoPreparado(a.CFG))
	resp, err = comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano após preparar: %v", err)
	}
	dados, _ = json.Marshal(resp.Dados["atualizacao"])
	plano = planoAtualizacao{}
	if err := json.Unmarshal(dados, &plano); err != nil {
		t.Fatal(err)
	}
	if plano.PreparacaoNecessaria || plano.PlanoHash == nil || len(*plano.PlanoHash) != 64 {
		t.Fatalf("plano deveria fechar hash: %+v", plano)
	}
	if plano.Aplicavel || plano.ProximaAcao != "atualizar qualificar" {
		t.Fatalf("plano sem qualificação deveria reter: %+v", plano)
	}
	depoisPreparado, _ := os.ReadFile(caminhoPreparado(a.CFG))
	if string(instantesPreparado) != string(depoisPreparado) {
		t.Fatal("plano alterou o candidato preparado")
	}

	ex.baseImagemID = ex.imagemIDAtual
	ex.baseLedger = ex.ledgerVivo
	ex.intervalo = []ledgerEntrada{{Nome: "20261217000000_nova", Checksum: hashBytes([]byte("SELECT 2;\n")), Concluida: true}}
	resp, err = comandoAtualizarQualificar(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("qualificar release: %v", err)
	}
	evidencia, ok := resp.Dados["qualificacao"].(*evidenciaQualificacao)
	if !ok || evidencia.Estado != "aprovada" || evidencia.IdentidadeCandidata != digestApp {
		t.Fatalf("evidência inesperada: %+v", resp.Dados["qualificacao"])
	}
	caminhoEvid := caminhoEvidenciaQualificacao(a.CFG, base, digestApp)
	info, err = os.Stat(caminhoEvid)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("evidência: %v, modo %v", err, info)
	}

	resp, err = comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano após qualificar: %v", err)
	}
	dados, _ = json.Marshal(resp.Dados["atualizacao"])
	plano = planoAtualizacao{}
	if err := json.Unmarshal(dados, &plano); err != nil {
		t.Fatal(err)
	}
	if !plano.Aplicavel || plano.Qualificacao.Estado != "aprovada" || plano.ProximaAcao != "atualizar aplicar" {
		t.Fatalf("plano deveria estar aplicável: %+v", plano)
	}
	hashAnterior := *plano.PlanoHash

	ex.ledgerVivo = append(ex.ledgerVivo, ledgerEntrada{Nome: "20261218000000_manual", Checksum: hashBytes([]byte("SELECT 3;\n")), Concluida: true})
	resp, err = comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano após drift: %v", err)
	}
	dados, _ = json.Marshal(resp.Dados["atualizacao"])
	plano = planoAtualizacao{}
	if err := json.Unmarshal(dados, &plano); err != nil {
		t.Fatal(err)
	}
	if plano.Qualificacao.Estado != "invalida" || plano.Aplicavel {
		t.Fatalf("drift do ledger deveria invalidar a qualificação: %+v", plano)
	}
	if plano.PlanoHash == nil || *plano.PlanoHash == hashAnterior {
		t.Fatal("drift do ledger deveria mudar o planoHash")
	}
}

func TestPlanoReleaseIgnoraTagNaoAncestral(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, _ := prepararRepoAtualizacao(t, a, "")
	fixarRevisaoTeste(t, base)
	// Branch fora da principal com tag maior não deve ser escolhida.
	gitTeste(t, a.Dir, "checkout", "-b", "fora", base)
	fora := criarCommitCandidato(t, a.Dir, "fora.txt", "fora\n", "")
	gitTeste(t, a.Dir, "tag", "v2.0.0", fora)
	gitTeste(t, a.Dir, "checkout", "main")
	candidato := criarCommitCandidato(t, a.Dir, "app.txt", "nova\n", "20261217000000_nova")
	gitTeste(t, a.Dir, "tag", "v1.0.0", candidato)
	gitTeste(t, a.Dir, "tag", "v3.0.0-rc1", candidato)
	gitTeste(t, a.Dir, "push", "origin", "main", "--tags")
	gitTeste(t, a.Dir, "fetch", "origin")
	configurarReleaseTeste(t, a, "ultima")
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.digests["exemplo/frequenciapp:1.0.0"] = "sha256:" + strings.Repeat("1", 64)
	ex.digests["exemplo/frequenciapp-backup:1.0.0"] = "sha256:" + strings.Repeat("2", 64)
	resp, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano: %v", err)
	}
	plano := planoDeRespostaTeste(t, resp)
	if plano.Alvo.Tag != "v1.0.0" || plano.Alvo.Revisao != candidato {
		t.Fatalf("tag escolhida: %+v", plano.Alvo)
	}
}

func TestPlanoSemRelease(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, _ := prepararRepoAtualizacao(t, a, "")
	fixarRevisaoTeste(t, base)
	configurarReleaseTeste(t, a, "ultima")
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	_, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.motivo != "sem_release" {
		t.Fatalf("motivo: %s", f.motivo)
	}
}

func TestPlanoMainDescobertaSemEscritaEPreparo(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, remoto := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	// Outro clone publica a candidata; o checkout local fica atrás.
	outro := t.TempDir()
	trabalho := filepath.Join(outro, "fonte")
	if err := os.MkdirAll(outro, 0o755); err != nil {
		t.Fatal(err)
	}
	gitTeste(t, outro, "clone", "-b", "main", remoto, trabalho)
	gitTeste(t, trabalho, "config", "user.email", "qa@escola.exemplo")
	gitTeste(t, trabalho, "config", "user.name", "QA")
	candidato := criarCommitCandidato(t, trabalho, "app.txt", "remota\n", "20261217000000_nova")
	gitTeste(t, trabalho, "push", "origin", "main")

	a.Mapa["atualizacao"].(map[string]any)["canal"] = "main"
	recarregarConfigTeste(t, a)
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	ex.digests = map[string]string{}

	antesMain := gitTeste(t, a.Dir, "rev-parse", "origin/main")
	resp, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano main: %v", err)
	}
	plano := planoDeRespostaTeste(t, resp)
	if plano.Alvo.Referencia != "origin/main" || plano.Alvo.Revisao != candidato || plano.Alvo.Imagem.OrigemImagem != "local" {
		t.Fatalf("alvo main: %+v", plano.Alvo)
	}
	if !plano.PreparacaoNecessaria || plano.PlanoHash != nil || !plano.MigracoesDesconhecidas {
		t.Fatalf("plano main antes do fetch: %+v", plano)
	}
	if gitTeste(t, a.Dir, "rev-parse", "origin/main") != antesMain {
		t.Fatal("plano main alterou refs")
	}
	if ex.contemChamada(" fetch ") || ex.contemChamada(" build ") || ex.contemChamada("pull ") {
		t.Fatal("plano main executou escrita")
	}

	ex.revisaoBuild = candidato
	appID := "sha256:" + strings.Repeat("5", 64)
	backupID := "sha256:" + strings.Repeat("6", 64)
	ex.buildIDs["exemplo/frequenciapp:main-"+candidato[:12]] = appID
	ex.buildIDs["exemplo/frequenciapp-backup:main-"+candidato[:12]] = backupID
	_, err = comandoAtualizarPreparar(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("preparar main: %v", err)
	}
	if gitTeste(t, a.Dir, "rev-parse", "origin/main") != candidato {
		t.Fatal("preparar main não atualizou a referência remota")
	}
	restos, _ := filepath.Glob(filepath.Join(a.CFG.DiretorioEstado, "preparacao-*"))
	if len(restos) != 0 {
		t.Fatalf("worktree temporária deixada: %v", restos)
	}
	preparado := lerCandidatoPreparado(a.CFG)
	if preparado == nil || preparado.Revisao != candidato || preparado.Imagem.Identidade != appID || preparado.ImagemBackup.Identidade != backupID {
		t.Fatalf("preparado main: %+v", preparado)
	}

	resp, err = comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano após preparar main: %v", err)
	}
	plano = planoDeRespostaTeste(t, resp)
	if plano.PreparacaoNecessaria || plano.PlanoHash == nil || plano.MigracoesDesconhecidas || len(plano.MigracoesNovas) != 1 {
		t.Fatalf("plano main preparado: %+v", plano)
	}
	if plano.ManutencaoDesatualizada {
		t.Fatal("candidata sem alteração em manutencao não deveria sinalizar manutenção desatualizada")
	}

	ex.baseImagemID = ex.imagemIDAtual
	ex.baseLedger = ex.ledgerVivo
	ex.intervalo = []ledgerEntrada{{Nome: "20261217000000_nova", Checksum: hashBytes([]byte("SELECT 2;\n")), Concluida: true}}
	if _, err := comandoAtualizarQualificar(t.Context(), ex, &opcoes{config: a.Caminho}); err != nil {
		t.Fatalf("qualificar main: %v", err)
	}
	resp, err = comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano main qualificado: %v", err)
	}
	plano = planoDeRespostaTeste(t, resp)
	if !plano.Aplicavel || plano.Qualificacao.Estado != "aprovada" {
		t.Fatalf("plano main qualificado: %+v", plano)
	}

	// Rebuild local muda o ID da tag e invalida preparo, plano e evidência.
	novoID := "sha256:" + strings.Repeat("7", 64)
	ex.imagens["exemplo/frequenciapp:main-"+candidato[:12]] = imagemFalsa{id: novoID, revisao: candidato}
	resp, err = comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano após rebuild: %v", err)
	}
	plano = planoDeRespostaTeste(t, resp)
	if !plano.PreparacaoNecessaria || plano.PlanoHash != nil || plano.Aplicavel {
		t.Fatalf("rebuild deveria invalidar o plano: %+v", plano)
	}
}

func TestPrepararReleaseBuscaReferenciasAusentes(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, remoto := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	outro := t.TempDir()
	trabalho := filepath.Join(outro, "fonte")
	if err := os.MkdirAll(outro, 0o755); err != nil {
		t.Fatal(err)
	}
	gitTeste(t, outro, "clone", "-b", "main", remoto, trabalho)
	gitTeste(t, trabalho, "config", "user.email", "qa@escola.exemplo")
	gitTeste(t, trabalho, "config", "user.name", "QA")
	candidato := criarCommitCandidato(t, trabalho, "app.txt", "publicada\n", "20261217000000_nova")
	gitTeste(t, trabalho, "tag", "v1.0.0", candidato)
	gitTeste(t, trabalho, "push", "origin", "main", "--tags")
	configurarReleaseTeste(t, a, "ultima")
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	digestApp := "sha256:" + strings.Repeat("1", 64)
	digestBackup := "sha256:" + strings.Repeat("2", 64)
	ex.digests["exemplo/frequenciapp:1.0.0"] = digestApp
	ex.digests["exemplo/frequenciapp-backup:1.0.0"] = digestBackup
	ex.pullImagens["exemplo/frequenciapp@"+digestApp] = imagemFalsa{id: "sha256:" + strings.Repeat("3", 64), revisao: candidato}
	ex.pullImagens["exemplo/frequenciapp-backup@"+digestBackup] = imagemFalsa{id: "sha256:" + strings.Repeat("4", 64), revisao: candidato}
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}

	_, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.motivo != "ref_nao_resolvida" {
		t.Fatalf("motivo antes do fetch: %s", f.motivo)
	}
	if _, err := comandoAtualizarPreparar(t.Context(), ex, &opcoes{config: a.Caminho}); err != nil {
		t.Fatalf("preparar release com fetch: %v", err)
	}
	if gitTeste(t, a.Dir, "rev-parse", "v1.0.0^{commit}") != candidato {
		t.Fatal("preparar release não buscou a tag")
	}
	preparado := lerCandidatoPreparado(a.CFG)
	if preparado == nil || preparado.Revisao != candidato || preparado.Imagem.Identidade != digestApp {
		t.Fatalf("preparado release: %+v", preparado)
	}
}

func TestQualificarSemPreparoRecusa(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, _ := prepararRepoAtualizacao(t, a, "")
	fixarRevisaoTeste(t, base)
	candidato := criarCommitCandidato(t, a.Dir, "app.txt", "nova\n", "20261217000000_nova")
	gitTeste(t, a.Dir, "tag", "v1.0.0", candidato)
	gitTeste(t, a.Dir, "push", "origin", "main", "--tags")
	gitTeste(t, a.Dir, "fetch", "origin")
	configurarReleaseTeste(t, a, "ultima")
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.digests["exemplo/frequenciapp:1.0.0"] = "sha256:" + strings.Repeat("1", 64)
	ex.digests["exemplo/frequenciapp-backup:1.0.0"] = "sha256:" + strings.Repeat("2", 64)
	_, err := comandoAtualizarQualificar(t.Context(), ex, &opcoes{config: a.Caminho})
	f := exigirFalhaTeste(t, err, codigoRecusa)
	if f.motivo != "preparacao_necessaria" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if ex.contemChamada("pull ") || ex.contemChamada(" build ") || ex.contemChamada("run -d") {
		t.Fatal("qualificar tentou preparar ou executar o ensaio")
	}
	if _, err := os.Stat(a.CFG.DiretorioEstado); !os.IsNotExist(err) {
		t.Fatalf("recusa criou estado: %v", err)
	}
}

func TestQualificarFalhaGravaReprovadaELimpa(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, _ := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	candidato := criarCommitCandidato(t, a.Dir, "app.txt", "nova\n", "20261217000000_nova")
	gitTeste(t, a.Dir, "tag", "v1.0.0", candidato)
	gitTeste(t, a.Dir, "push", "origin", "main", "--tags")
	gitTeste(t, a.Dir, "fetch", "origin")
	configurarReleaseTeste(t, a, "ultima")
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	digestApp := "sha256:" + strings.Repeat("1", 64)
	digestBackup := "sha256:" + strings.Repeat("2", 64)
	ex.digests["exemplo/frequenciapp:1.0.0"] = digestApp
	ex.digests["exemplo/frequenciapp-backup:1.0.0"] = digestBackup
	ex.pullImagens["exemplo/frequenciapp@"+digestApp] = imagemFalsa{id: "sha256:" + strings.Repeat("3", 64), revisao: candidato}
	ex.pullImagens["exemplo/frequenciapp-backup@"+digestBackup] = imagemFalsa{id: "sha256:" + strings.Repeat("4", 64), revisao: candidato}
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	ex.baseLedger = ex.ledgerVivo
	ex.intervalo = []ledgerEntrada{{Nome: "20261217000000_nova", Checksum: hashBytes([]byte("SELECT 2;\n")), Concluida: true}}
	if _, err := comandoAtualizarPreparar(t.Context(), ex, &opcoes{config: a.Caminho}); err != nil {
		t.Fatalf("preparar: %v", err)
	}
	ex.baseImagemID = ex.imagemIDAtual
	ex.falharMigrador = "exemplo/frequenciapp@" + digestApp
	_, err := comandoAtualizarQualificar(t.Context(), ex, &opcoes{config: a.Caminho})
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.motivo != "qualificacao_reprovada" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	var evidencia evidenciaQualificacao
	dados, err := lerJSONPrivado(caminhoEvidenciaQualificacao(a.CFG, base, digestApp), limiteManifestoBytes, &evidencia)
	if err != nil || len(dados) == 0 {
		t.Fatalf("evidência reprovada ausente: %v", err)
	}
	if evidencia.Estado != "reprovada" || evidencia.Motivo != "intervalo" {
		t.Fatalf("evidência reprovada: %+v", evidencia)
	}
	if len(ex.containers) != 0 || len(ex.redes) != 0 {
		t.Fatalf("limpeza incompleta: contêineres=%v redes=%v", ex.containers, ex.redes)
	}
	resp, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano após reprovação: %v", err)
	}
	plano := planoDeRespostaTeste(t, resp)
	if plano.Qualificacao.Estado != "reprovada" || plano.Aplicavel {
		t.Fatalf("plano deveria reter reprovada: %+v", plano)
	}
}

func TestPlanoSinalizaManutencaoDesatualizada(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, _ := prepararRepoAtualizacao(t, a, "")
	fixarRevisaoTeste(t, base)
	candidato := criarCommitCandidato(t, a.Dir, "manutencao/arquivo.go", "package main\n", "")
	gitTeste(t, a.Dir, "tag", "v1.0.0", candidato)
	gitTeste(t, a.Dir, "push", "origin", "main", "--tags")
	gitTeste(t, a.Dir, "fetch", "origin")
	configurarReleaseTeste(t, a, "ultima")
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.digests["exemplo/frequenciapp:1.0.0"] = "sha256:" + strings.Repeat("1", 64)
	ex.digests["exemplo/frequenciapp-backup:1.0.0"] = "sha256:" + strings.Repeat("2", 64)
	resp, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano: %v", err)
	}
	plano := planoDeRespostaTeste(t, resp)
	if !plano.ManutencaoDesatualizada || !contains(plano.Impedimentos, "manutencao_desatualizada") {
		t.Fatalf("manutenção desatualizada não sinalizada: %+v", plano)
	}
}

func TestPlanoRecusaRevisaoAtualInvalida(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, _ := prepararRepoAtualizacao(t, a, "")
	fixarRevisaoTeste(t, base)
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = "curta"
	_, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	f := exigirFalhaTeste(t, err, codigoUso)
	if f.motivo != "revisao_atual_invalida" {
		t.Fatalf("motivo: %s", f.motivo)
	}
}

func TestDestinoMigracaoConferido(t *testing.T) {
	base := config{Projeto: "frequenciapp-teste", ServicoBanco: "db", NomeBanco: "frequencia", UsuarioBanco: "frequencia"}
	servico := func(ambiente map[string]any) *config {
		copia := base
		copia.modeloCompose = &modeloCompose{Services: map[string]servicoCompose{
			"app": {Environment: ambiente},
		}}
		return &copia
	}
	if !servico(map[string]any{"DIRECT_URL": "postgresql://frequencia:senha@db:5432/frequencia?schema=public"}).destinoMigracaoConferido() {
		t.Fatal("URL direta correta recusada")
	}
	if !servico(map[string]any{"DATABASE_URL": "postgresql://frequencia:senha@db/frequencia"}).destinoMigracaoConferido() {
		t.Fatal("fallback para DATABASE_URL correto recusado")
	}
	for nome, ambiente := range map[string]map[string]any{
		"host divergente":    {"DIRECT_URL": "postgresql://frequencia:senha@outro:5432/frequencia"},
		"banco divergente":   {"DIRECT_URL": "postgresql://frequencia:senha@db:5432/outro"},
		"usuário divergente": {"DIRECT_URL": "postgresql://outro:senha@db:5432/frequencia"},
		"schema divergente":  {"DIRECT_URL": "postgresql://frequencia:senha@db:5432/frequencia?schema=outro"},
		"direto vazio":       {"DIRECT_URL": "", "DATABASE_URL": "postgresql://frequencia:senha@db:5432/frequencia"},
		"sem URL":            {},
	} {
		if servico(ambiente).destinoMigracaoConferido() {
			t.Fatalf("%s não foi recusado", nome)
		}
	}
}

func TestWorkerEsperadoNaFilaAtiva(t *testing.T) {
	a := criarAmbienteTeste(t)
	a.Mapa["atualizacao"].(map[string]any)["canal"] = "main"
	recarregarConfigTeste(t, a)
	ex := novoExecutorAtualizacaoFalso()
	ex.composicaoJSON = `{"name":"frequenciapp-teste","services":{"db":{"image":"postgres:17-alpine"},"app":{"image":"exemplo/frequenciapp:local","environment":{"MIGRAR_NA_PARTIDA":"false"}},"worker":{"image":"exemplo/frequenciapp:local"}}}`
	ex.workerID = strings.Repeat("f", 64)
	if err := a.CFG.validarCompose(t.Context(), ex); err != nil {
		t.Fatal(err)
	}
	esperado, err := a.CFG.workerEsperado(t.Context(), ex)
	if err != nil || esperado {
		t.Fatalf("worker parado: %v, %v", esperado, err)
	}
	ex.workerAtivo = true
	esperado, err = a.CFG.workerEsperado(t.Context(), ex)
	if err != nil || !esperado {
		t.Fatalf("worker ativo: %v, %v", esperado, err)
	}
}

func planoDeRespostaTeste(t *testing.T, resp resposta) planoAtualizacao {
	t.Helper()
	var plano planoAtualizacao
	dados, err := json.Marshal(resp.Dados["atualizacao"])
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(dados, &plano); err != nil {
		t.Fatal(err)
	}
	return plano
}

func contains(lista []string, valor string) bool {
	for _, item := range lista {
		if item == valor {
			return true
		}
	}
	return false
}
