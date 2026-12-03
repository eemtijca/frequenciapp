//go:build integration

// Conserva fora do provisionador a descrição de flock da partida descartável.
package compose

import (
	"context"
	"fmt"
	"net"
	"os"
	"syscall"
	"time"
)

// O lançador externo cria este canal privado, fora do namespace da rodada.
// Nenhuma ponta pode ser entregue ao ator, a um cliente ou ao daemon.
func parRetencaoPrimeiroPaiQA() (*net.UnixConn, *os.File, error) {
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_SEQPACKET|syscall.SOCK_CLOEXEC, 0)
	if err != nil {
		return nil, nil, err
	}
	f := os.NewFile(uintptr(fds[0]), "guardião da trava")
	defer f.Close()
	filho := os.NewFile(uintptr(fds[1]), "provisionador da rodada")
	c, err := abrirCanalAtorQA(f)
	if err != nil {
		_ = filho.Close()
		return nil, nil, err
	}
	return c, filho, nil
}

func transmitirRetencaoPrimeiroPaiQA(ctx context.Context, canal *net.UnixConn, acao byte, direitos []byte) error {
	if canal == nil || ctx.Err() != nil {
		return errAtorPrimeiroPaiQA
	}
	prazo := time.Now().Add(5 * time.Second)
	if d, ok := ctx.Deadline(); ok && d.Before(prazo) {
		prazo = d
	}
	if canal.SetDeadline(prazo) != nil {
		return errAtorPrimeiroPaiQA
	}
	if n, oob, err := canal.WriteMsgUnix([]byte{acao}, direitos, nil); err != nil || n != 1 || oob != len(direitos) {
		return errAtorPrimeiroPaiQA
	}
	resposta, fds, err := lerRetencaoPrimeiroPaiQA(canal)
	if err != nil || resposta != acao || len(fds) != 0 || ctx.Err() != nil {
		fecharDireitosRetencaoQA(fds)
		return errAtorPrimeiroPaiQA
	}
	return nil
}

func lerRetencaoPrimeiroPaiQA(canal *net.UnixConn) (byte, []int, error) {
	var dado [1]byte
	var controle [128]byte
	n, oob, flags, _, err := canal.ReadMsgUnix(dado[:], controle[:])
	msgs, parseErr := syscall.ParseSocketControlMessage(controle[:oob])
	var fds []int
	for _, msg := range msgs {
		fdsMsg, err := syscall.ParseUnixRights(&msg)
		if err != nil {
			parseErr = err
		}
		fds = append(fds, fdsMsg...)
	}
	if err != nil || parseErr != nil || n != 1 || flags&(syscall.MSG_TRUNC|syscall.MSG_CTRUNC) != 0 {
		fecharDireitosRetencaoQA(fds)
		return 0, nil, errAtorPrimeiroPaiQA
	}
	return dado[0], fds, nil
}

func fecharDireitosRetencaoQA(fds []int) {
	for _, fd := range fds {
		_ = syscall.Close(fd)
	}
}

// quiescente só fecha após a prova externa de recolhimento do perímetro
// inteiro. Não nasce de EOF, cancelamento, erro ou Wait do provisionador.
// O único encerramento normal antecipado exige pedido do provisionador após
// comprovar a parada do Engine dedicado. O leitor terminal usa outra abertura.
func guardarRetencaoPrimeiroPaiQA(canal *net.UnixConn, quiescente <-chan struct{}) error {
	// Adaptador das sondas sintéticas anteriores ao provisionamento cgroup.
	return guardarRetencaoComProvaQA(canal, quiescente, func() error { return nil })
}

func guardarRetencaoComProvaQA(canal *net.UnixConn, quiescente <-chan struct{}, provar func() error) error {
	defer canal.Close()
	if quiescente == nil || provar == nil {
		return errAtorPrimeiroPaiQA
	}
	fim := make(chan struct{})
	defer close(fim)
	go func() {
		select {
		case <-quiescente:
			_ = canal.Close() // Interrompe a leitura, não fecha o flock.
		case <-fim:
		}
	}()
	acao, fds, err := lerRetencaoPrimeiroPaiQA(canal)
	if err != nil || acao != 'P' || len(fds) != 1 {
		fecharDireitosRetencaoQA(fds)
		return errAtorPrimeiroPaiQA
	}
	fd := fds[0]
	defer func() {
		if fd >= 0 {
			_ = syscall.Close(fd)
		}
	}()
	info, err := os.Stat(fmt.Sprintf("/proc/self/fd/%d", fd))
	if err != nil || !regularAtorQA(info) || !fdinfoFlockAtorQA(fmt.Sprintf("/proc/self/fdinfo/%d", fd), info, 0) {
		return errAtorPrimeiroPaiQA
	}
	if _, err := canal.Write([]byte{'P'}); err == nil {
		acao, extras, err := lerRetencaoPrimeiroPaiQA(canal)
		fecharDireitosRetencaoQA(extras)
		if err == nil && acao == 'L' && len(extras) == 0 && provar() == nil {
			// Fecha antes do ACK; a cópia local continua até recebê-lo.
			err := syscall.Close(fd)
			fd = -1
			if err != nil {
				return err
			}
			_, err = canal.Write([]byte{'L'})
			return err
		}
	}
	_ = canal.Close()
	<-quiescente // Sem prazo: incerteza não é licença para liberar a trava.
	return errAtorPrimeiroPaiQA
}
