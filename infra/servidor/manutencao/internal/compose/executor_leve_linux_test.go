// Exercita a recusa local do executor no caminho padrão, sem serviços externos.
package compose

import (
	"context"
	"crypto/sha256"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/troca"
)

func pinDoBinarioLeve(t *testing.T, caminho string) ArtefatoCompose {
	t.Helper()
	b, err := os.ReadFile(caminho)
	if err != nil {
		t.Fatal(err)
	}
	return ArtefatoCompose{Caminho: caminho, SHA256: fmt.Sprintf("%x", sha256.Sum256(b))}
}

func ambienteLeve(t *testing.T, socket observacao.SocketEsperado) AmbienteCompose {
	t.Helper()
	binario, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	pin := pinDoBinarioLeve(t, binario)
	return AmbienteCompose{Socket: socket, PIDPeer: int32(os.Getpid()), Docker: pin, Plugin: pin}
}

func socketLeve(t *testing.T) (observacao.SocketEsperado, *net.UnixListener) {
	t.Helper()
	dir, err := os.MkdirTemp("", "compose-leve.")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	caminho := filepath.Join(dir, "e.sock")
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: caminho, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	var st syscall.Stat_t
	if err := syscall.Lstat(caminho, &st); err != nil {
		t.Fatal(err)
	}
	return observacao.SocketEsperado{Caminho: caminho, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: st.Ino}, listener
}

func exigirSemConexaoLeve(t *testing.T, listener *net.UnixListener) {
	t.Helper()
	_ = listener.SetDeadline(time.Now().Add(50 * time.Millisecond))
	if c, err := listener.AcceptUnix(); err == nil {
		_ = c.Close()
		t.Error("conexão inesperada")
	} else if !os.IsTimeout(err) {
		t.Error("não foi possível excluir conexão inesperada")
	}
}

func TestExecutorLeveRecusaPartidaVaziaSemConectar(t *testing.T) {
	pin, listener := socketLeve(t)
	executor, err := NovoExecutorLinux(ambienteLeve(t, pin))
	if err != nil {
		t.Fatal(err)
	}
	if err := executor.ExecutarCompose(context.Background(), pin, troca.Partida{}); err == nil {
		t.Fatal("partida vazia foi aceita")
	}
	exigirSemConexaoLeve(t, listener)
}
