// Serve a prova em um processo lançador privilegiado e a solicita sem
// capacidades de troca de UID/GID no executor.
package lancador

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"os"
	"os/exec"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
)

const limiteArtefatoProva = 64 << 20

func (c composicaoBackup) probadorRemoto() geracoes.Probador {
	return func(ctx context.Context, ativa, candidata *geracoes.Manifesto, binario io.Reader) error {
		if ctx == nil || candidata == nil || binario == nil || c.Selecao.SocketProva == "" {
			return errComposicao
		}
		artefato, err := io.ReadAll(io.LimitReader(binario, limiteArtefatoProva+1))
		if err != nil || len(artefato) == 0 || len(artefato) > limiteArtefatoProva {
			return errComposicao
		}
		entrada := geracoes.EntradaProva{Ativa: ativa, Candidata: candidata, Temporario: c.Selecao.TemporarioProva}
		envelope, err := json.Marshal(entrada)
		if err != nil || len(envelope) == 0 || len(envelope) > geracoes.LimiteEnvelopeProva {
			return errComposicao
		}
		conexao, err := (&net.Dialer{}).DialContext(ctx, "unix", c.Selecao.SocketProva)
		if err != nil {
			return errComposicao
		}
		uc := conexao.(*net.UnixConn)
		defer uc.Close()
		parar := context.AfterFunc(ctx, func() { _ = uc.Close() })
		defer parar()
		if fim, ok := ctx.Deadline(); ok {
			_ = uc.SetDeadline(fim)
		}
		if !peerConfere(uc, c.Selecao.UIDLancador, c.Selecao.GIDLancador) {
			return errComposicao
		}
		var envLen [4]byte
		binary.BigEndian.PutUint32(envLen[:], uint32(len(envelope)))
		var artLen [8]byte
		binary.BigEndian.PutUint64(artLen[:], uint64(len(artefato)))
		for _, parte := range [][]byte{envLen[:], envelope, artLen[:], artefato} {
			if n, err := uc.Write(parte); err != nil || n != len(parte) {
				return errComposicao
			}
		}
		var status [1]byte
		if n, err := io.ReadFull(uc, status[:]); err != nil || n != 1 || status[0] != 0 || ctx.Err() != nil {
			return errComposicao
		}
		return nil
	}
}

// ServirProva atende somente o executor autenticado e executa o helper
// pinado com o UID/GID de prova. Roda no lançador, não no executor.
func ServirProva(ctx context.Context, c composicaoBackup, pin pino) error {
	if ctx == nil || c.Selecao.SocketProva == "" {
		return errComposicao
	}
	if i, err := os.Lstat(c.Selecao.SocketProva); err == nil {
		st, ok := i.Sys().(*syscall.Stat_t)
		if !ok || i.Mode()&os.ModeSocket == 0 || st.Uid != uint32(os.Geteuid()) || os.Remove(c.Selecao.SocketProva) != nil {
			return errComposicao
		}
	}
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: c.Selecao.SocketProva, Net: "unix"})
	if err != nil {
		return errComposicao
	}
	defer l.Close()
	if os.Chmod(c.Selecao.SocketProva, 0600) != nil {
		return errComposicao
	}
	parar := context.AfterFunc(ctx, func() { _ = l.Close() })
	defer parar()
	for {
		conn, err := l.AcceptUnix()
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return errComposicao
		}
		go atenderProva(ctx, c, pin, conn)
	}
}

