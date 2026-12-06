// Notificações mínimas ao gerenciador systemd, sem dependências externas.
package sdnotify

import (
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"syscall"
)

var errNotificacao = errors.New("notificação systemd recusada")

// Notificador guarda o endereço capturado antes de limpar o ambiente.
type Notificador struct {
	endereco string
}

// Capturar lê NOTIFY_SOCKET. Deve ser chamado antes de os.Clearenv.
func Capturar() (*Notificador, error) {
	endereco := os.Getenv("NOTIFY_SOCKET")
	if endereco == "" {
		return nil, errNotificacao
	}
	return &Notificador{endereco: endereco}, nil
}

func (n *Notificador) Estado(estado string) error {
	if n == nil || n.endereco == "" || estado == "" || strings.ContainsAny(estado, "\r\n") {
		return errNotificacao
	}
	c, err := net.DialUnix("unixgram", nil, &net.UnixAddr{Name: n.endereco, Net: "unixgram"})
	if err != nil {
		return errNotificacao
	}
	defer c.Close()
	_, err = c.Write([]byte("STATUS=" + estado + "\n"))
	return err
}

func (n *Notificador) Pronto() error {
	if n == nil {
		return errNotificacao
	}
	return n.enviar([]byte("READY=1\nSTATUS=pronto\n"), nil)
}

func (n *Notificador) Armazenar(fd uintptr, nome string, estado string) error {
	if n == nil || fd == 0 || nome == "" || strings.ContainsAny(nome, "\r\n:") {
		return errNotificacao
	}
	campos := []string{"FDSTORE=1", "FDNAME=" + nome}
	if estado != "" {
		if strings.ContainsAny(estado, "\r\n") {
			return errNotificacao
		}
		campos = append(campos, "STATUS="+estado)
	}
	return n.enviar([]byte(strings.Join(campos, "\n")+"\n"), []int{int(fd)})
}

// Estado envia uma linha de estado usando o NOTIFY_SOCKET atual.
func Estado(estado string) error {
	n, err := Capturar()
	if err != nil {
		return err
	}
	return n.Estado(estado)
}

// Pronto envia READY=1 usando o NOTIFY_SOCKET atual.
func Pronto() error {
	n, err := Capturar()
	if err != nil {
		return err
	}
	return n.Pronto()
}

// Armazenar envia FDSTORE=1 usando o NOTIFY_SOCKET atual.
func Armazenar(fd uintptr, nome string, estado string) error {
	n, err := Capturar()
	if err != nil {
		return err
	}
	return n.Armazenar(fd, nome, estado)
}

func (n *Notificador) enviar(mensagem []byte, fds []int) error {
	if n == nil || n.endereco == "" {
		return errNotificacao
	}
	c, err := net.DialUnix("unixgram", nil, &net.UnixAddr{Name: n.endereco, Net: "unixgram"})
	if err != nil {
		return errNotificacao
	}
	defer c.Close()
	if len(fds) == 0 {
		_, err = c.Write(mensagem)
		return err
	}
	raw, err := c.SyscallConn()
	if err != nil {
		return errNotificacao
	}
	var e error
	if err := raw.Write(func(fd uintptr) bool {
		oob := syscall.UnixRights(fds...)
		e = syscall.Sendmsg(int(fd), mensagem, oob, nil, 0)
		return e != syscall.EAGAIN
	}); err != nil {
		return err
	}
	return e
}

// Herdados devolve os descritores passados pelo gerenciador, indexados pelo
// nome do socket ou do FileDescriptorStore. Nomes ausentes recebem
// "fd-<n>".
func Herdados() (map[string]*os.File, int, error) {
	quantidade, err := strconv.Atoi(os.Getenv("LISTEN_FDS"))
	if err != nil || quantidade < 0 || quantidade > 64 {
		return nil, 0, errNotificacao
	}
	if quantidade == 0 {
		return map[string]*os.File{}, 0, nil
	}
	if os.Getenv("LISTEN_PID") != strconv.Itoa(os.Getpid()) {
		return nil, 0, errNotificacao
	}
	nomes := strings.Split(os.Getenv("LISTEN_FDNAMES"), ":")
	arquivos := make(map[string]*os.File, quantidade)
	for i := 0; i < quantidade; i++ {
		nome := fmt.Sprintf("fd-%d", i)
		if i < len(nomes) && nomes[i] != "" {
			nome = nomes[i]
		}
		if _, repetido := arquivos[nome]; repetido {
			return nil, 0, errNotificacao
		}
		arquivos[nome] = os.NewFile(uintptr(3+i), nome)
	}
	return arquivos, quantidade, nil
}
