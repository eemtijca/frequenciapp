//go:build integration

// Provisiona e encerra o Engine privado e oferece somente operações da fixture.
package compose

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/troca"
)

const ferramentasQA = "/mnt/fa-go-qa"
const apiQA = "1.47"

var errEngineQA = errors.New("comando ou inspeção do Engine de ensaio recusado")

type papelEngineQA string

const (
	engineTradicionalQA           papelEngineQA = "tradicional"
	engineAdocaoPrimeiroPaiQA     papelEngineQA = "adocao"
	engineReferenciaPrimeiroPaiQA papelEngineQA = "referencia"
)

func (p papelEngineQA) primeiroPai() bool {
	return p == engineAdocaoPrimeiroPaiQA || p == engineReferenciaPrimeiroPaiQA
}

func (p papelEngineQA) aceitaRaiz(raiz string) bool {
	switch p {
	case engineTradicionalQA:
		return raiz == adocaoQA || raiz == referenciaQA
	case engineAdocaoPrimeiroPaiQA:
		return raiz == adocaoQA
	case engineReferenciaPrimeiroPaiQA:
		return raiz == referenciaQA
	default:
		return false
	}
}

type engineQA struct {
	papel           papelEngineQA
	pin             observacao.SocketEsperado
	pid             int32
	id, raiz, dados string
	diagnostico     *diagnosticoEngineQA
	instancia       *instanciaEnginePrimeiroPaiQA
}

func iniciarEngineQA(t *testing.T, ctx context.Context, raiz string) *engineQA {
	t.Helper()
	return iniciarEngineEmQA(t, ctx, raiz, engineTradicionalQA)
}

func iniciarEngineEmQA(t *testing.T, ctx context.Context, raiz string, papel papelEngineQA) *engineQA {
	t.Helper()
	if !papel.aceitaRaiz(raiz) {
		t.Fatal("papel do Engine incompatível com a raiz")
	}
	if os.Mkdir(raiz, 0700) != nil {
		t.Fatal("raiz privada indisponível")
	}
	dados, socket := raiz+"/dados", raiz+"/engine.sock"
	// O image store clássico distingue o ID local (config) e o manifesto OCI.
	if os.WriteFile(raiz+"/config.json", []byte(`{"features":{"containerd-snapshotter":false}}`), 0600) != nil || os.Mkdir(raiz+"/docker", 0700) != nil {
		t.Fatal("preparo do Engine privado")
	}
	if err := os.Mkdir(raiz+"/docker/cli-plugins", 0700); err != nil {
		t.Fatal("diretório dos plugins")
	}
	if err := os.Symlink(ferramentasQA+"/docker-compose", raiz+"/docker/cli-plugins/docker-compose"); err != nil {
		t.Fatal("plugin da fixture")
	}
	e := &engineQA{papel: papel, raiz: raiz, dados: dados, diagnostico: &diagnosticoEngineQA{}}
	if papel == engineAdocaoPrimeiroPaiQA {
		e.instancia, e.pid = iniciarInstanciaEnginePrimeiroPaiQA(t, ctx, e.diagnostico)
	} else {
		e.iniciarDaemonQA(t, socket)
	}
	pronto, cancelar := context.WithTimeout(ctx, 45*time.Second)
	defer cancelar()
	for {
		var st syscall.Stat_t
		if syscall.Lstat(socket, &st) == nil && st.Mode&syscall.S_IFMT == syscall.S_IFSOCK && st.Uid == 0 {
			e.pin = observacao.SocketEsperado{Caminho: socket, UID: 0, Dispositivo: uint64(st.Dev), Inode: st.Ino}
			b, err := e.docker(pronto, nil, "info", "--format", "{{.ID}} {{.DockerRootDir}} {{.OSType}} {{.Driver}}")
			partes := strings.Fields(string(b))
			if err == nil && len(partes) == 4 && partes[0] != "" && partes[1] == dados && partes[2] == "linux" && partes[3] == "overlay2" {
				if papel.primeiroPai() {
					if e.txt(t, pronto, "info", "--format", "{{.CgroupDriver}} {{.CgroupVersion}}") != "cgroupfs 2" {
						t.Fatal(errCgroupQA)
					}
				}
				e.id = partes[0]
				break
			}
		}
		select {
		case <-pronto.Done():
			t.Fatalf("Engine privado não comprovado (daemon: %s)", e.diagnostico.categoria())
		case <-time.After(200 * time.Millisecond):
		}
	}
	e.exigirVazio(t, ctx)
	return e
}

