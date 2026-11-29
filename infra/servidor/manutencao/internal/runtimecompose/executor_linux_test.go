// Prova o executor no socket Unix privado, inclusive a substituição do nome.
package runtimecompose

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

const caminhoPlugin = "/usr/libexec/docker/cli-plugins/docker-compose"
const argumentosDaFixture = "--host unix:///var/run/docker.sock compose --project-directory / --env-file /dev/null --project-name qa --file - up -d --no-deps --no-build --pull never --force-recreate --wait --wait-timeout 90 app"

func clienteDoExecutor() int {
	if !slices.Equal(os.Args[1:], strings.Fields(argumentosDaFixture)) {
		return 31
	}
	env := os.Environ()
	slices.Sort(env)
	if !slices.Equal(env, []string{"COMPOSE_IGNORE_ORPHANS=true", "HOME=/nonexistent", "PATH=/usr/bin:/bin", "PWD=/"}) {
		return 32
	}
	for _, nome := range []string{"/home/ubuntu", "/opt/frequenciapp", "/proc", "/etc", "/bin/sh", "/tmp"} {
		if _, err := os.Lstat(nome); !os.IsNotExist(err) {
			return 33
		}
	}
	if err := os.WriteFile("/prova", nil, 0600); err == nil {
		return 34
	}
	if ifaces, err := net.Interfaces(); err != nil || len(ifaces) != 1 || ifaces[0].Flags&net.FlagLoopback == 0 {
		return 35
	}
	if err := exec.Command(caminhoPlugin).Run(); err != nil {
		return 36
	}
	modelo, err := io.ReadAll(io.LimitReader(os.Stdin, 1<<20))
	if err != nil {
		return 37
	}
	const socket = "/var/run/docker.sock"
	var st syscall.Stat_t
	if err := syscall.Stat(socket, &st); err != nil || st.Mode&syscall.S_IFMT != syscall.S_IFSOCK {
		return 38
	}
	c := &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{DisableKeepAlives: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", socket)
		}}}
	for i := range 2 {
		r, _ := http.NewRequest(http.MethodPost, "http://engine/sintetico/"+strconv.Itoa(i), nil)
		r.Header.Set("X-Prova", fmt.Sprintf("%d/%d/%x", st.Dev, st.Ino, sha256.Sum256(modelo)))
		resp, err := c.Do(r)
		if err != nil {
			return 39
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusNoContent {
			return 40
		}
	}
	return 0
}

func pinDeArquivo(t *testing.T, p string) ArtefatoCompose {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return ArtefatoCompose{Caminho: p, SHA256: fmt.Sprintf("%x", sha256.Sum256(b))}
}

func ambienteDeTeste(t *testing.T, socket observador.SocketEsperado) AmbienteCompose {
	t.Helper()
	p, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	pin := pinDeArquivo(t, p)
	return AmbienteCompose{Socket: socket, PIDPeer: int32(os.Getpid()), Docker: pin, Plugin: pin}
}

func TestExecutorRecusaPartidaSemIntencaoAntesDeConectar(t *testing.T) {
	pin, listener := socketDeNamespace(t)
	executor, err := NovoExecutorLinux(ambienteDeTeste(t, pin))
	if err != nil {
		t.Fatal(err)
	}
	if err := executor.ExecutarCompose(t.Context(), pin, implantacao.Partida{}); err == nil {
		t.Fatal("partida vazia foi aceita")
	}
	exigirNenhumaConexao(t, listener)
}

func TestExecutorRecusaPinsAntesDoPrimeiroPedido(t *testing.T) {
	for _, c := range []string{"docker adulterado", "plugin adulterado", "caminho divergente", "peer divergente", "inode trocado"} {
		t.Run(c, func(t *testing.T) {
			e := prepararEnsaio(t)
			cfg := ambienteDeTeste(t, e.prova.Base.Engine.Socket)
			switch c {
			case "docker adulterado":
				cfg.Docker.SHA256 = id("a")
			case "plugin adulterado":
				cfg.Plugin.SHA256 = id("b")
			case "caminho divergente":
				cfg.Socket.Caminho = e.alias // Symlink para o mesmo socket não basta.
			case "peer divergente":
				cfg.PIDPeer++ // Mesmo UID, inode e caminho; somente o peer diverge.
			}
			executor, err := NovoExecutorLinux(cfg)
			if c == "peer divergente" || c == "inode trocado" {
				if err != nil {
					t.Fatal(err)
				}
				if c == "inode trocado" {
					trocarNomeDoSocket(t, cfg.Socket.Caminho)
					_, intruso := abrirSocketPrivado(t, cfg.Socket.Caminho)
					defer exigirNenhumaConexao(t, intruso)
				}
				e.c.Executor = executor
				r := implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, nil))
				if r.Estado != implantacao.Deferido || r.Motivo != "base_divergente" || e.observacoes != 0 {
					t.Fatalf("recusa antes do retrato não confirmada: %+v", r)
				}
			} else if err == nil || executor != nil {
				t.Fatal("construiu executor sem pin válido")
			}
			e.exigirJournal(t, 0, false)
			if c == "peer divergente" {
				// SO_PEERCRED só é consultável após conectar; nenhuma requisição
				// ou outro byte pode chegar nessa conexão.
				_ = e.listener.SetDeadline(time.Now().Add(time.Second))
				c, err := e.listener.AcceptUnix()
				if err != nil {
					t.Fatal("sonda de peer ausente")
				}
				_ = c.SetReadDeadline(time.Now().Add(time.Second))
				n, err := c.Read(make([]byte, 1))
				_ = c.Close()
				if n != 0 || err != io.EOF {
					t.Fatal("dados chegaram ao peer divergente")
				}
			}
			exigirNenhumaConexao(t, e.listener)
		})
	}
}

