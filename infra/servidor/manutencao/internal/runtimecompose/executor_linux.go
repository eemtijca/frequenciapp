// Executa a partida selada com o cliente isolado e um único socket físico.
package runtimecompose

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

const sandboxCompose = "/usr/bin/bwrap"

var errExecutor = errors.New("isolamento do executor Compose não confirmado")

// ArtefatoCompose identifica bytes aprovados pela administração, fora da candidata.
type ArtefatoCompose struct{ Caminho, SHA256 string }

// AmbienteCompose é local e confiável, independente da prova assinada. PIDPeer
// é o PID retornado por SO_PEERCRED no namespace do supervisor (o processo que
// abriu o listener, não necessariamente o executável que atende os pedidos).
// LoaderAMD64 e LibcAMD64 são necessários juntos para o cliente glibc amd64;
// não se montam /usr, /etc ou bibliotecas descobertas no host.
type AmbienteCompose struct {
	Socket                 observador.SocketEsperado
	PIDPeer                int32
	Docker, Plugin         ArtefatoCompose
	LoaderAMD64, LibcAMD64 ArtefatoCompose
}

// ExecutorLinux é o supervisor do cliente Compose. O valor zero recusa.
type ExecutorLinux struct {
	socket    observador.SocketEsperado
	pid       int32
	artefatos []artefatoIsolado
}

type artefatoIsolado struct {
	destino string
	bytes   []byte
}

var _ Executor = (*ExecutorLinux)(nil)

// NovoExecutorLinux confere e retém os bytes exatos a projetar na raiz privada.
// Não executa nenhum programa nem conecta ao Engine durante a construção.
func NovoExecutorLinux(c AmbienteCompose) (*ExecutorLinux, error) {
	if c.PIDPeer <= 0 || c.Socket.Conferir() != nil || (c.LoaderAMD64 == (ArtefatoCompose{})) != (c.LibcAMD64 == (ArtefatoCompose{})) {
		return nil, errExecutor
	}
	type fonte struct {
		pin     ArtefatoCompose
		destino string
	}
	fontes := []fonte{
		{c.Docker, "/usr/bin/docker"},
		{c.Plugin, "/usr/libexec/docker/cli-plugins/docker-compose"},
	}
	if c.LoaderAMD64 != (ArtefatoCompose{}) {
		fontes = append(fontes, fonte{c.LoaderAMD64, "/lib64/ld-linux-x86-64.so.2"},
			fonte{c.LibcAMD64, "/lib/x86_64-linux-gnu/libc.so.6"})
	}
	e := &ExecutorLinux{socket: c.Socket, pid: c.PIDPeer}
	for _, f := range fontes {
		b, err := lerArtefato(f.pin)
		if err != nil {
			return nil, err
		}
		e.artefatos = append(e.artefatos, artefatoIsolado{destino: f.destino, bytes: b})
	}
	return e, nil
}

func lerArtefato(p ArtefatoCompose) ([]byte, error) {
	const limite = 128 << 20
	if !hashValido.MatchString(p.SHA256) || !filepath.IsAbs(p.Caminho) || len(p.Caminho) > 4096 ||
		filepath.Clean(p.Caminho) != p.Caminho || strings.ContainsAny(p.Caminho, "\x00\r\n") {
		return nil, errExecutor
	}
	fd, err := syscall.Open(p.Caminho, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, errExecutor
	}
	arq := os.NewFile(uintptr(fd), "artefato-compose")
	defer arq.Close()
	st, err := arq.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Size() <= 0 || st.Size() > limite {
		return nil, errExecutor
	}
	b, err := io.ReadAll(io.LimitReader(arq, st.Size()+1))
	if err != nil || int64(len(b)) != st.Size() || !bytes.HasPrefix(b, []byte("\x7fELF")) {
		return nil, errExecutor
	}
	soma := sha256.Sum256(b)
	if hex.EncodeToString(soma[:]) != p.SHA256 {
		return nil, errExecutor
	}
	return b, nil
}

func (e *ExecutorLinux) fixar(ctx context.Context, pin observador.SocketEsperado) (*os.File, error) {
	if e == nil || pin != e.socket || len(e.artefatos) < 2 {
		return nil, errExecutor
	}
	return pin.Fixar(ctx, e.pid)
}

