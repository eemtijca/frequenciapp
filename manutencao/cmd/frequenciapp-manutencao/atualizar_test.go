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
	"syscall"
	"testing"
	"time"
)

type imagemFalsa struct {
	id          string
	revisao     string
	repoDigests []string
}

type executorAtualizacaoFalso struct {
	mu                    sync.Mutex
	chamadas              []Comando
	composicaoJSON        string
	hashCompose           string
	dbID                  string
	appID                 string
	workerID              string
	workerAtivo           bool
	imagemIDAtual         string
	imagemRefAtual        string
	revisaoAtual          string
	imagens               map[string]imagemFalsa
	pullImagens           map[string]imagemFalsa
	digests               map[string]string
	pullFalha             map[string]bool
	buildFalha            bool
	buildIDs              map[string]string
	revisaoBuild          string
	ledgerVivo            []ledgerEntrada
	ledgerQualificacao    []ledgerEntrada
	baseLedger            []ledgerEntrada
	intervalo             []ledgerEntrada
	baseImagemID          string
	execucoesCandidata    int
	falharMigrador        string
	containers            map[string]string
	redes                 map[string]string
	contador              int
	falhasProntidao       int
	redeRespostaPerdida   bool
	falhaRemocaoRede      bool
	removerImagemAposBase string
	servicoAppFalso       string
	appParado             bool
	workerParado          bool
	workerRevisao         string
	workerImagemID        string
	workerImagemRef       string
	workerStartedAt       string
	appStartedAt          string
	appHealth             string
	workerHealth          string
	tarefaStartedAtCriada string
	tarefaStartedAtVazia  bool
	tarefaImageIDCriada   string
	bancoVivoOID          string
	appPerdeSaudeAoLerOID bool
	tarefas               map[string]*tarefaFalsa
	tarefaFicaRodando     bool
	tarefaExitCode        string
	logTarefa             string
	ledgerAposMigracao    []ledgerEntrada
	ledgerAtualizado      bool
	falharUpServico       string
	upIniciaCandidato     bool
	falhaUpConsumida      bool
	falharCriarTarefa     bool
	falharIniciarTarefa   bool
	falhaIniciarSemInicio bool
	sessoesEmTransacao    int
	travasDDL             int
	migracoesIniciadas    int
	antesDeSubir          func(servico string)
}

