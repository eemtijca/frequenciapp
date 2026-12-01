// Vincula a admissão do lançador ao descritor de cgroup observado pelo guardião.
package runtimecompose

import (
	"context"
	"fmt"
	"net"
	"os"
	"strconv"
	"syscall"
	"time"
)

func recusaCgroupQA(etapa string) error {
	return fmt.Errorf("%w: %s", errCgroupQA, etapa)
}

func credenciaisRetencaoQA(c *net.UnixConn, receber bool) error {
	r, err := c.SyscallConn()
	if err != nil {
		return err
	}
	n := 0
	if receber {
		n = 1
	}
	var efeito error
	err = r.Control(func(fd uintptr) { efeito = syscall.SetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_PASSCRED, n) })
	if err != nil {
		return err
	}
	return efeito
}

func receberAdmissaoCgroupQA(c *net.UnixConn, esperado os.FileInfo) (int, error) {
	return receberProvaCgroupQA(c, 0, 0, func(fd int) bool { return confereDescritorCgroupQA(fd, esperado) })
}

func confereDescritorCgroupQA(fd int, esperado os.FileInfo) bool {
	info, err := os.Stat("/proc/self/fd/" + strconv.Itoa(fd))
	var fs syscall.Statfs_t
	return err == nil && esperado != nil && os.SameFile(info, esperado) && syscall.Fstatfs(fd, &fs) == nil && fs.Type == magicCgroup2QA
}

func receberProvaCgroupQA(c *net.UnixConn, uid, gid uint32, conferir func(int) bool) (int, error) {
	if c.SetReadDeadline(time.Now().Add(45*time.Second)) != nil {
		return 0, recusaCgroupQA("prazo do pedido A")
	}
	acao, cred, fds, err := lerQuadroRetencaoCgroupQA(c)
	defer fecharDireitosRetencaoQA(fds)
	if err != nil || acao != 'A' || len(fds) != 1 {
		return 0, recusaCgroupQA("quadro A do provisionador")
	}
	if cred.Uid != uid || cred.Gid != gid || cred.Pid <= 1 {
		return 0, recusaCgroupQA("credencial do pedido A")
	}
	if !conferir(fds[0]) {
		return 0, recusaCgroupQA("descritor da raiz de cgroup v2")
	}
	return int(cred.Pid), nil
}

func lerQuadroRetencaoCgroupQA(c *net.UnixConn) (byte, syscall.Ucred, []int, error) {
	var dado [1]byte
	var controle [128]byte
	n, oob, flags, _, err := c.ReadMsgUnix(dado[:], controle[:])
	m, erro := syscall.ParseSocketControlMessage(controle[:oob])
	var cred *syscall.Ucred
	var fds []int
	for i := range m {
		msg := &m[i]
		switch {
		case msg.Header.Level == syscall.SOL_SOCKET && msg.Header.Type == syscall.SCM_RIGHTS:
			recebidos, e := syscall.ParseUnixRights(msg)
			if e != nil {
				erro = e
			}
			fds = append(fds, recebidos...)
		case msg.Header.Level == syscall.SOL_SOCKET && msg.Header.Type == syscall.SCM_CREDENTIALS && cred == nil:
			var e error
			cred, e = syscall.ParseUnixCredentials(msg)
			if e != nil {
				erro = e
			}
		default:
			erro = errCgroupQA
		}
	}
	if err != nil || erro != nil || n != 1 || flags&(syscall.MSG_TRUNC|syscall.MSG_CTRUNC) != 0 ||
		cred == nil || len(fds) > 1 || len(m) != 1+len(fds) {
		fecharDireitosRetencaoQA(fds)
		return 0, syscall.Ucred{}, nil, errCgroupQA
	}
	return dado[0], *cred, fds, nil
}

// Este modo nunca admite só por argumento, ambiente ou presença de cgroupfs.
// O guardião, em outro processo, lê a árvore global e precisa confirmar A.
func admitirRodadaPrimeiroPaiQA() (*canalRetencaoCgroupQA, error) {
	if os.Geteuid() != 0 || os.Getegid() != 0 || os.Getpid() == 1 {
		return nil, recusaCgroupQA("identidade do provisionador")
	}
	visao, err := visaoCgroupPrimeiroPaiQA()
	if err != nil {
		return nil, err
	}
	defer visao.fechar()
	// Só o lançador fornece este endpoint, criado com SOCK_SEQPACKET.
	var st syscall.Stat_t
	if syscall.Fstat(3, &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFSOCK {
		return nil, recusaCgroupQA("descritor herdado do canal")
	}
	f := os.NewFile(3, "admissão da rodada")
	syscall.CloseOnExec(3)
	c, err := abrirCanalAtorQA(f)
	_ = f.Close()
	if err != nil {
		return nil, recusaCgroupQA("abertura do canal seqpacket")
	}
	guardiao, err := criadorCanalCgroupQA(c)
	// A credencial do guardião externo é traduzida para PID 0 no filho.
	canal := &canalRetencaoCgroupQA{c, guardiao}
	var fase string
	switch {
	case err != nil || guardiao != (syscall.Ucred{Uid: 0, Gid: 0, Pid: 0}):
		fase = "identidade do guardião externo"
	case credenciaisRetencaoQA(c, true) != nil:
		fase = "recepção de credenciais no provisionador"
	case canal.transmitir(context.Background(), 'A', syscall.UnixRights(int(visao.ancora.Fd()))) != nil:
		fase = "confirmação A do guardião"
	}
	if fase != "" {
		_ = c.Close()
		return nil, recusaCgroupQA(fase)
	}
	return canal, nil
}
