//go:build integration

// Vincula a admissão do lançador ao descritor de cgroup observado pelo guardião.
package compose

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"syscall"
	"time"
)

func recusaCgroupQA(etapa string) error {
	return fmt.Errorf("%w; motivo=%s", errCgroupQA, etapa)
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
		return 0, recusaCgroupQA("configuracao_prazo_a")
	}
	acao, cred, fds, err := lerQuadroRetencaoCgroupQA(c)
	defer fecharDireitosRetencaoQA(fds)
	if err != nil {
		return 0, recusaCgroupQA("recepcao_a_" + motivoCanalCgroupQA(err))
	}
	if acao != 'A' || len(fds) != 1 {
		return 0, recusaCgroupQA("recepcao_a_quadro_inesperado")
	}
	if cred.Uid != uid || cred.Gid != gid || cred.Pid <= 1 {
		return 0, recusaCgroupQA("credencial_a")
	}
	if !conferir(fds[0]) {
		return 0, recusaCgroupQA("descritor_raiz")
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
		switch {
		case errors.Is(err, os.ErrDeadlineExceeded):
			err = os.ErrDeadlineExceeded
		case errors.Is(err, net.ErrClosed):
			err = net.ErrClosed
		case n == 0 && oob == 0 && flags&(syscall.MSG_TRUNC|syscall.MSG_CTRUNC) == 0 && (err == nil || errors.Is(err, io.EOF)):
			err = io.EOF
		default:
			err = errCgroupQA
		}
		return 0, syscall.Ucred{}, nil, err
	}
	return dado[0], *cred, fds, nil
}

func motivoCanalCgroupQA(err error) string {
	switch {
	case errors.Is(err, os.ErrDeadlineExceeded):
		return "prazo_esgotado"
	case errors.Is(err, net.ErrClosed):
		return "canal_fechado"
	case errors.Is(err, io.EOF):
		return "fim_do_canal"
	default:
		return "quadro_invalido"
	}
}

func enviarAutorizacaoCgroupQA(c *net.UnixConn, logf func(string, ...any)) error {
	logf("cgroup etapa=autorizacao quadro=A estado=envio_iniciado")
	if n, err := c.Write([]byte{'A'}); err != nil || n != 1 {
		logf("cgroup etapa=autorizacao quadro=A estado=entrega_incerta")
		return recusaCgroupQA("envio_a")
	}
	// A escrita não confirma que o destinatário recebeu e validou o quadro.
	logf("cgroup etapa=autorizacao quadro=A estado=gravado_no_canal")
	return nil
}

// Este modo nunca admite só por argumento, ambiente ou presença de cgroupfs.
// O guardião, em outro processo, lê a árvore global e precisa confirmar A.
func admitirRodadaPrimeiroPaiQA() (*canalRetencaoCgroupQA, error) {
	if os.Geteuid() != 0 || os.Getegid() != 0 || os.Getpid() == 1 {
		return nil, recusaCgroupQA("identidade_provisionador")
	}
	visao, err := visaoCgroupPrimeiroPaiQA()
	if err != nil {
		return nil, err
	}
	defer visao.fechar()
	// Só o lançador fornece este endpoint, criado com SOCK_SEQPACKET.
	var st syscall.Stat_t
	if syscall.Fstat(3, &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFSOCK {
		return nil, recusaCgroupQA("descritor_canal")
	}
	f := os.NewFile(3, "admissão da rodada")
	syscall.CloseOnExec(3)
	c, err := abrirCanalAtorQA(f)
	_ = f.Close()
	if err != nil {
		return nil, recusaCgroupQA("abertura_canal")
	}
	guardiao, err := criadorCanalCgroupQA(c)
	// A credencial do guardião externo é traduzida para PID 0 no filho.
	canal := &canalRetencaoCgroupQA{c, guardiao}
	var fase string
	switch {
	case err != nil || guardiao != (syscall.Ucred{Uid: 0, Gid: 0, Pid: 0}):
		fase = "identidade_guardiao"
	case credenciaisRetencaoQA(c, true) != nil:
		fase = "recepcao_credenciais"
	case canal.transmitir(context.Background(), 'A', syscall.UnixRights(int(visao.ancora.Fd()))) != nil:
		fase = "validacao_ack_a"
	}
	if fase != "" {
		_ = c.Close()
		return nil, recusaCgroupQA(fase)
	}
	return canal, nil
}
