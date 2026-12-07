// Serve a prova em um processo lançador privilegiado e a solicita sem
// capacidades de troca de UID/GID no executor.
package lancador

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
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
		publica, ok := c.chaveProva()
		if !ok {
			return errComposicao
		}
		artefato, err := io.ReadAll(io.LimitReader(binario, limiteArtefatoProva+1))
		if err != nil || len(artefato) == 0 || len(artefato) > limiteArtefatoProva {
			return errComposicao
		}
		entrada := geracoes.EntradaProva{Ativa: ativa, Candidata: candidata, Temporario: c.Selecao.TemporarioProva}
		if _, err := rand.Read(entrada.Desafio[:]); err != nil {
			return errComposicao
		}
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
		var resposta [1 + ed25519.SignatureSize]byte
		if n, err := io.ReadFull(uc, resposta[:]); err != nil || n != len(resposta) || resposta[0] != 0 ||
			!ed25519.Verify(publica, mensagemProva(entrada.Desafio), resposta[1:]) || ctx.Err() != nil {
			return errComposicao
		}
		return nil
	}
}

// ServirProva atende somente o executor autenticado e executa o helper
// pinado com o UID/GID de prova. Roda no lançador, não no executor.
func ServirProva(ctx context.Context, c composicaoBackup, pin pino, l *net.UnixListener, privada ed25519.PrivateKey) error {
	if ctx == nil || l == nil || !socketHerdadoValido(l, c.Selecao.SocketProva) {
		return errComposicao
	}
	defer l.Close()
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
		go atenderProva(ctx, c, pin, privada, conn)
	}
}

func atenderProva(ctx context.Context, c composicaoBackup, pin pino, privada ed25519.PrivateKey, conn *net.UnixConn) {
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
	if json.Unmarshal(envelope, &entrada) != nil || len(privada) != ed25519.PrivateKeySize ||
		!c.executarProva(ctx, envelope, artefato, pin) {
		return
	}
	_, _ = conn.Write(append([]byte{0}, ed25519.Sign(privada, mensagemProva(entrada.Desafio))...))
}

func socketHerdadoValido(l *net.UnixListener, caminho string) bool {
	if l == nil || !caminhoValido(caminho) {
		return false
	}
	endereco, ok := l.Addr().(*net.UnixAddr)
	if !ok || endereco.Name != caminho {
		return false
	}
	p, err := os.Lstat(caminho)
	if err != nil || p.Mode()&os.ModeSocket == 0 {
		return false
	}
	st, ok := p.Sys().(*syscall.Stat_t)
	if !ok || p.Mode().Perm()&^os.FileMode(0660) != 0 {
		return false
	}
	return st.Uid == 0 || st.Uid == uint32(os.Geteuid())
}
func mensagemProva(desafio [32]byte) []byte {
	return append([]byte("frequenciapp/prova/v1\x00"), desafio[:]...)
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

func lerChavePrivada(caminho string) (ed25519.PrivateKey, error) {
	f, err := os.OpenFile(caminho, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, errComposicao
	}
	defer f.Close()
	i, err := f.Stat()
	st, ok := i.Sys().(*syscall.Stat_t)
	if err != nil || !ok || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || st.Nlink != 1 || st.Uid != 0 {
		return nil, errComposicao
	}
	b, err := io.ReadAll(io.LimitReader(f, ed25519.PrivateKeySize+1))
	if err != nil || len(b) != ed25519.PrivateKeySize {
		return nil, errComposicao
	}
	return ed25519.PrivateKey(b), nil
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
func ExecutarLancador(ctx context.Context, args []string, saida io.Writer, prova, journal *net.UnixListener) int {
	if len(args) != 2 || args[0] != "backup" || args[1] != "agendado" || !escritaCatalogoHabilitada {
		return responder(saida, resposta{Resultado: "operacao_recusada"}, 3)
	}
	f := fonte{raizAdministrativa, 0}
	c, comp, pinos, err := f.carregarComposicao()
	if err != nil {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	if prova == nil || journal == nil || !socketHerdadoValido(prova, comp.Selecao.SocketProva) ||
		!socketHerdadoValidoModo(journal, comp.Selecao.SocketJournal, 0660, comp.Selecao.UIDExecutor) {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	if os.Geteuid() == 0 {
		// Os diretórios runtime são criados pelo systemd. O grupo do executor
		// precisa atravessá-los; o dono e o modo continuam pinados.
		if os.Chown(filepath.Dir(comp.Selecao.SocketJournal), 0, int(comp.Catalogo.GIDCustodiante)) != nil ||
			os.Chown(filepath.Dir(comp.Catalogo.Socket), int(comp.Catalogo.UIDCustodiante), int(comp.Catalogo.GIDCustodiante)) != nil {
			return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
		}
	}
	chave, err := lerChavePrivada(comp.Selecao.ChavePrivadaProva)
	if err != nil {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	escritor, err := abrirJournalServidor(c, comp, pinos, chave)
	if err != nil {
		return responder(saida, resposta{Resultado: "configuracao_recusada"}, 3)
	}
	defer escritor.Fechar()
	ctx, cancelar := context.WithCancel(ctx)
	defer cancelar()
	go func() { _ = ServirProva(ctx, comp, pinos.Recursos["helper"], prova, chave) }()
	go func() { _ = escritor.Servir(ctx, journal) }()
	if !esperarProva(comp.Selecao.SocketProva, 2*time.Second) {
		return 3
	}
	cmd := exec.CommandContext(ctx, comp.Selecao.Setpriv, "--no-new-privs", "--bounding-set=-all",
		"--inh-caps=-all", "--ambient-caps=-all", "--reuid", strconv.FormatUint(uint64(comp.Selecao.UIDExecutor), 10),
		"--regid", strconv.FormatUint(uint64(comp.Selecao.GIDExecutor), 10),
		"--groups", strconv.FormatUint(uint64(comp.Catalogo.GIDCustodiante), 10),
		"--", comp.Selecao.Executor, "backup", "agendado")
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