type tarefaFalsa struct {
	id            string
	imageID       string
	status        string
	exitCode      string
	startedAt     string
	restartPolicy string
	imagem        string
	rede          string
	ambiente      string
	argumentos    []string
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
		tarefas:        map[string]*tarefaFalsa{},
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
	if c.Nome == "age" || (len(c.Args) > 0 && contemSequencia(c.Args, "pg_dump")) {
		e.mu.Lock()
		cp := c
		cp.Args = append([]string(nil), c.Args...)
		e.chamadas = append(e.chamadas, cp)
		e.mu.Unlock()
		if c.Nome == "age" {
			if c.Stdin != nil && c.Stdout != nil {
				_, err := io.Copy(c.Stdout, c.Stdin)
				return err
			}
			return nil
		}
		return escreverSaida(c, "DUMP-CIFRADO")
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	cp := c
	cp.Args = append([]string(nil), c.Args...)
	e.chamadas = append(e.chamadas, cp)
	if contemSequencia(c.Args, scriptConferirTerminoNoBanco) {
		return escreverSaida(c, "0\n")
	}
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
	case len(c.Args) >= 2 && c.Args[0] == "create":
		return e.executarCreateTarefaFalsa(c)
	case len(c.Args) >= 2 && c.Args[0] == "start":
		return e.executarStartTarefaFalsa(c)
	case len(c.Args) >= 2 && c.Args[0] == "logs":
		return e.executarLogsTarefaFalsa(c)
	case len(c.Args) >= 2 && c.Args[0] == "rm":
		if len(c.Args) >= 3 {
			ultimo := c.Args[len(c.Args)-1]
			if _, ok := e.tarefas[ultimo]; ok {
				delete(e.tarefas, ultimo)
				return nil
			}
			delete(e.containers, ultimo)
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

func (e *executorAtualizacaoFalso) estadoContainer(servico string) (bool, string, string, string, string, string) {
	if servico == servicoWorkerAtualizacao {
		revisao := e.workerRevisao
		if revisao == "" {
			revisao = e.revisaoAtual
		}
		imagemID := e.workerImagemID
		if imagemID == "" {
			imagemID = e.imagemIDAtual
		}
		ref := e.workerImagemRef
		if ref == "" {
			ref = e.imagemRefAtual
		}
		health := e.workerHealth
		if health == "" {
			health = "healthy"
		}
		started := e.workerStartedAt
		return !e.workerParado && e.workerAtivo, revisao, imagemID, ref, health, started
	}
	health := e.appHealth
	if health == "" {
		health = "healthy"
	}
	return !e.appParado, e.revisaoAtual, e.imagemIDAtual, e.imagemRefAtual, health, e.appStartedAt
}

func (e *executorAtualizacaoFalso) executarCreateTarefaFalsa(c Comando) error {
	if e.falharCriarTarefa {
		escreverErro(c, "falha sintetica ao criar tarefa")
		return errors.New("exit status 1")
	}
	nome := valorApos(c.Args, "--name")
	imagem := c.Args[len(c.Args)-2]
	rede := valorApos(c.Args, "--network")
	restart := valorApos(c.Args, "--restart")
	arquivo := valorApos(c.Args, "--env-file")
	ambiente := ""
	if arquivo != "" {
		if dados, err := os.ReadFile(arquivo); err == nil {
			ambiente = string(dados)
		} else {
			escreverErro(c, "env-file ausente")
			return errors.New("exit status 1")
		}
	}
	e.contador++
	imageID := e.imagemIDAtual
	if imagemReal, ok := e.imagens[imagem]; ok && imagemReal.id != "" {
		imageID = imagemReal.id
	}
	if e.tarefaImageIDCriada != "" {
		imageID = e.tarefaImageIDCriada
	}
	startedAt := "0001-01-01T00:00:00Z"
	if e.tarefaStartedAtVazia {
		startedAt = ""
	} else if e.tarefaStartedAtCriada != "" {
		startedAt = e.tarefaStartedAtCriada
	}
	tarefa := &tarefaFalsa{
		id: fmt.Sprintf("%064x", 700000+e.contador), imageID: imageID, status: "created", exitCode: "0",
		startedAt: startedAt, restartPolicy: restart, imagem: imagem, rede: rede, ambiente: ambiente,
		argumentos: append([]string(nil), c.Args...),
	}
	e.tarefas[nome] = tarefa
	return escreverSaida(c, tarefa.id+"\n")
}

func (e *executorAtualizacaoFalso) executarStartTarefaFalsa(c Comando) error {
	nome := c.Args[len(c.Args)-1]
	tarefa, existe := e.tarefas[nome]
	if !existe {
		escreverErro(c, "No such object: "+nome)
		return errors.New("exit status 1")
	}
	if e.falharIniciarTarefa {
		escreverErro(c, "falha sintetica ao iniciar tarefa")
		if e.falhaIniciarSemInicio {
			return &erroExecucao{nome: "docker", err: errors.New("execução não iniciada"), semInicio: true}
		}
		return errors.New("exit status 1")
	}
	e.migracoesIniciadas++
	tarefa.startedAt = "2026-12-18T00:00:00Z"
	if e.tarefaFicaRodando {
		tarefa.status = "running"
		return nil
	}
	tarefa.status = "exited"
	if e.tarefaExitCode != "" {
		tarefa.exitCode = e.tarefaExitCode
	}
	if tarefa.exitCode == "0" && e.ledgerAposMigracao != nil && !e.ledgerAtualizado {
		e.ledgerVivo = append([]ledgerEntrada(nil), e.ledgerAposMigracao...)
		e.ledgerAtualizado = true
	}
	return escreverSaida(c, nome+"\n")
}

func (e *executorAtualizacaoFalso) executarLogsTarefaFalsa(c Comando) error {
	texto := e.logTarefa
	if texto == "" {
		texto = "migracao aplicada"
	}
	return escreverSaida(c, texto+"\n")
}
func (e *executorAtualizacaoFalso) Iniciar(_ context.Context, c Comando) (Processo, error) {
	if len(c.Args) > 0 && c.Args[0] == "exec" && contemSequencia(c.Args, "psql") {
		return novoProcessoSessaoFalsa(), nil
	}
	return nil, errors.New("iniciar não suportado no dublê")
}

func variavelAmbienteComando(c Comando, chave string) (string, bool) {
	for i := len(c.Env) - 1; i >= 0; i-- {
		if valor, ok := strings.CutPrefix(c.Env[i], chave+"="); ok {
			return valor, true
		}
	}
	return "", false
}

func (e *executorAtualizacaoFalso) executarComposeFalso(c Comando) error {
	args := c.Args
	if contemSequencia(args, "config", "--format", "json") {
		texto := e.composicaoJSON
		var modelo map[string]any
		if json.Unmarshal([]byte(texto), &modelo) == nil {
			servicos, _ := modelo["services"].(map[string]any)
			if !contemSequencia(args, "--profile", "backup") {
				delete(servicos, "backup-planilhas")
			} else if override, ok := variavelAmbienteComando(c, "APP_IMAGEM_BACKUP"); ok && override != "" {
				if backup, ok := servicos["backup-planilhas"].(map[string]any); ok {
					backup["image"] = override
				}
			}
			if appOverride, ok := variavelAmbienteComando(c, "APP_IMAGEM"); ok && appOverride != "" {
				for _, nome := range []string{e.servicoAppEfetivo(), "worker"} {
					if servico, ok := servicos[nome].(map[string]any); ok {
						servico["image"] = appOverride
					}
				}
			}
			if ajustado, err := json.Marshal(modelo); err == nil {
				texto = string(ajustado)
			}
		}
		return escreverSaida(c, texto)
	}
	if index := indexDe(args, "--hash"); index >= 0 && index+1 < len(args) {
		return escreverSaida(c, args[index+1]+" "+e.hashCompose+"\n")
	}
	if sub := indexDe(args, "up"); sub >= 0 && sub+1 < len(args) {
		servico := args[len(args)-1]
		if e.antesDeSubir != nil {
			e.antesDeSubir(servico)
		}
		if (e.falharUpServico == servico || e.falharUpServico == "todos") && !e.falhaUpConsumida {
			e.falhaUpConsumida = true
			escreverErro(c, "falha sintetica ao subir "+servico)
			if e.upIniciaCandidato {
				e.marcarServicoSubido(servico, c)
				return errors.New("exit status 1")
			}
			switch servico {
			case e.servicoAppEfetivo():
				e.appParado = true
			case "worker":
				e.workerParado = true
			}
			return &erroExecucao{nome: "docker", err: errors.New("execução não iniciada"), semInicio: true}
		}
		e.marcarServicoSubido(servico, c)
		return nil
	}
	if sub := indexDe(args, "stop"); sub >= 0 && sub+1 < len(args) {
		servico := args[len(args)-1]
		switch servico {
		case e.servicoAppEfetivo():
			e.appParado = true
		case "worker":
			e.workerParado = true
		}
		return nil
	}
	if contemSequencia(args, "ps", "-q") {
		servico := args[len(args)-1]
		todos := indexDe(args, "--all") >= 0
		somenteRodando := contemSequencia(args, "--status", "running")
		id := ""
		switch servico {
		case "db":
			id = e.dbID
		case e.servicoAppEfetivo():
			if todos || !somenteRodando || !e.appParado {
				id = e.appID
			}
		case "worker":
			if e.workerAtivo && (todos || !somenteRodando || !e.workerParado) {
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

func (e *executorAtualizacaoFalso) marcarServicoSubido(servico string, c Comando) {
	appRef, _ := variavelAmbienteComando(c, "APP_IMAGEM")
	revisao, _ := variavelAmbienteComando(c, "COMMIT_SHA")
	imagemID := e.imagemIDAtual
	if imagem, ok := e.imagens[appRef]; ok {
		imagemID = imagem.id
		if imagem.revisao != "" {
			revisao = imagem.revisao
		}
	} else if appRef == e.imagemRefAtual {
		imagemID = e.imagemIDAtual
	}
	if revisao == "" {
		revisao = e.revisaoAtual
	}
	if servico == e.servicoAppEfetivo() {
		if imagemID != e.imagemIDAtual {
			e.appID = hashBytes([]byte(e.appID + imagemID))
		}
		e.revisaoAtual = revisao
		e.imagemIDAtual = imagemID
		e.imagemRefAtual = appRef
		e.appParado = false
		e.appStartedAt = time.Now().UTC().Format(time.RFC3339Nano)
	} else if servico == "worker" {
		if !e.workerAtivo || imagemID != e.workerImagemID {
			e.workerID = hashBytes([]byte(e.workerID + imagemID))
		}
		e.workerAtivo = true
		e.workerParado = false
		e.workerRevisao = revisao
		e.workerImagemID = imagemID
		e.workerImagemRef = appRef
		e.workerStartedAt = time.Now().UTC().Format(time.RFC3339Nano)
	}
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
		for _, candidata := range e.imagens {
			if candidata.id == referencia {
				imagem, ok = candidata, true
				break
			}
		}
	}
	if !ok && referencia == e.imagemIDAtual && e.revisaoAtual != "" {
		imagem, ok = imagemFalsa{id: e.imagemIDAtual, revisao: e.revisaoAtual}, true
	}
	if !ok {
		escreverErro(c, "Error response from daemon: No such image: "+referencia)
		return errors.New("exit status 1")
	}
	item := map[string]any{
		"Id":          imagem.id,
		"RepoDigests": imagem.repoDigests,
	}
	if imagem.revisao != "" {
		item["Config"] = map[string]any{
			"Labels": map[string]string{rotuloRevisaoImagem: imagem.revisao},
		}
	}
	dados, _ := json.Marshal([]map[string]any{item})
	return escreverSaida(c, string(dados)+"\n")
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
		token := valorLabel(c.Args)
		e.contador++
		id := fmt.Sprintf("%064x", 900000+e.contador)
		e.redes[token] = id
		if e.redeRespostaPerdida {
			escreverErro(c, "resposta da criação da rede perdida")
			return errors.New("exit status 1")
		}
		return nil
	case "rm":
		if e.falhaRemocaoRede {
			escreverErro(c, "remocao proibida pelo dublê")
			return errors.New("exit status 1")
		}
		for label, id := range e.redes {
			if id == c.Args[len(c.Args)-1] {
				delete(e.redes, label)
				return nil
			}
		}
		escreverErro(c, "network not found")
		return errors.New("exit status 1")
	case "ls":
		token := valorLabel(c.Args)
		if id, ok := e.redes[token]; ok {
			return escreverSaida(c, id+"\n")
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
		if e.removerImagemAposBase != "" {
			delete(e.imagens, e.removerImagemAposBase)
		}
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
	if contemSequencia(c.Args, "psql") && contemSequencia(c.Args, "-h", "127.0.0.1") {
		if e.falhasProntidao > 0 {
			e.falhasProntidao--
			escreverErro(c, "no response")
			return errors.New("exit status 2")
		}
		if !strings.Contains(strings.Join(c.Env, "\n"), "PGPASSWORD=") {
			return errors.New("PGPASSWORD ausente")
		}
		return escreverSaida(c, "1\n")
	}
	if contemSequencia(c.Args, "psql") {
		juntos := strings.Join(c.Args, " ")
		if strings.Contains(juntos, "travas_ddl") {
			dados := map[string]int{"sessoes_em_transacao": e.sessoesEmTransacao, "travas_ddl": e.travasDDL}
			texto, _ := json.Marshal(dados)
			return escreverSaida(c, string(texto)+"\n")
		}
		if strings.Contains(juntos, "WHERE datname = current_database();") {
			oid := e.bancoVivoOID
			if oid == "" {
				oid = "100"
			}
			if e.appPerdeSaudeAoLerOID {
				e.appHealth = "starting"
			}
			return escreverSaida(c, oid+"\n")
		}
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
	if formato == formatoRedesContainer {
		if id == e.dbID {
			return escreverSaida(c, "frequenciapp-teste_interna\n")
		}
		return nil
	}
	if formato == formatoInspectTarefaMigracao {
		tarefa, existe := e.tarefas[id]
		if !existe {
			escreverErro(c, "Error: No such object: "+id)
			return errors.New("exit status 1")
		}
		return escreverSaida(c, tarefa.id+"\n"+tarefa.imageID+"\n"+tarefa.status+"\n"+tarefa.exitCode+"\n"+tarefa.startedAt+"\n"+tarefa.restartPolicy+"\n"+tarefa.imagem+"\n")
	}
	if formato == formatoInspectContainerDetalhado {
		servico := e.servicoAppEfetivo()
		if id == e.workerID {
			servico = "worker"
		} else if id != e.appID {
			escreverErro(c, "No such object")
			return errors.New("exit status 1")
		}
		running, revisao, imagemID, ref, health, startedAt := e.estadoContainer(servico)
		labels := map[string]string{
			rotuloProjetoCompose: "frequenciapp-teste",
			rotuloServicoCompose: servico,
			rotuloRevisaoImagem:  revisao,
		}
		labelsJSON, _ := json.Marshal(labels)
		env := []string{"COMMIT_SHA=" + revisao}
		envJSON, _ := json.Marshal(env)
		return escreverSaida(c, id+"\n"+imagemID+"\n"+ref+"\n"+fmt.Sprintf("%t", running)+"\n"+string(labelsJSON)+"\n"+string(envJSON)+"\n"+startedAt+"\n"+health+"\n")
	}
	if formato != formatoInspectContainerApp {
		if id == e.dbID {
			return escreverSaida(c, e.hashCompose+"|frequenciapp-teste|db|"+e.dbID+"|true\n")
		}
		return nil
	}
	servico := e.servicoAppEfetivo()
	if id == e.workerID {
		servico = "worker"
	} else if id != e.appID {
		return nil
	}
	running, revisao, imagemID, ref, _, _ := e.estadoContainer(servico)
	if !running {
		escreverErro(c, "No such object")
		return errors.New("exit status 1")
	}
	labels := map[string]string{
		rotuloProjetoCompose: "frequenciapp-teste",
		rotuloServicoCompose: servico,
		rotuloRevisaoImagem:  revisao,
	}
	labelsJSON, _ := json.Marshal(labels)
	env := []string{"COMMIT_SHA=" + revisao}
	envJSON, _ := json.Marshal(env)
	return escreverSaida(c, id+"\n"+imagemID+"\n"+ref+"\ntrue\n"+string(labelsJSON)+"\n"+string(envJSON)+"\n")
}
func (e *executorAtualizacaoFalso) servicoAppEfetivo() string {
	if e.servicoAppFalso != "" {
		return e.servicoAppFalso
	}
	return "app"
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

func (e *executorAtualizacaoFalso) contarVerbo(verbo string) int {
	e.mu.Lock()
	defer e.mu.Unlock()
	total := 0
	for _, chamada := range e.chamadas {
		if len(chamada.Args) > 0 && chamada.Args[0] == verbo {
			total++
		}
	}
	return total
}

func (e *executorAtualizacaoFalso) contemVerbo(verbo string) bool {
	return e.contarVerbo(verbo) > 0
}

func fotografiaFetchHead(t *testing.T, diretorio string) string {
	t.Helper()
	dados, err := os.ReadFile(filepath.Join(diretorio, ".git", "FETCH_HEAD"))
	if os.IsNotExist(err) {
		return "<ausente>"
	}
	if err != nil {
		t.Fatal(err)
	}
	return string(dados)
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
	antesFetchHead := fotografiaFetchHead(t, a.Dir)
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
	for _, verbo := range []string{"pull", "build", "run", "network", "rm"} {
		if ex.contemVerbo(verbo) {
			t.Fatalf("plano executou verbo de escrita: %s", verbo)
		}
	}
	if gitTeste(t, a.Dir, "rev-parse", "origin/main") != antesMain ||
		gitSemErroTeste(t, a.Dir, "show-ref") != antesRefs ||
		fotografiaFetchHead(t, a.Dir) != antesFetchHead {
		t.Fatal("plano alterou refs ou FETCH_HEAD Git")
	}

	resp, err = comandoAtualizarPreparar(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("preparar release: %v", err)
	}
	if ex.contemVerbo("build") {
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
	ex.falhasProntidao = 2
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
		t.Fatalf("plano deveria estar aplicável indicando a aplicação: %+v", plano)
	}
	if !plano.LedgerVivoCompativel {
		t.Fatalf("ledger compatível não reconhecido: %+v", plano)
	}
	for _, chamada := range ex.comandosCom("/app/docker/app/migrar.mjs") {
		if !contemSequencia(chamada.Args, "--pull=never") {
			t.Fatalf("migrador lançado sem --pull=never: %v", chamada.Args)
		}
	}
	hashAnterior := *plano.PlanoHash
	dadosEvidencia, err := os.ReadFile(caminhoEvid)
	if err != nil {
		t.Fatal(err)
	}

	ex.ledgerVivo = []ledgerEntrada{
		{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true},
		{Nome: "20261218000000_incompleta", Checksum: hashBytes([]byte("SELECT 3;\n")), Concluida: false},
	}
	resp, err = comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano após drift: %v", err)
	}
	plano = planoDeRespostaTeste(t, resp)
	if plano.Qualificacao.Estado != "invalida" || plano.Aplicavel || plano.LedgerVivoCompativel || !contains(plano.Impedimentos, "ledger_incompativel") {
		t.Fatalf("drift do ledger deveria invalidar a qualificação e impedir a aplicação: %+v", plano)
	}
	if plano.ProximaAcao != "" {
		t.Fatalf("plano não deveria orientar qualificar com ledger incompatível: %s", plano.ProximaAcao)
	}
	if plano.PlanoHash == nil || *plano.PlanoHash == hashAnterior {
		t.Fatal("drift do ledger deveria mudar o planoHash")
	}
	chamadasRunAntes := ex.contarVerbo("run")
	_, err = comandoAtualizarQualificar(t.Context(), ex, &opcoes{config: a.Caminho})
	fQual := exigirFalhaTeste(t, err, codigoRecusa)
	if fQual.motivo != "ledger_incompativel" {
		t.Fatalf("qualificar deveria recusar ledger vivo incompatível: %s", fQual.motivo)
	}
	if ex.contarVerbo("run") != chamadasRunAntes {
		t.Fatal("qualificar executou ensaio mesmo com ledger vivo incompatível")
	}
	dadosDepois, err := os.ReadFile(caminhoEvid)
	if err != nil || string(dadosDepois) != string(dadosEvidencia) {
		t.Fatal("qualificar reescreveu a evidência diante de ledger vivo incompatível")
	}
	var evidenciaForjada evidenciaQualificacao
	if err := json.Unmarshal(dadosEvidencia, &evidenciaForjada); err != nil {
		t.Fatal(err)
	}
	evidenciaForjada.LedgerFingerprint = plano.LedgerFingerprint
	dadosForjados, err := json.MarshalIndent(evidenciaForjada, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := escreverArquivoAtomico(caminhoEvid, append(dadosForjados, '\n'), 0o600, true); err != nil {
		t.Fatal(err)
	}
	resp, err = comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano com evidência de mesmo fingerprint: %v", err)
	}
	plano = planoDeRespostaTeste(t, resp)
	if plano.Qualificacao.Estado != "invalida" || plano.Aplicavel || !contains(plano.Impedimentos, "ledger_incompativel") {
		t.Fatalf("ledger vivo incompatível não pode aprovar evidência: %+v", plano)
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
	antesFetchHead := fotografiaFetchHead(t, a.Dir)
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
	if gitTeste(t, a.Dir, "rev-parse", "origin/main") != antesMain || fotografiaFetchHead(t, a.Dir) != antesFetchHead {
		t.Fatal("plano main alterou refs ou FETCH_HEAD")
	}
	for _, verbo := range []string{"pull", "build", "run", "network", "rm"} {
		if ex.contemVerbo(verbo) {
			t.Fatalf("plano main executou verbo de escrita: %s", verbo)
		}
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
	if f.motivo != "ancestralidade_inconclusiva" {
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

func clonarMapaTeste(t *testing.T, original map[string]any) map[string]any {
	t.Helper()
	dados, err := json.Marshal(original)
	if err != nil {
		t.Fatal(err)
	}
	var copia map[string]any
	if err := json.Unmarshal(dados, &copia); err != nil {
		t.Fatal(err)
	}
	return copia
}

func TestAmbienteGitPassaIdentidadeAutorizada(t *testing.T) {
	t.Setenv("SUDO_UID", "1000")
	if !strings.Contains(strings.Join(ambienteGitComEuid(0), "\n"), "SUDO_UID=1000") {
		t.Fatal("SUDO_UID válido não foi repassado ao Git sob root")
	}
	for _, invalido := range []string{"01000", "-1", "4294967295", "abc"} {
		t.Setenv("SUDO_UID", invalido)
		if strings.Contains(strings.Join(ambienteGitComEuid(0), "\n"), "SUDO_UID=") {
			t.Fatalf("SUDO_UID inválido foi repassado: %s", invalido)
		}
	}
	t.Setenv("SUDO_UID", "1000")
	if strings.Contains(strings.Join(ambienteGitComEuid(1000), "\n"), "SUDO_UID=") {
		t.Fatal("SUDO_UID foi repassado fora de root")
	}
}

func chownRecursivoTeste(t *testing.T, raiz string, uid, gid int) {
	t.Helper()
	if err := filepath.WalkDir(raiz, func(caminho string, _ os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		return os.Lchown(caminho, uid, gid)
	}); err != nil {
		t.Fatal(err)
	}
}

func gitComoUidTeste(t *testing.T, uid, gid uint32, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "HOME=/tmp")
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Credential: &syscall.Credential{Uid: uid, Gid: gid, Groups: []uint32{gid}},
	}
	saida, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %s como uid %d: %v\n%s", strings.Join(args, " "), uid, err, saida)
	}
	return strings.TrimSpace(string(saida))
}

func TestPreparoGitOperaComoContaOperacional(t *testing.T) {
	raiz := os.Geteuid() == 0
	uid, gid := uint32(os.Geteuid()), uint32(os.Getegid())
	if raiz {
		uid, gid = 1000, 1000
	}
	t.Setenv("HOME", "/tmp")
	base, err := os.MkdirTemp("", "qa-git-operacional-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(base) })
	origem := filepath.Join(base, "origem")
	remoto := filepath.Join(base, "remoto.git")
	if err := os.MkdirAll(origem, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(remoto, 0o755); err != nil {
		t.Fatal(err)
	}
	gitTeste(t, origem, "init", "-b", "main")
	gitTeste(t, origem, "config", "user.email", "qa@escola.exemplo")
	gitTeste(t, origem, "config", "user.name", "QA")
	escreverArquivoRepo(t, origem, "base.txt", "base\n")
	gitTeste(t, origem, "add", ".")
	gitTeste(t, origem, "commit", "-m", "base")
	baseRev := gitTeste(t, origem, "rev-parse", "HEAD")
	gitTeste(t, origem, "tag", "v1.0.0", baseRev)
	escreverArquivoRepo(t, origem, "app.txt", "nova\n")
	gitTeste(t, origem, "add", ".")
	gitTeste(t, origem, "commit", "-m", "candidata")
	candidata := gitTeste(t, origem, "rev-parse", "HEAD")
	gitTeste(t, origem, "tag", "v1.1.0", candidata)
	gitTeste(t, base, "init", "--bare", "remoto.git")
	gitTeste(t, remoto, "symbolic-ref", "HEAD", "refs/heads/main")
	gitTeste(t, origem, "remote", "add", "origin", "file://"+remoto)
	gitTeste(t, origem, "push", "origin", "main", "--tags")
	clone := filepath.Join(base, "clone")
	gitTeste(t, base, "clone", "--depth", "1", "--branch", "main", "file://"+remoto, clone)
	fetched := filepath.Join(clone, ".git", "FETCH_HEAD")
	_ = os.Remove(fetched)
	if raiz {
		chownRecursivoTeste(t, base, int(uid), int(gid))
		t.Setenv("SUDO_UID", "1001")
		t.Setenv("SUDO_GID", "1001")
		credencial, ok := credencialOperacionalGit(clone)
		if !ok || credencial.Uid != uid || credencial.Gid != gid {
			t.Fatalf("credencial da conta dona do checkout não foi confirmada com administrador distinto: %+v, %v", credencial, ok)
		}
		cfgInvalida := &config{DiretorioCompose: clone, Atualizacao: atualizacaoConfig{ReferenciaMain: "origin/main"}}
		if err := os.Chown(filepath.Join(clone, ".git"), 0, 0); err != nil {
			t.Fatal(err)
		}
		if _, ok := credencialOperacionalGit(clone); ok {
			t.Fatal("metadados Git de outra conta foram aceitos")
		}
		if _, err := prepararFetchReferencias(context.Background(), cfgInvalida); err == nil {
			t.Fatal("escrita com metadados Git de outra conta foi aceita")
		}
		if _, err := resolverRevisaoAlvo(context.Background(), cfgInvalida); err == nil {
			t.Fatal("descoberta aceitou metadados Git de outra conta")
		}
		if _, err := os.Lstat(fetched); !os.IsNotExist(err) {
			t.Fatalf("escrita recusada deixou FETCH_HEAD: %v", err)
		}
		if err := os.Chown(filepath.Join(clone, ".git"), int(uid), int(gid)); err != nil {
			t.Fatal(err)
		}
	} else if _, ok := credencialOperacionalGit(clone); ok {
		t.Fatal("troca de credencial foi tentada sem root")
	}
	if raiz {
		cfgDescoberta := &config{DiretorioCompose: clone, Atualizacao: atualizacaoConfig{Canal: "main", Release: "ultima", ReferenciaMain: "origin/main"}}
		alvo, err := resolverRevisaoAlvo(context.Background(), cfgDescoberta)
		if err != nil || alvo.Revisao != candidata {
			t.Fatalf("descoberta com a conta operacional: %+v, %v", alvo, err)
		}
		if _, err := os.Lstat(fetched); !os.IsNotExist(err) {
			t.Fatalf("descoberta criou FETCH_HEAD: %v", err)
		}
		if err := os.Mkdir(filepath.Join(base, "privado"), 0o700); err != nil {
			t.Fatal(err)
		}
		remotoPrivado := filepath.Join(base, "privado", "remoto.git")
		if saida, err := exec.Command("cp", "-a", remoto, remotoPrivado).CombinedOutput(); err != nil {
			t.Fatalf("cópia do remoto privado: %v\n%s", err, saida)
		}
		chownRecursivoTeste(t, remotoPrivado, 0, 0)
		clonePrivado := filepath.Join(base, "clone-privado")
		gitTeste(t, base, "clone", "file://"+remotoPrivado, clonePrivado)
		chownRecursivoTeste(t, clonePrivado, int(uid), int(gid))
		cfgPrivada := &config{DiretorioCompose: clonePrivado, Atualizacao: atualizacaoConfig{Canal: "main", Release: "ultima", ReferenciaMain: "origin/main"}}
		if _, err := resolverRevisaoAlvo(context.Background(), cfgPrivada); err == nil {
			t.Fatal("descoberta resolveu candidata de origem inacessível à conta operacional")
		}
	}
	cfg := &config{DiretorioCompose: clone, Atualizacao: atualizacaoConfig{ReferenciaMain: "origin/main"}}
	if _, err := prepararFetchReferencias(context.Background(), cfg); err != nil {
		t.Fatalf("preparo Git: %v", err)
	}
	info, err := os.Lstat(fetched)
	if err != nil {
		t.Fatalf("FETCH_HEAD ausente: %v", err)
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Uid != uid {
		t.Fatalf("FETCH_HEAD pertence ao uid %d, esperava %d", stat.Uid, uid)
	}
	if raiz {
		if gitComoUidTeste(t, uid, gid, clone, "rev-parse", "--is-shallow-repository") != "false" {
			t.Fatal("preparo não materializou o histórico raso")
		}
	} else if gitTeste(t, clone, "rev-parse", "--is-shallow-repository") != "false" {
		t.Fatal("preparo não materializou o histórico raso")
	}
	if raiz {
		gitComoUidTeste(t, uid, gid, clone, "fetch", "origin")
	} else {
		gitTeste(t, clone, "fetch", "origin")
	}
	estado := filepath.Join(base, "estado")
	if err := os.Mkdir(estado, 0o700); err != nil {
		t.Fatal(err)
	}
	cfgEstado := &config{DiretorioCompose: clone, DiretorioEstado: estado}
	fonte, limpar, err := cfgEstado.criarWorktree(context.Background(), candidata)
	if err != nil {
		t.Fatalf("worktree operacional: %v", err)
	}
	pai := filepath.Dir(fonte)
	paiInfo, err := os.Lstat(pai)
	if err != nil {
		t.Fatal(err)
	}
	paiStat, ok := paiInfo.Sys().(*syscall.Stat_t)
	if !ok || paiStat.Uid != uid {
		t.Fatalf("diretório da worktree pertence ao uid %d, esperava %d", paiStat.Uid, uid)
	}
	if _, err := os.Stat(filepath.Join(fonte, "app.txt")); err != nil {
		t.Fatalf("worktree sem a revisão candidata: %v", err)
	}
	limpar()
	if _, err := os.Lstat(pai); !os.IsNotExist(err) {
		t.Fatalf("worktree temporária deixada: %v", err)
	}
}

func TestPlanoReleaseComparaPontaRemotaDaMain(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, _ := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	candidata := criarCommitCandidato(t, a.Dir, "app.txt", "nova\n", "20261217000000_nova")
	gitTeste(t, a.Dir, "tag", "v2.0.0", candidata)
	gitTeste(t, a.Dir, "tag", "v1.0.0", base)
	gitTeste(t, a.Dir, "push", "origin", "main", "--tags")
	gitTeste(t, a.Dir, "fetch", "origin")
	gitTeste(t, a.Dir, "update-ref", "refs/remotes/origin/main", base)
	configurarReleaseTeste(t, a, "ultima")
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.digests["exemplo/frequenciapp:2.0.0"] = "sha256:" + strings.Repeat("1", 64)
	ex.digests["exemplo/frequenciapp-backup:2.0.0"] = "sha256:" + strings.Repeat("2", 64)
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	antesFetchHead := fotografiaFetchHead(t, a.Dir)
	resp, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano com main remota mais nova: %v", err)
	}
	plano := planoDeRespostaTeste(t, resp)
	if plano.Alvo.Tag != "v2.0.0" || plano.Alvo.Revisao != candidata {
		t.Fatalf("plano deveria escolher a tag ancestral da ponta remota: %+v", plano.Alvo)
	}
	if gitTeste(t, a.Dir, "rev-parse", "origin/main") != base || fotografiaFetchHead(t, a.Dir) != antesFetchHead {
		t.Fatal("plano alterou a referência local ou FETCH_HEAD")
	}
}

func TestPlanoReleaseShallowInconclusivoEPreparoMaterializa(t *testing.T) {
	a := criarAmbienteTeste(t)
	base0, remoto := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base0)
	base1 := criarCommitCandidato(t, a.Dir, "app.txt", "revisao 1\n", "")
	gitTeste(t, a.Dir, "tag", "v1.0.0", base1)
	criarCommitCandidato(t, a.Dir, "prisma/migrations/20261217000000_nova/migration.sql", "SELECT 2;\n", "")
	gitTeste(t, a.Dir, "push", "origin", "main", "--tags")
	raso := filepath.Join(t.TempDir(), "raso")
	gitTeste(t, filepath.Dir(raso), "clone", "--depth", "1", "--branch", "main", "file://"+remoto, raso)
	if gitTeste(t, raso, "rev-parse", "--is-shallow-repository") != "true" {
		t.Fatal("clone de teste não ficou raso")
	}
	for _, nome := range []string{"app.env", "ops.env"} {
		if err := os.Chmod(filepath.Join(raso, nome), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	mapa := clonarMapaTeste(t, a.Mapa)
	mapa["diretorioCompose"] = raso
	mapa["arquivoEnvCompose"] = filepath.Join(raso, "app.env")
	mapa["arquivoEnvOperacao"] = filepath.Join(raso, "ops.env")
	mapa["diretorioEstado"] = filepath.Join(a.Dir, "estado-raso")
	mapa["caminhoTrava"] = filepath.Join(a.Dir, "lock", "manutencao-raso.lock")
	mapa["atualizacao"].(map[string]any)["canal"] = "release"
	mapa["atualizacao"].(map[string]any)["release"] = "ultima"
	caminhoConfig := filepath.Join(a.Dir, "manutencao-raso.json")
	gravarMapaConfig(t, caminhoConfig, mapa)
	cfg, err := carregarConfig(caminhoConfig)
	if err != nil {
		t.Fatal(err)
	}
	a.Caminho = caminhoConfig
	a.Mapa = mapa
	a.CFG = cfg
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base0
	ex.digests["exemplo/frequenciapp:1.0.0"] = "sha256:" + strings.Repeat("1", 64)
	ex.digests["exemplo/frequenciapp-backup:1.0.0"] = "sha256:" + strings.Repeat("2", 64)
	ex.pullImagens["exemplo/frequenciapp@sha256:"+strings.Repeat("1", 64)] = imagemFalsa{id: "sha256:" + strings.Repeat("3", 64), revisao: base1}
	ex.pullImagens["exemplo/frequenciapp-backup@sha256:"+strings.Repeat("2", 64)] = imagemFalsa{id: "sha256:" + strings.Repeat("4", 64), revisao: base1}
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	_, err = comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.motivo != "ancestralidade_inconclusiva" {
		t.Fatalf("shallow deveria ser inconclusivo, não %s", f.motivo)
	}
	if _, err := comandoAtualizarPreparar(t.Context(), ex, &opcoes{config: a.Caminho}); err != nil {
		t.Fatalf("preparar em checkout raso: %v", err)
	}
	if gitTeste(t, raso, "rev-parse", "--is-shallow-repository") != "false" {
		t.Fatal("preparar não materializou o histórico raso")
	}
	if gitTeste(t, raso, "rev-parse", "v1.0.0^{commit}") != base1 {
		t.Fatal("preparar não trouxe a tag estável ancestral")
	}
	preparado := lerCandidatoPreparado(cfg)
	if preparado == nil || preparado.Revisao != base1 {
		t.Fatalf("candidato preparado após materializar histórico: %+v", preparado)
	}
	resp, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano após materializar histórico: %v", err)
	}
	plano := planoDeRespostaTeste(t, resp)
	if plano.Alvo.Tag != "v1.0.0" || plano.Alvo.Revisao != base1 || plano.PreparacaoNecessaria || plano.PlanoHash == nil {
		t.Fatalf("plano deveria resolver a tag e fechar hash: %+v", plano)
	}
}

func prepararAmbienteQualificacaoTeste(t *testing.T) (*ambienteTeste, *executorAtualizacaoFalso, string, string) {
	t.Helper()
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
	return a, ex, base, digestApp
}

func TestPlanoObservaPendenciaSemAdquirirTrava(t *testing.T) {
	a, ex, _, _ := prepararAmbienteQualificacaoTeste(t)
	pendencia := caminhoPendencia(a.CFG)
	escreverTeste(t, pendencia, "{\"tentativa\":\"pendente\"}\n", 0o600)
	antes := ex.contarVerbo("run")
	_, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.motivo != "estado_incerto" || f.dados["pendencia"] != pendencia {
		t.Fatalf("plano não observou a pendência: %+v", f)
	}
	dados, err := os.ReadFile(pendencia)
	if err != nil || string(dados) != "{\"tentativa\":\"pendente\"}\n" {
		t.Fatalf("pendência alterada: %v, %q", err, dados)
	}
	if ex.contarVerbo("run") != antes {
		t.Fatal("plano em pendência executou comando de escrita")
	}
}

func TestPlanoUsaImagemBackupEfetivaDoLauncher(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, _ := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	candidato := criarCommitCandidato(t, a.Dir, "app.txt", "nova\n", "20261217000000_nova")
	gitTeste(t, a.Dir, "tag", "v1.0.0", candidato)
	gitTeste(t, a.Dir, "push", "origin", "main", "--tags")
	gitTeste(t, a.Dir, "fetch", "origin")
	configurarReleaseTeste(t, a, "ultima")
	estadoLegado := t.TempDir()
	if err := os.Chmod(estadoLegado, 0o700); err != nil {
		t.Fatal(err)
	}
	escreverTeste(t, filepath.Join(estadoLegado, "estado.json"), "{\"imagemBackup\":\"exemplo/frequenciapp-backup:1.0.0\"}\n", 0o600)
	t.Setenv("ESTADO_DIR", estadoLegado)
	t.Setenv("APP_IMAGEM_BACKUP", "")
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.imagemRefAtual = "exemplo/frequenciapp:main-atual"
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	ex.digests["exemplo/frequenciapp:1.0.0"] = "sha256:" + strings.Repeat("1", 64)
	ex.digests["exemplo/frequenciapp-backup:1.0.0"] = "sha256:" + strings.Repeat("2", 64)
	idEfetivo := "sha256:" + strings.Repeat("9", 64)
	idDerivado := "sha256:" + strings.Repeat("8", 64)
	ex.imagens["exemplo/frequenciapp-backup:1.0.0"] = imagemFalsa{id: idEfetivo, revisao: base}
	ex.imagens["exemplo/frequenciapp-backup:main-atual"] = imagemFalsa{id: idDerivado, revisao: base}
	resp, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano com estado legado: %v", err)
	}
	plano := planoDeRespostaTeste(t, resp)
	if !ex.contemChamada("--profile backup") {
		t.Fatal("plano não renderizou o perfil backup")
	}
	if plano.Atual.ImagemBackup != "exemplo/frequenciapp-backup:1.0.0" || plano.Atual.ImagemBackupID != idEfetivo {
		t.Fatalf("imagem de backup efetiva não observada: %+v", plano.Atual)
	}

	t.Setenv("APP_IMAGEM_BACKUP", "exemplo/frequenciapp-backup:override")
	idOverride := "sha256:" + strings.Repeat("7", 64)
	ex.imagens["exemplo/frequenciapp-backup:override"] = imagemFalsa{id: idOverride, revisao: base}
	resp, err = comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano com override: %v", err)
	}
	plano = planoDeRespostaTeste(t, resp)
	if plano.Atual.ImagemBackup != "exemplo/frequenciapp-backup:override" || plano.Atual.ImagemBackupID != idOverride {
		t.Fatalf("override da imagem de backup não prevaleceu: %+v", plano.Atual)
	}

	t.Setenv("APP_IMAGEM_BACKUP", "")
	t.Setenv("ESTADO_DIR", t.TempDir())
	ex.composicaoJSON = `{"name":"frequenciapp-teste","services":{"db":{"image":"postgres:17-alpine"},"app":{"image":"exemplo/frequenciapp:main-atual","environment":{"MIGRAR_NA_PARTIDA":"false","DIRECT_URL":"postgresql://frequencia:senha@db:5432/frequencia?schema=public"}}}}`
	resp, err = comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano sem perfil de backup: %v", err)
	}
	plano = planoDeRespostaTeste(t, resp)
	if plano.Atual.ImagemBackup != "" || plano.Atual.ImagemBackupID != "" {
		t.Fatalf("imagem derivada não pode ser apresentada como observada: %+v", plano.Atual)
	}
}

func TestPlanoUsaServicoBackupEfetivoDosEnvFiles(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, _ := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	candidato := criarCommitCandidato(t, a.Dir, "app.txt", "nova\n", "20261217000000_nova")
	gitTeste(t, a.Dir, "tag", "v1.0.0", candidato)
	gitTeste(t, a.Dir, "push", "origin", "main", "--tags")
	gitTeste(t, a.Dir, "fetch", "origin")
	configurarReleaseTeste(t, a, "ultima")
	escreverTeste(t, a.CFG.ArquivoEnvCompose, "SERVIDOR_SERVICO_BACKUP_PLANILHAS=planilhas-app\n", 0o600)
	escreverTeste(t, a.CFG.ArquivoEnvOperacao, "SERVIDOR_SERVICO_BACKUP_PLANILHAS=planilhas-escola\n", 0o600)
	t.Setenv("ESTADO_DIR", t.TempDir())
	t.Setenv("APP_IMAGEM_BACKUP", "")
	t.Setenv("SERVIDOR_SERVICO_BACKUP_PLANILHAS", "planilhas-processo")
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.imagemRefAtual = "exemplo/frequenciapp:main-atual"
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	ex.digests["exemplo/frequenciapp:1.0.0"] = "sha256:" + strings.Repeat("1", 64)
	ex.digests["exemplo/frequenciapp-backup:1.0.0"] = "sha256:" + strings.Repeat("2", 64)
	ex.composicaoJSON = `{"name":"frequenciapp-teste","services":{"db":{"image":"postgres:17-alpine"},"app":{"image":"exemplo/frequenciapp:main-atual","environment":{"MIGRAR_NA_PARTIDA":"false","DIRECT_URL":"postgresql://frequencia:senha@db:5432/frequencia?schema=public"}},"backup-planilhas":{"image":"exemplo/backup-planilhas:padrao"},"planilhas-app":{"image":"exemplo/backup-planilhas:app"},"planilhas-escola":{"image":"exemplo/backup-planilhas:escola"}}}`
	idEscola := "sha256:" + strings.Repeat("9", 64)
	ex.imagens["exemplo/backup-planilhas:escola"] = imagemFalsa{id: idEscola, revisao: base}
	ex.imagens["exemplo/backup-planilhas:padrao"] = imagemFalsa{id: "sha256:" + strings.Repeat("8", 64), revisao: base}
	ex.imagens["exemplo/backup-planilhas:app"] = imagemFalsa{id: "sha256:" + strings.Repeat("7", 64), revisao: base}
	resp, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano com serviço efetivo de backup: %v", err)
	}
	plano := planoDeRespostaTeste(t, resp)
	if plano.Atual.ImagemBackup != "exemplo/backup-planilhas:escola" || plano.Atual.ImagemBackupID != idEscola {
		t.Fatalf("serviço efetivo de backup não observado: %+v", plano.Atual)
	}
}

func TestPlanoUsaServicoAppEfetivoDosEnvFiles(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, _ := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	candidato := criarCommitCandidato(t, a.Dir, "app.txt", "nova\n", "20261217000000_nova")
	gitTeste(t, a.Dir, "tag", "v1.0.0", candidato)
	gitTeste(t, a.Dir, "push", "origin", "main", "--tags")
	gitTeste(t, a.Dir, "fetch", "origin")
	configurarReleaseTeste(t, a, "ultima")
	escreverTeste(t, a.CFG.ArquivoEnvCompose, "SERVIDOR_SERVICO_APP=portal-app\n", 0o600)
	escreverTeste(t, a.CFG.ArquivoEnvOperacao, "SERVIDOR_SERVICO_APP=portal-escola\n", 0o600)
	t.Setenv("SERVIDOR_SERVICO_APP", "portal-processo")
	t.Setenv("ESTADO_DIR", t.TempDir())
	t.Setenv("APP_IMAGEM_BACKUP", "")
	ex := novoExecutorAtualizacaoFalso()
	ex.servicoAppFalso = "portal-escola"
	ex.revisaoAtual = base
	ex.imagemRefAtual = "exemplo/frequenciapp:main-atual"
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	ex.digests["exemplo/frequenciapp:1.0.0"] = "sha256:" + strings.Repeat("1", 64)
	ex.digests["exemplo/frequenciapp-backup:1.0.0"] = "sha256:" + strings.Repeat("2", 64)
	ex.composicaoJSON = `{"name":"frequenciapp-teste","services":{"db":{"image":"postgres:17-alpine"},"portal-escola":{"image":"exemplo/frequenciapp:main-atual","environment":{"MIGRAR_NA_PARTIDA":"false","DIRECT_URL":"postgresql://frequencia:senha@db:5432/frequencia?schema=public"}}}}`
	resp, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano com serviço efetivo da aplicação: %v", err)
	}
	plano := planoDeRespostaTeste(t, resp)
	if plano.Atual.Revisao != base || plano.MigracaoNaPartidaPersistente != "false" || !plano.DestinoMigracaoConferido {
		t.Fatalf("dados do serviço efetivo da aplicação não lidos: %+v", plano)
	}
	agora := ""
	for _, chamada := range ex.comandosCom("ps -q") {
		if len(chamada.Args) > 0 && chamada.Args[len(chamada.Args)-1] == "portal-escola" {
			agora = "portal-escola"
		}
	}
	if agora != "portal-escola" {
		t.Fatal("plano não consultou o serviço efetivo da aplicação")
	}
}

func TestQualificarRecusaImagemMigradorAusenteSemPull(t *testing.T) {
	a, ex, base, digestApp := prepararAmbienteQualificacaoTeste(t)
	candidataRef := "exemplo/frequenciapp@" + digestApp
	ex.removerImagemAposBase = candidataRef
	pullsAntes := ex.contarVerbo("pull")
	chamadasAntes := len(ex.chamadas)
	_, err := comandoAtualizarQualificar(t.Context(), ex, &opcoes{config: a.Caminho})
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.motivo != "qualificacao_reprovada" {
		t.Fatalf("motivo: %s", f.motivo)
	}
	if ex.contarVerbo("pull") != pullsAntes+1 {
		t.Fatal("imagem do migrador ausente provocou obtenção implícita")
	}
	for _, chamada := range ex.chamadas[chamadasAntes:] {
		if len(chamada.Args) > 0 && chamada.Args[0] == "pull" && chamada.Args[len(chamada.Args)-1] == candidataRef {
			t.Fatal("a imagem candidata foi baixada ao qualificar sem estar no cache")
		}
	}
	for _, chamada := range ex.comandosCom("/app/docker/app/migrar.mjs") {
		if !contemSequencia(chamada.Args, "--pull=never") {
			t.Fatalf("migrador lançado sem --pull=never: %v", chamada.Args)
		}
	}
	var evidencia evidenciaQualificacao
	if _, err := lerJSONPrivado(caminhoEvidenciaQualificacao(a.CFG, base, digestApp), limiteManifestoBytes, &evidencia); err != nil {
		t.Fatal(err)
	}
	if evidencia.Estado != "reprovada" || evidencia.Motivo != "intervalo" {
		t.Fatalf("evidência inesperada: %+v", evidencia)
	}
}

func TestQualificarRecolheRedeComRespostaPerdida(t *testing.T) {
	a, ex, base, digestApp := prepararAmbienteQualificacaoTeste(t)
	ex.redeRespostaPerdida = true
	_, err := comandoAtualizarQualificar(t.Context(), ex, &opcoes{config: a.Caminho})
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.motivo != "qualificacao_reprovada" || !strings.Contains(f.mensagem, "rede") {
		t.Fatalf("falha esperada da criação da rede: %+v", f)
	}
	if len(ex.redes) != 0 || len(ex.containers) != 0 {
		t.Fatalf("recolhimento incompleto: contêineres=%v redes=%v", ex.containers, ex.redes)
	}
	var evidencia evidenciaQualificacao
	if _, err := lerJSONPrivado(caminhoEvidenciaQualificacao(a.CFG, base, digestApp), limiteManifestoBytes, &evidencia); err != nil {
		t.Fatal(err)
	}
	if evidencia.Estado != "reprovada" || evidencia.Motivo != "rede" {
		t.Fatalf("evidência inesperada: %+v", evidencia)
	}
}

func TestQualificarPreservaInfoDeLimpezaJuntoAoPrimeiroErro(t *testing.T) {
	a, ex, base, digestApp := prepararAmbienteQualificacaoTeste(t)
	ex.redeRespostaPerdida = true
	ex.falhaRemocaoRede = true
	_, err := comandoAtualizarQualificar(t.Context(), ex, &opcoes{config: a.Caminho})
	f := exigirFalhaTeste(t, err, codigoOperacional)
	if f.motivo != "qualificacao_reprovada" || !strings.Contains(f.mensagem, "rede isolada") || !strings.Contains(f.mensagem, "Limpeza:") {
		t.Fatalf("erro de limpeza não foi preservado com o primeiro erro: %+v", f)
	}
	if len(ex.redes) != 1 {
		t.Fatalf("rede remanescente deveria ser relatada: %v", ex.redes)
	}
	var evidencia evidenciaQualificacao
	if _, err := lerJSONPrivado(caminhoEvidenciaQualificacao(a.CFG, base, digestApp), limiteManifestoBytes, &evidencia); err != nil {
		t.Fatal(err)
	}
	if evidencia.Estado != "reprovada" || evidencia.Motivo != "rede" {
		t.Fatalf("evidência inesperada: %+v", evidencia)
	}
}

func TestPlanoSemMudancaNaoExigePreparoNemFechaHash(t *testing.T) {
	a := criarAmbienteTeste(t)
	base, _ := prepararRepoAtualizacao(t, a, "20261216000000_base")
	fixarRevisaoTeste(t, base)
	gitTeste(t, a.Dir, "tag", "v1.0.0", base)
	gitTeste(t, a.Dir, "push", "origin", "main", "--tags")
	gitTeste(t, a.Dir, "fetch", "origin")
	configurarReleaseTeste(t, a, "ultima")
	ex := novoExecutorAtualizacaoFalso()
	ex.revisaoAtual = base
	ex.digests["exemplo/frequenciapp:1.0.0"] = "sha256:" + strings.Repeat("1", 64)
	ex.digests["exemplo/frequenciapp-backup:1.0.0"] = "sha256:" + strings.Repeat("2", 64)
	ex.ledgerVivo = []ledgerEntrada{{Nome: "20261216000000_base", Checksum: hashBytes([]byte("SELECT 1;\n")), Concluida: true}}
	resp, err := comandoAtualizarPlano(t.Context(), ex, &opcoes{config: a.Caminho})
	if err != nil {
		t.Fatalf("plano sem mudança: %v", err)
	}
	plano := planoDeRespostaTeste(t, resp)
	if !plano.SemMudanca || plano.PreparacaoNecessaria || plano.BuildNecessario || plano.PlanoHash != nil || plano.Aplicavel || plano.ProximaAcao != "" {
		t.Fatalf("plano sem mudança inesperado: %+v", plano)
	}
	if len(plano.Impedimentos) != 1 || plano.Impedimentos[0] != "sem_mudanca" {
		t.Fatalf("impedimento sem mudança ausente: %v", plano.Impedimentos)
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
	if ex.contemVerbo("pull") || ex.contemVerbo("build") || ex.contemVerbo("run") || ex.contemVerbo("network") {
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
	if !servico(map[string]any{
		"DATABASE_URL":    "postgresql://frequencia:senha@db/frequencia",
		"DATABASE_SCHEMA": "public",
	}).destinoMigracaoConferido() {
		t.Fatal("DATABASE_SCHEMA public correto recusado")
	}
	if !servico(map[string]any{
		"DIRECT_URL":      "postgresql://frequencia:senha@db/frequencia?schema=outro",
		"DATABASE_SCHEMA": "public",
	}).destinoMigracaoConferido() {
		t.Fatal("DATABASE_SCHEMA deveria prevalecer sobre o schema da URL")
	}
	if !servico(map[string]any{
		"DIRECT_URL":      "postgresql://frequencia:senha@db:5432/frequencia?schema=public",
		"DATABASE_SCHEMA": "",
	}).destinoMigracaoConferido() {
		t.Fatal("DATABASE_SCHEMA vazio deveria manter o schema da URL")
	}
	for nome, ambiente := range map[string]map[string]any{
		"schema explícito divergente": {
			"DIRECT_URL":      "postgresql://frequencia:senha@db:5432/frequencia",
			"DATABASE_SCHEMA": "escola",
		},
		"schema da URL vazio": {
			"DIRECT_URL": "postgresql://frequencia:senha@db:5432/frequencia?schema=",
		},
		"schema repetido": {
			"DIRECT_URL": "postgresql://frequencia:senha@db:5432/frequencia?schema=public&schema=escola",
		},
		"schema com separador rejeitado": {
			"DIRECT_URL": "postgresql://frequencia:senha@db:5432/frequencia?schema=escola;turma",
		},
		"schema público com separador rejeitado": {
			"DIRECT_URL": "postgresql://frequencia:senha@db:5432/frequencia?schema=public;turma",
		},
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
