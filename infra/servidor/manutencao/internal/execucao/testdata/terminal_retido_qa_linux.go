// Lê o terminal da fixture sob a descrição exclusiva cedida pelo lançador.
package execucao

import (
	"context"
	"fmt"
	"io"
	"os"
	"strings"
	"syscall"
)

// ComTerminalRetidoQA não adquire, desbloqueia ou fecha f. O lançador mantém
// outra referência à mesma descrição até a drenagem externa da rodada.
func (l *LeitorTerminal) ComTerminalRetidoQA(ctx context.Context, operacao, plano, digest string, f *os.File, receber func(Terminal) error) error {
	if l == nil || l.trava.caminho == "" || ctx == nil || receber == nil ||
		!operacaoValida.MatchString(operacao) || !hashValido(plano) || !hashValido(digest) {
		return ErrConfiguracao
	}
	conferir := func() error {
		if !l.descricaoRetidaQA(f) {
			return ErrTrava
		}
		return l.trava.conferir()
	}
	if err := conferir(); err != nil {
		return err
	}
	return l.comTerminalTravado(ctx, operacao, plano, digest, f, conferir, receber)
}

func (l *LeitorTerminal) descricaoRetidaQA(f *os.File) bool {
	if f == nil {
		return false
	}
	i, err := f.Stat()
	flags, _, errno := syscall.Syscall(syscall.SYS_FCNTL, f.Fd(), syscall.F_GETFL, 0)
	if err != nil || errno != 0 || flags&syscall.O_ACCMODE != syscall.O_RDONLY || !arquivoPrivado(i) || identidade(i) != l.fonte.Trava || !somenteLeitura(f) {
		return false
	}
	d, err := os.Open(fmt.Sprintf("/proc/self/fdinfo/%d", f.Fd()))
	if err != nil {
		return false
	}
	defer d.Close()
	b, err := io.ReadAll(io.LimitReader(d, 4097))
	if err != nil || len(b) > 4096 {
		return false
	}
	// fdinfo mostra a trava desta descrição, não a de outra abertura do
	// mesmo inode. O PID original pode já ter saído ou não ser visível.
	for linha := range strings.SplitSeq(string(b), "\n") {
		c := strings.Fields(linha)
		if len(c) == 9 && c[0] == "lock:" && c[2] == "FLOCK" && c[3] == "ADVISORY" && c[4] == "WRITE" && c[7] == "0" && c[8] == "EOF" {
			return true
		}
	}
	return false
}