func atenderProva(ctx context.Context, c composicaoBackup, pin pino, conn *net.UnixConn) {
	defer conn.Close()
	if !peerConfere(conn, c.Selecao.UIDExecutor, c.Selecao.GIDExecutor) {
		return
	}
	_ = conn.SetDeadline(time.Now().Add(20 * time.Second))
	var envLen [4]byte
	if _, err := io.ReadFull(conn, envLen[:]); err != nil {
		return
	}
	n := binary.BigEndian.Uint32(envLen[:])
	if n == 0 || n > geracoes.LimiteEnvelopeProva {
		return
	}
	envelope := make([]byte, n)
	if _, err := io.ReadFull(conn, envelope); err != nil {
		return
	}
	var artLen [8]byte
	if _, err := io.ReadFull(conn, artLen[:]); err != nil {
		return
	}
	m := binary.BigEndian.Uint64(artLen[:])
	if m == 0 || m > limiteArtefatoProva {
		return
	}
	artefato := make([]byte, m)
	if _, err := io.ReadFull(conn, artefato); err != nil {
		return
	}
	var entrada geracoes.EntradaProva
	if json.Unmarshal(envelope, &entrada) != nil {
		return
	}
	if !c.executarProva(ctx, envelope, artefato, pin) {
		return
	}
	_, _ = conn.Write([]byte{0})
}

func esperarProva(caminho string, limite time.Duration) bool {
	fim := time.Now().Add(limite)
	for time.Now().Before(fim) {
		if i, err := os.Lstat(caminho); err == nil && i.Mode()&os.ModeSocket != 0 {
			return true
		}
		time.Sleep(5 * time.Millisecond)
	}
	return false
}

func (c composicaoBackup) executarProva(ctx context.Context, envelope, artefato []byte, pin pino) bool {
	arquivo, st, err := abrirProtegido(c.Selecao.Helper, uint32(os.Geteuid()), executavelProva)
	if err != nil {
		return false
	}
	defer arquivo.Close()
	observado, err := pinoDeArquivo(arquivo, st, executavelProva)
	if err != nil || observado != pin {
		return false
	}
	var envLen [4]byte
	binary.BigEndian.PutUint32(envLen[:], uint32(len(envelope)))
	cmd := exec.CommandContext(ctx, "/proc/self/fd/3")
	cmd.ExtraFiles = []*os.File{arquivo}
	cmd.Dir = "/"
	cmd.Env = []string{}
	cmd.Stdin = io.MultiReader(bytes.NewReader(envLen[:]), bytes.NewReader(envelope), bytes.NewReader(artefato))
	cmd.Stdout, cmd.Stderr = io.Discard, io.Discard
	if c.Selecao.UIDProva != uint32(os.Geteuid()) || c.Selecao.GIDProva != uint32(os.Getegid()) {
		cmd.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{
			Uid: c.Selecao.UIDProva, Gid: c.Selecao.GIDProva, Groups: []uint32{},
		}}
	}
	cmd.WaitDelay = time.Second
	return cmd.Run() == nil && ctx.Err() == nil
}

func peerConfere(c *net.UnixConn, uid, gid uint32) bool {
	raw, err := c.SyscallConn()
	if err != nil {
		return false
	}
	var cred *syscall.Ucred
	var credErr error
	if raw.Control(func(fd uintptr) {
		cred, credErr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	}) != nil || credErr != nil || cred == nil {
		return false
	}
	return cred.Uid == uid && cred.Gid == gid
}

// ExecutarLancador inicia o executor sem capacidades e serve a prova.
func ExecutarLancador(ctx context.Context, args []string, saida io.Writer) int {
	if len(args) != 2 || args[0] != "backup" || args[1] != "agendado" {
		return responder(saida, resposta{Resultado: "operacao_recusada"}, 3)
	}
	f := fonte{raizAdministrativa, 0}
	_, comp, pinos, err := f.carregarComposicao()
	if err != nil {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	ctx, cancelar := context.WithCancel(ctx)
	defer cancelar()
	go func() { _ = ServirProva(ctx, comp, pinos.Recursos["helper"]) }()
	if !esperarProva(comp.Selecao.SocketProva, 2*time.Second) {
		return 3
	}
	cmd := exec.CommandContext(ctx, comp.Selecao.Setpriv, "--no-new-privs", "--bounding-set=-all",
		"--inh-caps=-all", "--ambient-caps=-all", "--", comp.Selecao.Executor, "backup", "agendado")
	cmd.Dir = "/"
	cmd.Env = []string{}
	cmd.Stdout, cmd.Stderr = saida, os.Stderr
	cmd.WaitDelay = time.Second
	err = cmd.Run()
	cancelar()
	if err != nil {
		return 3
	}
	return 0
}