func (e *engineQA) iniciarDaemonQA(t *testing.T, socket string) {
	t.Helper()
	cmd := comandoDaemonQA(e.raiz, e.dados, socket)
	cmd.Stdout, cmd.Stderr = e.diagnostico, e.diagnostico
	cmd.WaitDelay = 2 * time.Second
	if e.papel == engineReferenciaPrimeiroPaiQA {
		leaf, err := colocarEngineCgroupQA(cmd, e.papel)
		exigirEtapaPrimeiroPaiQA(t, "cgroup fixado do daemon da referência", err)
		defer leaf.fechar()
		cmd.Args = append(cmd.Args, "--live-restore=false", paiDockerCgroupQA(e.papel))
	}
	if cmd.Start() != nil {
		t.Fatal("dockerd privado não iniciado")
	}
	e.pid = int32(cmd.Process.Pid)
	fim := make(chan error, 1)
	go func() { fim <- cmd.Wait() }()
	t.Cleanup(func() {
		_ = cmd.Process.Signal(syscall.SIGTERM)
		select {
		case err := <-fim:
			if err != nil {
				t.Error("Engine privado não encerrou normalmente")
			}
		case <-time.After(20 * time.Second):
			_ = cmd.Process.Kill()
			<-fim
			t.Error("Engine privado excedeu o prazo de encerramento")
		}
		if e.papel == engineReferenciaPrimeiroPaiQA {
			// O namespace PID privado da referência não deixa tarefas de
			// contêiner sobreviverem ao daemon.
			recolherTarefasDescendentesQA(os.Getpid())
		}
	})
	if e.papel == engineReferenciaPrimeiroPaiQA && !conferirMembroEngineCgroupQA(int(e.pid), e.papel) {
		t.Fatal(errCgroupQA)
	}
}

func comandoDaemonQA(raiz, dados, socket string) *exec.Cmd {
	// VFS copia toda a camada pai a cada etapa e não cabe nos tmpfs da fixture.
	c := exec.Command("/usr/bin/dockerd", "--config-file="+raiz+"/config.json", "--host=unix://"+socket,
		"--data-root="+dados, "--exec-root="+raiz+"/exec", "--pidfile="+raiz+"/pid", "--bridge=none", "--storage-driver=overlay2",
		"--exec-opt=native.cgroupdriver=cgroupfs", "--userland-proxy=false")
	c.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "HOME=/nonexistent"}
	return c
}

func TestDaemonPrivadoNaoCopiaCamadasPai(t *testing.T) {
	for _, raiz := range []string{adocaoQA, referenciaQA} {
		c := comandoDaemonQA(raiz, raiz+"/dados", raiz+"/engine.sock")
		for _, argumento := range []string{"--storage-driver=overlay2", "--data-root=" + raiz + "/dados", "--host=unix://" + raiz + "/engine.sock"} {
			if !slices.Contains(c.Args, argumento) {
				t.Fatalf("Engine privado não fixa %s", argumento)
			}
		}
	}
}

func (e *engineQA) docker(ctx context.Context, entrada io.Reader, args ...string) ([]byte, error) {
	return e.dockerLimitado(ctx, entrada, 2<<20, args...)
}

func (e *engineQA) dockerLimitado(ctx context.Context, entrada io.Reader, limite int, args ...string) ([]byte, error) {
	return e.dockerComStderrQA(ctx, entrada, limite, nil, args...)
}

func (e *engineQA) dockerComStderrQA(ctx context.Context, entrada io.Reader, limite int, stderr io.Writer, args ...string) ([]byte, error) {
	b, falha := e.dockerComEstadoQA(ctx, entrada, limite, stderr, args...)
	if falha.fase != "" {
		return nil, errEngineQA
	}
	return b, nil
}

func (e *engineQA) dockerComEstadoQA(ctx context.Context, entrada io.Reader, limite int, stderr io.Writer, args ...string) ([]byte, falhaComandoQA) {
	s, err := e.pin.Fixar(ctx, e.pid)
	if err != nil {
		return nil, falhaComandoQA{"socket_antes", -1}
	}
	defer s.Close()
	c := e.comandoDockerQA(ctx, args...)
	c.Dir, c.Stdin, c.WaitDelay = "/", entrada, 2*time.Second
	var saida bytes.Buffer
	c.Stdout = limiteComMaxQA{&saida, limite}
	c.Stderr = stderr
	if err := c.Run(); err != nil {
		return nil, classificarFalhaComandoQA(err)
	}
	if ctx.Err() != nil {
		return nil, falhaComandoQA{"contexto", -1}
	}
	if e.pin.Conferir() != nil {
		return nil, falhaComandoQA{"socket_depois", -1}
	}
	if e.instancia != nil && len(args) == 4 && args[0] == "inspect" && args[1] == "--format" && args[2] == "{{.State.Pid}}" {
		// Os pins PostgreSQL são conferidos em /proc do provisionador.
		pid, err := strconv.ParseInt(strings.TrimSpace(saida.String()), 10, 32)
		if err != nil {
			return nil, falhaComandoQA{"pid_da_instancia", -1}
		}
		externo, err := traduzirPIDEngineQA(e.instancia.ns, int32(pid))
		if err != nil {
			return nil, falhaComandoQA{"pid_da_instancia", -1}
		}
		return []byte(strconv.FormatInt(int64(externo), 10) + "\n"), falhaComandoQA{}
	}
	return saida.Bytes(), falhaComandoQA{}
}

