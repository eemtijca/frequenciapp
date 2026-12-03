//go:build integration

// Fixa no supervisor a mesma descrição de flock que protege a partida do ator.
package compose

import (
	"context"
	"fmt"
	"io"
	"os"
	goruntime "runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Não recebe descritores no canal. O supervisor duplica a descrição somente
// depois de autenticar o processo, a intenção e o lote. Se a partida ficar
// incerta, conserva o descritor até o descarte do perímetro, sem LOCK_UN.
type partidaRetidaQA struct {
	trava           *os.File
	descritor       int
	retida          bool
	enviada         bool
	clienteConcluiu bool
}

func (p *partidaRetidaQA) fixar(pid int32) error {
	if p.trava == nil || p.retida || pid <= 1 || goruntime.GOARCH != "amd64" {
		return errAtorPrimeiroPaiQA
	}
	const pidfdOpenAMD64, pidfdGetfdAMD64 = 434, 438
	pidfd, _, errno := syscall.Syscall(pidfdOpenAMD64, uintptr(pid), 0, 0)
	if errno != 0 {
		return errAtorPrimeiroPaiQA
	}
	defer syscall.Close(int(pidfd))
	dir, err := os.Open(fmt.Sprintf("/proc/%d/fdinfo", pid))
	if err != nil {
		return errAtorPrimeiroPaiQA
	}
	defer dir.Close()
	nomes, err := dir.Readdirnames(257)
	if err != nil && err != io.EOF || len(nomes) > 256 {
		return errAtorPrimeiroPaiQA
	}
	pin, err := p.trava.Stat()
	if err != nil || !regularAtorComUIDQA(pin, uint32(uidAtorSocketQA)) {
		return errAtorPrimeiroPaiQA
	}
	for _, nome := range nomes {
		fd, err := strconv.ParseUint(nome, 10, 31)
		if err != nil {
			return errAtorPrimeiroPaiQA
		}
		// fdinfo só indica candidatos. O fd pode mudar antes de duplicar;
		// a prova que vale é a feita na cópia local, com fstat e fdinfo.
		if !fdinfoFlockAtorQA(dir.Name()+"/"+nome, pin, pid) {
			continue
		}
		copia, _, errno := syscall.Syscall(pidfdGetfdAMD64, pidfd, uintptr(fd), 0)
		if errno != 0 {
			return errAtorPrimeiroPaiQA
		}
		var st syscall.Stat_t
		original := pin.Sys().(*syscall.Stat_t)
		if syscall.Fstat(int(copia), &st) == nil && st.Dev == original.Dev && st.Ino == original.Ino &&
			fdinfoFlockAtorQA(fmt.Sprintf("/proc/self/fdinfo/%d", copia), pin, pid) {
			// Sem finalizador: na saída incerta somente a destruição do
			// perímetro recolhe este descritor, não o coletor Go.
			p.descritor, p.retida = int(copia), true
			return nil
		}
		_ = syscall.Close(int(copia))
		return errAtorPrimeiroPaiQA
	}
	return errAtorPrimeiroPaiQA
}

func mesmoFlockAtorQA(f *os.File, pid int32) bool {
	i, err := f.Stat()
	return err == nil && fdinfoFlockAtorQA(fmt.Sprintf("/proc/self/fdinfo/%d", f.Fd()), i, pid)
}

func fdinfoFlockAtorQA(nome string, i os.FileInfo, pid int32) bool {
	f, err := os.Open(nome)
	if err != nil {
		return false
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 4097))
	if err != nil || len(b) > 4096 {
		return false
	}
	st := i.Sys().(*syscall.Stat_t)
	for linha := range strings.SplitSeq(string(b), "\n") {
		campos := strings.Fields(linha)
		if len(campos) == 9 && campos[0] == "lock:" && campos[2] == "FLOCK" && campos[3] == "ADVISORY" &&
			campos[4] == "WRITE" && (pid == 0 || campos[5] == strconv.FormatInt(int64(pid), 10)) && campos[6] == identidadeFlockAtorQA(st) &&
			campos[7] == "0" && campos[8] == "EOF" {
			return true
		}
	}
	return false
}

// Após o recolhimento do ator, importa a descrição duplicada, não o PID
// (que já pode ter desaparecido da projeção do kernel).
func (p *partidaRetidaQA) travada() bool {
	if !p.retida {
		return false
	}
	nome := fmt.Sprintf("/proc/self/fd/%d", p.descritor)
	i, err := os.Stat(nome)
	return err == nil && fdinfoFlockAtorQA(fmt.Sprintf("/proc/self/fdinfo/%d", p.descritor), i, 0)
}

func (p *partidaRetidaQA) fechar() error {
	if !p.retida {
		return nil
	}
	p.retida = false
	return syscall.Close(p.descritor)
}

func (p *partidaRetidaQA) executar(partir func(context.Context) error) func(context.Context) error {
	return func(ctx context.Context) error {
		if ctx.Err() != nil || !p.retida || p.enviada {
			return errAtorPrimeiroPaiQA
		}
		p.enviada = true
		// A queda do ator veda novos pedidos e a confirmação da rodada, mas
		// não cancela uma partida aceita: primeiro recolhe o efeito síncrono.
		vida, cancelar := context.WithTimeout(context.WithoutCancel(ctx), 110*time.Second)
		defer cancelar()
		if err := partir(vida); err != nil || vida.Err() != nil {
			return errAtorPrimeiroPaiQA
		}
		// O retorno confirma o cliente. O finalizador ainda deve provar
		// que o perímetro do Engine foi recolhido antes de fechar a trava.
		p.clienteConcluiu = true
		return nil
	}
}
