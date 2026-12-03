//go:build integration

// Retém a descrição de flock com pares autenticados até a prova cgroup externa.
package compose

import (
	"context"
	"fmt"
	"net"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func vigiarSinaisRetencaoCgroupQA() (context.Context, context.CancelFunc) {
	// O cancelamento invalida o resultado, não devolve a trava. SIGKILL e
	// descarte da VM não são interceptáveis e encerram a posse do processo.
	return signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
}

func criadorCanalCgroupQA(c *net.UnixConn) (syscall.Ucred, error) {
	raw, err := c.SyscallConn()
	if err != nil {
		return syscall.Ucred{}, err
	}
	var cred *syscall.Ucred
	var erro error
	if err = raw.Control(func(fd uintptr) {
		cred, erro = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	}); err != nil {
		return syscall.Ucred{}, err
	}
	if erro != nil {
		return syscall.Ucred{}, erro
	}
	return *cred, nil
}

type canalRetencaoCgroupQA struct {
	*net.UnixConn
	guardiao syscall.Ucred
}

func (c *canalRetencaoCgroupQA) transmitir(ctx context.Context, acao byte, direitos []byte) error {
	if ctx.Err() != nil {
		return errCgroupQA
	}
	prazo := time.Now().Add(8 * time.Minute)
	if d, ok := ctx.Deadline(); ok && d.Before(prazo) {
		prazo = d
	}
	if c.SetDeadline(prazo) != nil {
		return errCgroupQA
	}
	if n, oob, err := c.WriteMsgUnix([]byte{acao}, direitos, nil); err != nil || n != 1 || oob != len(direitos) {
		return errCgroupQA
	}
	resposta, cred, fds, err := lerQuadroRetencaoCgroupQA(c.UnixConn)
	defer fecharDireitosRetencaoQA(fds)
	if err != nil || resposta != acao || cred != c.guardiao || len(fds) != 0 || ctx.Err() != nil {
		return errCgroupQA
	}
	return nil
}

func guardarRetencaoCgroupQA(ctx context.Context, canal *net.UnixConn, provisionador syscall.Ucred, uidAtor uint32, vivo, terminal func() bool, drenada <-chan struct{}, logf func(string, ...any)) error {
	defer canal.Close()
	fim := make(chan struct{})
	defer close(fim)
	go func() {
		select {
		case <-drenada:
			_ = canal.Close() // Desbloqueia a leitura, não fecha o flock.
		case <-fim:
		}
	}()
	receber := func(acao byte, quantidade int) ([]int, error) {
		recebida, cred, fds, err := lerQuadroRetencaoCgroupQA(canal)
		var motivo string
		switch {
		case err != nil:
			motivo = motivoCanalCgroupQA(err)
		case cred != provisionador:
			motivo = "credencial"
		case recebida != acao || len(fds) != quantidade:
			motivo = "quadro_inesperado"
		}
		if motivo != "" {
			fecharDireitosRetencaoQA(fds)
			etapa := "retencao"
			if acao == 'C' {
				etapa = "terminal"
			}
			logf("cgroup etapa=%s quadro=%c estado=recusado motivo=%s", etapa, acao, motivo)
			return nil, errCgroupQA
		}
		return fds, nil
	}
	logf("cgroup etapa=retencao quadro=T estado=aguardando_pedido")
	// O supervisor abre o inode antes de iniciar o ator. Fixamos essa
	// abertura, que não tem flock, para impedir troca ou reciclagem do inode.
	pins, err := receber('T', 1)
	if err != nil {
		return err
	}
	defer fecharDireitosRetencaoQA(pins)
	pin, err := os.Stat(fmt.Sprintf("/proc/self/fd/%d", pins[0]))
	if err != nil || !regularAtorComUIDQA(pin, uidAtor) || ctx.Err() != nil || !vivo() {
		logf("cgroup etapa=retencao quadro=T estado=recusado motivo=prova_do_pin_ou_provisionador")
		return errCgroupQA
	}
	if n, err := canal.Write([]byte{'T'}); err != nil || n != 1 {
		logf("cgroup etapa=retencao quadro=T estado=entrega_incerta")
		return errCgroupQA
	}
	logf("cgroup etapa=retencao quadro=T estado=pin_confirmado")
	fds, err := receber('P', 1)
	if err != nil {
		return err
	}
	defer fecharDireitosRetencaoQA(fds)
	fd := fds[0]
	info, err := os.Stat(fmt.Sprintf("/proc/self/fd/%d", fd))
	if err != nil || !regularAtorComUIDQA(info, uidAtor) || !os.SameFile(pin, info) || !fdinfoFlockAtorQA(fmt.Sprintf("/proc/self/fdinfo/%d", fd), info, 0) {
		logf("cgroup etapa=retencao quadro=P estado=recusado motivo=descricao_da_trava")
		return errCgroupQA
	}
	logf("cgroup etapa=retencao quadro=P estado=trava_retida")
	// A responsabilidade já foi assumida. Nem perder o ACK nem receber um
	// sinal permite fechar esta descrição antes da prova positiva completa.
	desfecho := errCgroupQA
	if !vivo() || ctx.Err() != nil {
		logf("cgroup etapa=retencao quadro=P estado=recusado motivo=provisionador_ou_cancelamento")
	} else if n, err := canal.Write([]byte{'P'}); err != nil || n != 1 {
		logf("cgroup etapa=retencao quadro=P estado=entrega_incerta")
	} else {
		logf("cgroup etapa=terminal quadro=C estado=aguardando_pedido")
		if _, err := receber('C', 0); err == nil {
			logf("cgroup etapa=terminal quadro=C estado=pedido_autenticado")
			var motivo string
			switch {
			case !vivo():
				motivo = "provisionador"
			case ctx.Err() != nil:
				motivo = "cancelamento"
			case !terminal():
				motivo = "prova_terminal"
			case ctx.Err() != nil:
				motivo = "cancelamento_apos_prova"
			case !fdinfoFlockAtorQA(fmt.Sprintf("/proc/self/fdinfo/%d", fd), info, 0):
				motivo = "descricao_da_trava"
			}
			if motivo != "" {
				logf("cgroup etapa=terminal quadro=C estado=recusado motivo=%s", motivo)
			} else {
				// Este ACK autoriza só a fase terminal. A descrição externa
				// permanece aberta até a drenagem posterior do controle.
				if n, err := canal.Write([]byte{'C'}); err == nil && n == 1 {
					logf("cgroup etapa=terminal quadro=C estado=gravado_no_canal")
					desfecho = nil
				} else {
					logf("cgroup etapa=terminal quadro=C estado=entrega_incerta")
				}
			}
		}
	}
	_ = canal.Close()
	<-drenada
	if ctx.Err() != nil {
		return errCgroupQA
	}
	return desfecho
}