func trocarNomeDoSocket(t *testing.T, caminho string) {
	t.Helper()
	if err := os.Rename(caminho, caminho+".fixado"); err != nil {
		t.Fatal(err)
	}
}

func exigirNenhumaConexao(t *testing.T, l *net.UnixListener) {
	t.Helper()
	_ = l.SetDeadline(time.Now().Add(50 * time.Millisecond))
	if c, err := l.AcceptUnix(); err == nil {
		_ = c.Close()
		t.Error("conexão inesperada")
	} else if !os.IsTimeout(err) {
		t.Error("não foi possível excluir conexão inesperada")
	}
}

func servirEngine(t *testing.T, listener *net.UnixListener, h http.HandlerFunc) {
	t.Helper()
	s := &http.Server{Handler: h, ReadHeaderTimeout: time.Second, WriteTimeout: 3 * time.Second}
	fim := make(chan error, 1)
	go func() { fim <- s.Serve(listener) }()
	t.Cleanup(func() {
		_ = s.Close()
		if err := <-fim; err != http.ErrServerClosed {
			t.Error("encerramento da fixture HTTP não confirmado")
		}
	})
}

func exigirEnsaioDeNamespace(t *testing.T, chave string) {
	t.Helper()
	if os.Getenv(chave) != "1" {
		t.Skip("Ensaio opt-in com Bubblewrap e socket Unix sintético.")
	}
	b, err := os.ReadFile("/proc/self/status")
	if err != nil || os.Geteuid() == 0 || !strings.Contains(string(b), "NoNewPrivs:\t1\n") || !strings.Contains(string(b), "CapEff:\t0000000000000000\n") || os.Getenv("TMPDIR") == "" {
		t.Fatal("executor da fixture sem identidade isolada")
	}
}

func socketDeNamespace(t *testing.T) (observador.SocketEsperado, *net.UnixListener) {
	t.Helper()
	d, err := os.MkdirTemp("", "compose.")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(d) })
	return abrirSocketPrivado(t, filepath.Join(d, "e.sock"))
}

// A integração do Runtime verifica a Partida original sob a trava. Aqui
// exercitamos o mesmo transporte, sem depender das travas do host.
func comandoDeNamespace(ctx context.Context, modelo string) *exec.Cmd {
	c := exec.CommandContext(ctx, "/usr/bin/docker", strings.Fields(argumentosDaFixture)...)
	c.Dir, c.Env, c.Stdin, c.WaitDelay = "/", []string{"PATH=/usr/bin:/bin", "HOME=/nonexistent", "COMPOSE_IGNORE_ORPHANS=true"}, strings.NewReader(modelo), 5*time.Second
	return c
}