func (e *engineQA) comandoDockerQA(ctx context.Context, args ...string) *exec.Cmd {
	args = append([]string{"--host", "unix://" + e.pin.Caminho}, args...)
	c := exec.CommandContext(ctx, "/usr/bin/docker", args...)
	c.Env = []string{"PATH=/usr/bin:/bin", "HOME=/nonexistent", "DOCKER_CONFIG=" + e.raiz + "/docker", "DOCKER_API_VERSION=" + apiQA, "COMPOSE_IGNORE_ORPHANS=true"}
	return c
}

func TestComandoDockerUsaConfiguracaoDoProprioEngine(t *testing.T) {
	t.Setenv("DOCKER_CONFIG", "/config-herdada")
	t.Setenv("DOCKER_HOST", "unix:///socket-herdado")
	for _, raiz := range []string{adocaoQA, referenciaQA} {
		e := engineQA{raiz: raiz, pin: observacao.SocketEsperado{Caminho: raiz + "/engine.sock"}}
		c := e.comandoDockerQA(t.Context(), "compose", "version", "--short")
		if !slices.Contains(c.Env, "DOCKER_CONFIG="+raiz+"/docker") || slices.Contains(c.Env, "DOCKER_HOST=unix:///socket-herdado") ||
			!slices.Equal(c.Args, []string{"/usr/bin/docker", "--host", "unix://" + raiz + "/engine.sock", "compose", "version", "--short"}) {
			t.Fatalf("configuração do plugin ou socket não vinculado ao Engine %s", raiz)
		}
	}
}

type limiteQA struct{ b *bytes.Buffer }

func (l limiteQA) Write(p []byte) (int, error) {
	return limiteComMaxQA{l.b, 2 << 20}.Write(p)
}

type limiteComMaxQA struct {
	b   *bytes.Buffer
	max int
}

func (l limiteComMaxQA) Write(p []byte) (int, error) {
	if len(p) > l.max-l.b.Len() {
		return 0, errEngineQA
	}
	return l.b.Write(p)
}

func (e *engineQA) txt(t *testing.T, ctx context.Context, args ...string) string {
	t.Helper()
	b, err := e.docker(ctx, nil, args...)
	if err != nil {
		t.Fatalf("Engine privado: %s não confirmado", args[0])
	}
	return strings.TrimSpace(string(b))
}

func (e *engineQA) compose(t *testing.T, ctx context.Context, modelo []byte, args ...string) []byte {
	t.Helper()
	acao := args[0]
	args = append([]string{"compose", "--project-directory", "/", "--env-file", "/dev/null", "--project-name", projetoQA, "--file", "-"}, args...)
	if acao == "up" {
		e.diagnostico.reiniciar()
		cli := &diagnosticoEngineQA{}
		b, falha := e.dockerComEstadoQA(ctx, bytes.NewReader(modelo), 2<<20, cli, args...)
		if falha.fase != "" {
			e.diagnosticarUpQA(t, ctx, cli, falha)
			t.Fatal("Compose da fixture recusou up")
		}
		return b
	}
	b, err := e.docker(ctx, bytes.NewReader(modelo), args...)
	if err != nil {
		t.Fatalf("Compose da fixture recusou %s", acao)
	}
	return b
}

func (e *engineQA) renderizar(t *testing.T, ctx context.Context, modelo []byte) string {
	t.Helper()
	v := strings.TrimPrefix(e.txt(t, ctx, "compose", "version", "--short"), "v")
	b := e.compose(t, ctx, modelo, "config", "--format", "json")
	s, err := troca.DecodificarConfigCompose(v, b)
	if err != nil {
		t.Fatal("renderer da fixture não qualificado")
	}
	return s
}

func (e *engineQA) idServico(t *testing.T, ctx context.Context, servico string) string {
	t.Helper()
	id := e.txt(t, ctx, "ps", "-aq", "--no-trunc", "--filter", "label=com.docker.compose.project="+projetoQA, "--filter", "label=com.docker.compose.service="+servico)
	if !hashValido.MatchString(id) {
		t.Fatal("inventário de contêiner não é unitário")
	}
	return id
}

