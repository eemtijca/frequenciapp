// Vincula a consulta descartável à instância provisionada e ao flock real.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net"
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	soPeerPIDFD      = 77 // Linux SO_PEERPIDFD; falta de suporte implica recusa.
	pidFSMagic       = 0x50494446
	maxPedidoExpurgo = 8192
)

func flockComprovado(fd int, trava identidade) bool {
	var st syscall.Stat_t
	if syscall.Fstat(fd, &st) != nil || st.Mode != syscall.S_IFREG|0600 || st.Nlink != 1 ||
		st.Uid != uint32(os.Geteuid()) || (identidade{st.Dev, st.Ino}) != trava {
		return false
	}
	b, err := os.ReadFile(fmt.Sprintf("/proc/self/fdinfo/%d", fd))
	if err != nil {
		return false
	}
	for _, linha := range strings.Split(string(b), "\n") {
		campos := strings.Fields(linha)
		if len(campos) == 9 && campos[0] == "lock:" && campos[2] == "FLOCK" &&
			campos[3] == "ADVISORY" && campos[4] == "WRITE" && campos[7] == "0" && campos[8] == "EOF" {
			return true // O kernel só inclui aqui flocks dessa descrição de arquivo.
		}
	}
	return false
}

func (i instalacao) descritorFlock() int {
	id, err := identidadeDe(i.caminhoTrava(), 0600)
	if err != nil {
		return -1
	}
	entradas, err := os.ReadDir("/proc/self/fd")
	if err != nil {
		return -1
	}
	for _, e := range entradas {
		fd, err := strconv.Atoi(e.Name())
		if err == nil && flockComprovado(fd, id) {
			return fd
		}
	}
	return -1
}

func pidfdDoPar(c *net.UnixConn) (int, error) {
	raw, err := c.SyscallConn()
	if err != nil {
		return -1, err
	}
	var pidfd int
	var consulta error
	err = raw.Control(func(fd uintptr) {
		pidfd, consulta = syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, soPeerPIDFD)
	})
	if err != nil {
		return -1, err
	}
	if consulta != nil {
		return -1, consulta
	}
	return pidfd, nil
}

func identidadePidfd(pidfd int) (identidade, error) {
	var fs syscall.Statfs_t
	if err := syscall.Fstatfs(pidfd, &fs); err != nil {
		return identidade{}, err
	}
	// SO_PEERPIDFD também existe com pidfds de inode anônimo compartilhado.
	if fs.Type != pidFSMagic {
		return identidade{}, errors.New("descritor fora de pidfs")
	}
	var st syscall.Stat_t
	if err := syscall.Fstat(pidfd, &st); err != nil {
		return identidade{}, err
	}
	return identidade{st.Dev, st.Ino}, nil
}

func parVivoEAdotado(pidfd int) bool {
	id, err := identidadePidfd(pidfd)
	if err != nil {
		return false
	}
	b, err := os.ReadFile("/registro-expurgo/solicitante.json")
	var esperado identidade
	if err != nil || json.Unmarshal(b, &esperado) != nil || id != esperado {
		return false
	}
	ep, err := syscall.EpollCreate1(syscall.EPOLL_CLOEXEC)
	if err != nil {
		return false
	}
	defer syscall.Close(ep)
	if syscall.EpollCtl(ep, syscall.EPOLL_CTL_ADD, pidfd, &syscall.EpollEvent{Events: syscall.EPOLLIN}) != nil {
		return false
	}
	var eventos [1]syscall.EpollEvent
	n, err := syscall.EpollWait(ep, eventos[:], 0)
	return err == nil && n == 0
}