func TestExecutorNamespaceFixaSocketDurantePartida(t *testing.T) {
	exigirEnsaioDeNamespace(t, "FREQUENCIAPP_EXECUTOR_COMPOSE_QA")
	for _, substituir := range []bool{false, true} {
		t.Run(strconv.FormatBool(substituir), func(t *testing.T) {
			pin, listener := socketDeNamespace(t)
			cfg := ambienteDeTeste(t, pin)
			// Remove a origem do plugin depois que os bytes são conferidos.
			b, err := os.ReadFile(cfg.Plugin.Caminho)
			if err != nil {
				t.Fatal(err)
			}
			cfg.Plugin.Caminho = filepath.Join(t.TempDir(), "plugin")
			if err := os.WriteFile(cfg.Plugin.Caminho, b, 0500); err != nil {
				t.Fatal(err)
			}
			executor, err := NovoExecutorLinux(cfg)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.Remove(cfg.Plugin.Caminho); err != nil {
				t.Fatal(err)
			}
			t.Setenv("DOCKER_HOST", "unix:///inexistente.sock")
			t.Setenv("DOCKER_CONFIG", "/indevido")
			const modelo = "entrada sintética com $$ literais"
			prova := fmt.Sprintf("%d/%d/%x", pin.Dispositivo, pin.Inode, sha256.Sum256([]byte(modelo)))
			pedidos := make(chan string, 4)
			intrusos := make(chan *net.UnixListener, 1)
			servirEngine(t, listener, func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost || r.Header.Get("X-Prova") != prova {
					t.Error("pedido não comprovou o inode e o stdin efetivos")
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				if r.URL.Path == "/sintetico/0" && substituir {
					l, err := substituirSocket(pin.Caminho)
					if err != nil {
						t.Error("não substituiu o socket durante a execução")
						w.WriteHeader(http.StatusInternalServerError)
						return
					}
					intrusos <- l
				}
				registrarPedido(t, pedidos, r.URL.Path)
				w.WriteHeader(http.StatusNoContent)
			})
			ctx, cancelar := context.WithTimeout(t.Context(), 12*time.Second)
			defer cancelar()
			if err := executor.ConferirSocket(ctx, pin); err != nil {
				t.Fatal(err)
			}
			err = executor.executarPartida(ctx, pin, comandoDeNamespace(ctx, modelo))
			if substituir {
				select {
				case l := <-intrusos:
					defer l.Close()
					exigirNenhumaConexao(t, l)
				default:
					t.Error("listener substituto não foi exercitado")
				}
				if !errors.Is(err, errExecutor) {
					t.Errorf("a deriva não pode ser confirmada como sucesso: %v", err)
				}
			} else if err != nil {
				t.Errorf("cliente isolado não concluiu a partida sintética: %v", err)
			}
			if len(pedidos) != 2 || <-pedidos != "/sintetico/0" || <-pedidos != "/sintetico/1" {
				t.Fatal("os dois pedidos não chegaram ao inode original")
			}
		})
	}
}

func substituirSocket(caminho string) (*net.UnixListener, error) {
	if err := os.Rename(caminho, caminho+".fixado"); err != nil {
		return nil, err
	}
	return net.ListenUnix("unix", &net.UnixAddr{Name: caminho, Net: "unix"})
}

func registrarPedido(t *testing.T, pedidos chan string, pedido string) {
	t.Helper()
	select {
	case pedidos <- pedido:
	default:
		t.Error("requisições excederam o inventário da fixture")
	}
}

func TestExecutorComposeRealComEngineSintetico(t *testing.T) {
	exigirEnsaioDeNamespace(t, "FREQUENCIAPP_EXECUTOR_COMPOSE_REAL_QA")
	pin, listener := socketDeNamespace(t)
	cfg := AmbienteCompose{Socket: pin, PIDPeer: int32(os.Getpid()),
		Docker: pinDeArquivo(t, "/usr/bin/docker"), Plugin: pinDeArquivo(t, caminhoPlugin),
		LoaderAMD64: pinDeArquivo(t, "/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2"),
		LibcAMD64:   pinDeArquivo(t, "/usr/lib/x86_64-linux-gnu/libc.so.6")}
	executor, err := NovoExecutorLinux(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ref := "registry.example.net/qa/app@sha256:" + id("8")
	modelo := fmt.Sprintf(`{"name":"qa","services":{"app":{"image":%q}}}`, ref)
	pedidos := make(chan string, 8)
	servirEngine(t, listener, func(w http.ResponseWriter, r *http.Request) {
		registrarPedido(t, pedidos, r.Method+" "+r.URL.Path)
		if r.URL.Path == "/_ping" && r.Method == http.MethodHead {
			w.Header().Set("API-Version", "1.47")
			w.WriteHeader(http.StatusOK)
			return
		}
		if r.Method != http.MethodGet {
			t.Error("a fixture não autoriza nenhuma requisição de escrita")
		}
		http.Error(w, "recusa deliberada do Engine sintético", http.StatusInternalServerError)
	})
	ctx, cancelar := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancelar()
	err = executor.executarPartida(ctx, pin, comandoDeNamespace(ctx, modelo))
	var recebidos []string
	for len(pedidos) > 0 {
		recebidos = append(recebidos, <-pedidos)
	}
	var saida *exec.ExitError
	if !errors.As(err, &saida) || saida.ExitCode() <= 0 ||
		!slices.Equal(recebidos, []string{"HEAD /_ping", "HEAD /_ping", "GET /v1.47/images/" + ref + "/json"}) {
		t.Fatalf("CLI real não atingiu a leitura prevista no Engine sintético: %v, pedidos %v", err, recebidos)
	}
}
