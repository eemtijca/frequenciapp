//go:build integration

// Exige a saída do PID 1 do perímetro do Engine, não a saída de seu cliente.
package compose

import (
	"context"
	"errors"
	"fmt"
	"os"
	goruntime "runtime"
	"strings"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
)

// O provisionador detém o ciclo de vida exclusivo. Daemon, trabalhadores e
// tarefas do Engine pertencem a este namespace ou a descendentes dele. O
// provisionador não pode reiniciar a instância nem fornecer outro consumidor
// capaz de escrever fora do perímetro. A projeção do journal fica fora dele.
// Parar solicita a saída do sandbox/VM da fixture e recolhe o respectivo
// processo supervisor. Nem o retorno de parar nem o Wait do cliente bastam.
type perimetroPartidaPrimeiroPaiQA struct {
	engine observacao.SocketEsperado
	pid    int32
	init   *os.File // pidfd: permanece na instância original mesmo se o PID for reutilizado.
	parar  func(context.Context) error
}

func fixarPerimetroPartidaPrimeiroPaiQA(ctx context.Context, socket observacao.SocketEsperado, pidEngine, pidInit int32,
	parar func(context.Context) error) (*perimetroPartidaPrimeiroPaiQA, error) {
	if ctx == nil || ctx.Err() != nil || goruntime.GOARCH != "amd64" || pidEngine <= 1 || pidInit <= 1 || parar == nil {
		return nil, errAtorPrimeiroPaiQA
	}
	const pidfdOpenAMD64 = 434
	fd, _, errno := syscall.Syscall(pidfdOpenAMD64, uintptr(pidInit), 0, 0)
	if errno != 0 {
		return nil, errAtorPrimeiroPaiQA
	}
	init := os.NewFile(fd, "pidfd-init-ddl")
	p := &perimetroPartidaPrimeiroPaiQA{socket, pidEngine, init, parar}
	if !p.vivo() || !mesmoPerimetroPartidaQA(pidInit, pidEngine) || p.conferir(ctx) != nil {
		_ = init.Close()
		return nil, errAtorPrimeiroPaiQA
	}
	return p, nil
}

func mesmoPerimetroPartidaQA(pidInit, pidEngine int32) bool {
	init := fmt.Sprintf("/proc/%d", pidInit)
	i, err := os.Stat(init + "/ns/pid")
	if err != nil {
		return false
	}
	local, err := os.Stat("/proc/self/ns/pid")
	if err != nil || os.SameFile(i, local) {
		return false
	}
	e, err := os.Stat(fmt.Sprintf("/proc/%d/ns/pid", pidEngine))
	if err != nil || !os.SameFile(i, e) {
		return false
	}
	b, err := os.ReadFile(init + "/status")
	if err != nil {
		return false
	}
	for linha := range strings.SplitSeq(string(b), "\n") {
		if resto, ok := strings.CutPrefix(linha, "NSpid:"); ok {
			pids := strings.Fields(resto)
			return len(pids) > 1 && pids[len(pids)-1] == "1"
		}
	}
	return false
}

func (p *perimetroPartidaPrimeiroPaiQA) conferir(ctx context.Context) error {
	if p == nil || !p.vivo() || ctx.Err() != nil {
		return errAtorPrimeiroPaiQA
	}
	f, err := p.engine.Fixar(ctx, p.pid)
	if err != nil {
		return err
	}
	if f.Close() != nil || !p.vivo() || ctx.Err() != nil {
		return errAtorPrimeiroPaiQA
	}
	return nil
}

func (p *perimetroPartidaPrimeiroPaiQA) vivo() bool {
	e, err := p.eventosInit()
	return err == nil && e == 0
}

func (p *perimetroPartidaPrimeiroPaiQA) comprovarParada(ctx context.Context) error {
	if ctx.Err() != nil || !p.vivo() || p.parar(ctx) != nil || ctx.Err() != nil {
		return errAtorPrimeiroPaiQA
	}
	// O kernel elimina as tarefas do namespace quando termina seu PID 1.
	// EPOLLHUP no pidfd confirma que o init também foi recolhido.
	e, err := p.eventosInit()
	if err != nil || e&syscall.EPOLLHUP == 0 || e&syscall.EPOLLERR != 0 {
		return errAtorPrimeiroPaiQA
	}
	return p.init.Close()
}

func (p *perimetroPartidaPrimeiroPaiQA) eventosInit() (uint32, error) {
	if p == nil || p.init == nil {
		return 0, errAtorPrimeiroPaiQA
	}
	epoll, err := syscall.EpollCreate1(syscall.EPOLL_CLOEXEC)
	if err != nil {
		return 0, err
	}
	defer syscall.Close(epoll)
	if err := syscall.EpollCtl(epoll, syscall.EPOLL_CTL_ADD, int(p.init.Fd()), &syscall.EpollEvent{Events: syscall.EPOLLIN}); err != nil {
		return 0, err
	}
	var evento [1]syscall.EpollEvent
	for {
		n, err := syscall.EpollWait(epoll, evento[:], 0)
		if errors.Is(err, syscall.EINTR) {
			continue
		}
		if err != nil || n == 0 {
			return 0, err
		}
		return evento[0].Events, nil
	}
}