func lerPedidoExpurgo(c *net.UnixConn) (pedido, int, bool) {
	var p pedido
	dados := make([]byte, maxPedidoExpurgo)
	oob := make([]byte, syscall.CmsgSpace(4))
	n, noob, flags, _, err := c.ReadMsgUnix(dados, oob)
	mensagens, ec := syscall.ParseSocketControlMessage(oob[:noob])
	var fds []int
	for _, m := range mensagens {
		novos, err := syscall.ParseUnixRights(&m)
		if err != nil {
			ec = err
			continue
		}
		fds = append(fds, novos...)
	}
	if err != nil || ec != nil || flags&(syscall.MSG_TRUNC|syscall.MSG_CTRUNC) != 0 || len(fds) > 1 ||
		json.Unmarshal(dados[:n], &p) != nil {
		for _, fd := range fds {
			_ = syscall.Close(fd)
		}
		return p, -1, false
	}
	if len(fds) == 0 {
		return p, -1, true
	}
	return p, fds[0], true
}

func (a *autoridade) atenderExpurgo(c *net.UnixConn) {
	defer c.Close()
	if c.SetDeadline(time.Now().Add(5*time.Second)) != nil {
		return
	}
	p, fd, ok := lerPedidoExpurgo(c)
	if !ok {
		return
	}
	defer func() { _ = syscall.Close(fd) }()
	pidfd, _ := pidfdDoPar(c)
	defer syscall.Close(pidfd)

	a.mu.Lock()
	defer a.mu.Unlock()
	r := resposta{Estado: "recusado"}
	provar := func() bool { return parVivoEAdotado(pidfd) && flockComprovado(fd, a.s.Trava) }
	switch {
	case p.Alvo != a.Alvo || !(p.Acao == "provar" && p.Expurgo == nil || p.Acao == "" && p.Expurgo != nil):
		r.Motivo = "pedido"
	case pidfd < 0 || !parVivoEAdotado(pidfd):
		r.Motivo = "solicitante"
	case !flockComprovado(fd, a.s.Trava):
		r.Motivo = "posse_trava"
	case p.Expurgo != nil:
		r = a.decidirExpurgo(p.Expurgo, r, provar)
	default:
		r.Motivo = "corte"
		if a.corteAutorizado() {
			_, captura, err := a.lerJournal()
			switch {
			case err != nil:
				r.Motivo = "journal_ilegivel"
			case !maps.Equal(a.s.Piso, captura.piso()):
				r.Motivo = "piso"
			case !provar():
				r.Motivo = "vigencia_conjunta"
			default:
				r = resposta{Estado: "autorizado", Alvo: a.Alvo}
			}
		}
	}
	// Fecha a referência transferida antes de responder; o executor deve manter
	// a sua própria referência. Não adquire nem converte o flock recebido.
	_ = syscall.Close(fd)
	fd = -1
	if !parVivoEAdotado(pidfd) && r.Estado != "recusado" {
		r = resposta{Estado: "recusado", Motivo: "solicitante"}
	}
	b, err := json.Marshal(r)
	if err == nil {
		_, _ = c.Write(b)
	}
}

func solicitarExpurgo(ctx context.Context, p pedido, fd int) (resposta, error) {
	d := net.Dialer{Timeout: time.Second}
	conexao, err := d.DialContext(ctx, "unixpacket", "/canal")
	if err != nil {
		return resposta{}, err
	}
	c := conexao.(*net.UnixConn)
	defer c.Close()
	parar := context.AfterFunc(ctx, func() { _ = c.Close() })
	defer parar()
	if fim, ok := ctx.Deadline(); ok {
		if err := c.SetDeadline(fim); err != nil {
			return resposta{}, err
		}
	}
	b, err := json.Marshal(p)
	if err != nil {
		return resposta{}, err
	}
	var oob []byte
	if fd >= 0 {
		oob = syscall.UnixRights(fd)
	}
	if _, _, err = c.WriteMsgUnix(b, oob, nil); err != nil {
		return resposta{}, err
	}
	var r resposta
	b = make([]byte, maxPedidoExpurgo)
	n, _, flags, _, err := c.ReadMsgUnix(b, nil)
	if err != nil {
		return r, err
	}
	if flags&(syscall.MSG_TRUNC|syscall.MSG_CTRUNC) != 0 {
		return r, fmt.Errorf("resposta truncada")
	}
	err = json.Unmarshal(b[:n], &r)
	return r, err
}