// ConferirSocket valida a origem que será projetada por descritor no cliente.
// A montagem é obrigatória e sua falha impede o Bubblewrap de lançar o CLI.
func (e *ExecutorLinux) ConferirSocket(ctx context.Context, pin observador.SocketEsperado) error {
	fd, err := e.fixar(ctx, pin)
	if err != nil {
		return err
	}
	return fd.Close()
}

// ExecutarCompose usa somente a Partida emitida pela implantação. O caminho
// literal de Docker é montado do descritor conferido, sem reabrir o nome no host.
// Nem saída nem argumentos do sandbox são incluídos em mensagens de erro.
func (e *ExecutorLinux) ExecutarCompose(ctx context.Context, pin observador.SocketEsperado, partida implantacao.Partida) error {
	if ctx == nil || ctx.Err() != nil {
		return errExecutor
	}
	ctx, cancelar := context.WithTimeout(ctx, 110*time.Second)
	defer cancelar()
	compose, err := partida.ComandoCompose(ctx)
	if err != nil {
		return errExecutor
	}
	return e.executarPartida(ctx, pin, compose)
}

func (e *ExecutorLinux) executarPartida(ctx context.Context, pin observador.SocketEsperado, compose *exec.Cmd) error {
	fd, err := e.fixar(ctx, pin)
	if err != nil {
		return err
	}
	defer fd.Close()
	if err := e.executar(ctx, compose, fd); err != nil {
		return err
	}
	if ctx.Err() != nil || pin.Conferir() != nil {
		return errExecutor
	}
	return nil
}

func (e *ExecutorLinux) executar(ctx context.Context, compose *exec.Cmd, socket *os.File) error {
	args := []string{"--unshare-all", "--unshare-user", "--disable-userns", "--cap-drop", "ALL",
		"--die-with-parent", "--new-session", "--clearenv", "--chdir", compose.Dir,
		// O plugin precisa abrir o dispositivo de descarte para stdout/stderr.
		"--dev-bind", "/dev/null", "/dev/null",
		"--symlink", "/run", "/var/run",
		"--ro-bind-fd", "3", "/run/docker.sock"}
	fds := []*os.File{socket}
	leituras := make([]*os.File, 0, len(e.artefatos))
	escritas := make([]*os.File, 0, len(e.artefatos))
	defer func() {
		for i, f := range leituras {
			_ = f.Close()
			_ = escritas[i].Close()
		}
	}()
	for _, a := range e.artefatos {
		r, w, err := os.Pipe()
		if err != nil {
			return errExecutor
		}
		args = append(args, "--perms", "0555", "--ro-bind-data", strconv.Itoa(3+len(fds)), a.destino)
		leituras, escritas = append(leituras, r), append(escritas, w)
		fds = append(fds, r)
	}
	for _, v := range compose.Env {
		nome, valor, _ := strings.Cut(v, "=")
		args = append(args, "--setenv", nome, valor)
	}
	args = append(args, "--remount-ro", "/", "--")
	args = append(args, compose.Args...)
	cmd := exec.CommandContext(ctx, sandboxCompose, args...)
	cmd.Env, cmd.Dir, cmd.Stdin, cmd.WaitDelay = []string{}, compose.Dir, compose.Stdin, compose.WaitDelay
	cmd.ExtraFiles = fds
	if err := cmd.Start(); err != nil {
		return errExecutor
	}
	var produtores sync.WaitGroup
	var falhas [4]error // Um produtor por artefato, no máximo quatro.
	for i, r := range leituras {
		_ = r.Close()
		produtores.Go(func() {
			_, falhas[i] = escritas[i].Write(e.artefatos[i].bytes)
			_ = escritas[i].Close()
		})
	}
	err := cmd.Wait()
	// Se o sandbox falhar antes de ler todos os pipes, interrompe os produtores.
	for _, w := range escritas {
		_ = w.Close()
	}
	produtores.Wait()
	var saida *exec.ExitError
	if errors.As(err, &saida) {
		return saida
	}
	if err != nil || errors.Join(falhas[:]...) != nil {
		return errExecutor
	}
	return nil
}