func (e *engineQA) exigirVazio(t *testing.T, ctx context.Context) {
	t.Helper()
	if e.txt(t, ctx, "ps", "-aq", "--no-trunc") != "" || e.txt(t, ctx, "network", "ls", "-q", "--filter", "type=custom") != "" || e.txt(t, ctx, "volume", "ls", "-q") != "" {
		t.Fatal("Engine não começa ou não termina vazio de recursos da fixture")
	}
}

func (e *engineQA) remover(t *testing.T, ctx context.Context, app, db, rede, rotulo string) {
	t.Helper()
	ids := strings.Fields(e.txt(t, ctx, "ps", "-aq", "--no-trunc"))
	if len(ids) != 2 || app == db || !slices.Contains(ids, app) || !slices.Contains(ids, db) || !hashValido.MatchString(rede) ||
		e.txt(t, ctx, "network", "inspect", "--format", "{{.Id}} {{.Name}} {{index .Labels \"org.frequenciapp.qa\"}}", rede) != rede+" "+redeQA+" "+rotulo ||
		e.txt(t, ctx, "volume", "inspect", "--format", "{{.Name}} {{.Mountpoint}} {{index .Labels \"org.frequenciapp.qa\"}}", volumeQA) != volumeQA+" "+e.dados+"/volumes/"+volumeQA+"/_data "+rotulo {
		t.Fatal("limpeza recusada: inventário da rodada divergente")
	}
	e.txt(t, ctx, "stop", app, db)
	e.txt(t, ctx, "rm", app, db)
	e.txt(t, ctx, "network", "rm", rede)
	e.txt(t, ctx, "volume", "rm", volumeQA)
	e.exigirVazio(t, ctx)
}

func (e *engineQA) consultarBanco(ctx context.Context, id string) ([]byte, error) {
	if !hashValido.MatchString(id) {
		return nil, errEngineQA
	}
	return e.docker(ctx, strings.NewReader(`BEGIN READ ONLY;
 SELECT json_build_array(current_database(),current_setting('server_version_num')::int/10000,(SELECT system_identifier::text FROM pg_control_system()),
   (SELECT oid FROM pg_database WHERE datname=current_database()),pg_postmaster_start_time(),(SELECT array_agg(valor ORDER BY valor) FROM testemunho));
 SELECT coalesce(json_agg(json_build_object('Nome',migration_name,'SHA256',checksum,'Completa',finished_at IS NOT NULL AND rolled_back_at IS NULL AND applied_steps_count=1) ORDER BY migration_name),'[]') FROM _prisma_migrations;
 ROLLBACK;`), "exec", "-i", id, "psql", "-XwqAt", "-h", pgDadosQA, "-U", "postgres", "-d", "qa", "-v", "ON_ERROR_STOP=1", "-f", "-")
}

func (e *engineQA) estadoBanco(t *testing.T, ctx context.Context, id string) []byte {
	t.Helper()
	b, err := e.consultarBanco(ctx, id)
	linha, _, encontrado := bytes.Cut(b, []byte{'\n'})
	var i []json.RawMessage
	if err != nil || !encontrado || json.Unmarshal(linha, &i) != nil || len(i) != 6 || string(i[0]) != `"qa"` || string(i[1]) != "17" || string(i[5]) != `["preservar"]` {
		t.Fatal("origem PostgreSQL 17 não conferida")
	}
	return linha
}

func (e *engineQA) sql(t *testing.T, ctx context.Context, id, sql string) {
	t.Helper()
	if _, err := e.docker(ctx, strings.NewReader(sql), "exec", "-i", id, "psql", "-XwqAt", "-h", pgDadosQA, "-U", "postgres", "-d", "qa", "-v", "ON_ERROR_STOP=1", "-f", "-"); err != nil {
		t.Fatal("fixture do banco não criada")
	}
}

func (e *engineQA) ambiente(t *testing.T) AmbienteCompose {
	t.Helper()
	fixar := func(nome string) ArtefatoCompose {
		p, err := filepath.EvalSymlinks(nome)
		if err != nil {
			t.Fatal("artefato do executor ausente")
		}
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal("artefato do executor indisponível")
		}
		return ArtefatoCompose{Caminho: p, SHA256: shaQA(b)}
	}
	return AmbienteCompose{Socket: e.pin, PIDPeer: e.pid, Docker: fixar("/usr/bin/docker"), Plugin: fixar(ferramentasQA + "/docker-compose"),
		LoaderAMD64: fixar("/lib64/ld-linux-x86-64.so.2"), LibcAMD64: fixar("/lib/x86_64-linux-gnu/libc.so.6")}
}
