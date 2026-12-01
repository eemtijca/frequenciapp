// Entrega ao supervisor apenas o vínculo da partida Compose selada do ator.
package runtimecompose

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"sync"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

const limiteAtorPrimeiroPaiQA = 4096

var errAtorPrimeiroPaiQA = errors.New("handoff do ator de adoção não confirmado")

type quadroAtorPrimeiroPaiQA struct {
	Acao           string
	ModeloSHA256   string                      `json:",omitempty"`
	IntencaoSHA256 string                      `json:",omitempty"`
	ReciboSHA256   string                      `json:",omitempty"`
	Engine         observador.SocketEsperado   `json:",omitzero"`
	Fase           FaseAditiva                 `json:",omitempty"`
	Material       *MaterialCanalPrimeiroPaiQA `json:",omitempty"`
}

type executorAtorPrimeiroPaiQA struct {
	canal     *net.UnixConn
	engine    observador.SocketEsperado
	manifesto string
	intencao  string
	mu        sync.Mutex
	marcar    func(string)
}

func (a *executorAtorPrimeiroPaiQA) marco(m string) {
	if a.marcar != nil {
		a.marcar(m)
	}
}

var _ Executor = (*executorAtorPrimeiroPaiQA)(nil)

func (a *executorAtorPrimeiroPaiQA) ConferirSocket(ctx context.Context, s observador.SocketEsperado) error {
	if s != a.engine {
		return errAtorPrimeiroPaiQA
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.enviar(ctx, quadroAtorPrimeiroPaiQA{Acao: "conferir", Engine: s})
}

func (a *executorAtorPrimeiroPaiQA) solicitar(ctx context.Context, v custodiadigital.Vinculo) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.intencao != "" || !hashValido.MatchString(v.IntencaoSHA256) || !hashValido.MatchString(v.ReciboSHA256) {
		return errAtorPrimeiroPaiQA
	}
	if err := a.enviar(ctx, quadroAtorPrimeiroPaiQA{Acao: "fixar", Engine: a.engine, IntencaoSHA256: v.IntencaoSHA256, ReciboSHA256: v.ReciboSHA256}); err != nil {
		return err
	}
	a.intencao = v.IntencaoSHA256
	a.marco("fixacao-confirmada")
	return nil
}

func (a *executorAtorPrimeiroPaiQA) ExecutarCompose(ctx context.Context, s observador.SocketEsperado, p implantacao.Partida) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if ctx == nil || ctx.Err() != nil || s != a.engine || a.intencao == "" {
		return errAtorPrimeiroPaiQA
	}
	cmd, err := p.ComandoCompose(ctx)
	if err != nil {
		return errAtorPrimeiroPaiQA
	}
	b, err := io.ReadAll(io.LimitReader(cmd.Stdin, 2*limiteProva+1))
	if err != nil || len(b) > 2*limiteProva || shaQA(b) != a.manifesto {
		return errAtorPrimeiroPaiQA
	}
	return a.enviar(ctx, quadroAtorPrimeiroPaiQA{Acao: "partir", Engine: s, IntencaoSHA256: a.intencao, ModeloSHA256: a.manifesto})
}

func (a *executorAtorPrimeiroPaiQA) enviar(ctx context.Context, q quadroAtorPrimeiroPaiQA) error {
	var resposta [2]byte
	n, err := a.trocar(ctx, q, resposta[:])
	if err != nil || n != 1 || resposta[0] != 1 {
		return errAtorPrimeiroPaiQA
	}
	return nil
}

func (a *executorAtorPrimeiroPaiQA) trocar(ctx context.Context, q quadroAtorPrimeiroPaiQA, resposta []byte) (int, error) {
	return a.trocarComPrazo(ctx, q, resposta, 115*time.Second)
}

func (a *executorAtorPrimeiroPaiQA) trocarComPrazo(ctx context.Context, q quadroAtorPrimeiroPaiQA, resposta []byte, duracao time.Duration) (int, error) {
	emissao := q.Acao == "emitir"
	if emissao {
		a.marco("pedido-emissao-iniciado")
	}
	if ctx == nil || ctx.Err() != nil || a.canal == nil {
		return 0, errAtorPrimeiroPaiQA
	}
	prazo := time.Now().Add(duracao)
	if d, ok := ctx.Deadline(); ok && d.Before(prazo) {
		prazo = d
	}
	if a.canal.SetDeadline(prazo) != nil {
		return 0, errAtorPrimeiroPaiQA
	}
	parar := context.AfterFunc(ctx, func() { _ = a.canal.Close() })
	defer parar()
	b, err := json.Marshal(q)
	if err != nil || len(b) > limiteAtorPrimeiroPaiQA {
		return 0, errAtorPrimeiroPaiQA
	}
	if n, err := a.canal.Write(b); err != nil || n != len(b) {
		if emissao {
			a.marco("pedido-emissao-recusado")
		}
		return 0, errAtorPrimeiroPaiQA
	}
	if emissao {
		a.marco("pedido-emissao-enviado")
	}
	n, _, flags, _, err := a.canal.ReadMsgUnix(resposta, nil)
	if err != nil || n == 0 || flags&(syscall.MSG_TRUNC|syscall.MSG_CTRUNC) != 0 || ctx.Err() != nil {
		if emissao {
			a.marco("resposta-emissao-recusada")
		}
		_ = a.canal.Close()
		return 0, errAtorPrimeiroPaiQA
	}
	if emissao {
		a.marco("resposta-emissao-lida")
	}
	return n, nil
}

// O supervisor cria o par conectado antes do spawn. Só o lado do ator é
// herdado. SCM_CREDENTIALS identifica quem enviou cada pedido, não quem criou
// o par; o ator confere SO_PEERCRED do supervisor antes de abrir o canal.
func parAtorPrimeiroPaiQA() (*net.UnixConn, *os.File, error) {
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_SEQPACKET|syscall.SOCK_CLOEXEC, 0)
	if err != nil {
		return nil, nil, err
	}
	pai, filho := os.NewFile(uintptr(fds[0]), "supervisor"), os.NewFile(uintptr(fds[1]), "ator")
	defer pai.Close()
	if err := syscall.SetsockoptInt(fds[0], syscall.SOL_SOCKET, syscall.SO_PASSCRED, 1); err != nil {
		filho.Close()
		return nil, nil, err
	}
	c, err := abrirCanalAtorQA(pai)
	if err != nil {
		filho.Close()
		return nil, nil, err
	}
	return c, filho, nil
}

func abrirCanalAtorQA(f *os.File) (*net.UnixConn, error) {
	c, err := net.FileConn(f)
	if err != nil {
		return nil, err
	}
	u, ok := c.(*net.UnixConn)
	if !ok || u.LocalAddr().Network() != "unixpacket" || u.RemoteAddr() == nil {
		_ = c.Close()
		return nil, errAtorPrimeiroPaiQA
	}
	return u, nil
}

func receberAtorQA(c *net.UnixConn, uid uint32) (quadroAtorPrimeiroPaiQA, int32, error) {
	var b [limiteAtorPrimeiroPaiQA]byte
	// A folga permite detectar e fechar direitos enviados fora do contrato.
	var controle [256]byte
	n, oob, flags, _, err := c.ReadMsgUnix(b[:], controle[:])
	truncado := flags&(syscall.MSG_TRUNC|syscall.MSG_CTRUNC) != 0
	// Com SO_PASSCRED, um quadro vazio pode retornar EOF e ainda trazer
	// credenciais. Inspeciona o controle e fecha direitos antes de recusá-lo.
	if err != nil && oob == 0 && !truncado {
		return quadroAtorPrimeiroPaiQA{}, 0, err
	}
	m, errControle := syscall.ParseSocketControlMessage(controle[:oob])
	if errControle != nil {
		return quadroAtorPrimeiroPaiQA{}, 0, errAtorPrimeiroPaiQA
	}
	for _, msg := range m {
		if msg.Header.Level == syscall.SOL_SOCKET && msg.Header.Type == syscall.SCM_RIGHTS {
			fds, _ := syscall.ParseUnixRights(&msg)
			for _, fd := range fds {
				_ = syscall.Close(fd)
			}
		}
	}
	if err != nil || n == 0 || truncado || len(m) != 1 {
		return quadroAtorPrimeiroPaiQA{}, 0, errAtorPrimeiroPaiQA
	}
	cred, err := syscall.ParseUnixCredentials(&m[0])
	if err != nil || cred.Uid != uid || cred.Gid != uid || cred.Pid <= 1 {
		return quadroAtorPrimeiroPaiQA{}, 0, errAtorPrimeiroPaiQA
	}
	q, err := lerQuadroPrimeiroPaiQA[quadroAtorPrimeiroPaiQA](bytes.NewReader(b[:n]), limiteAtorPrimeiroPaiQA)
	return q, cred.Pid, err
}

// Todos os callbacks são do provisionador. O ator fornece somente hashes e
// o pin já cadastrado; não escolhe o cofre, o modelo, argumentos ou arquivos.
type supervisorPartidaPrimeiroPaiQA struct {
	emitir          func(context.Context, int32, MaterialCanalPrimeiroPaiQA) (Emissao, error)
	recuperacao     func(context.Context) (string, error)
	engine          observador.SocketEsperado
	modelo          string
	conferirSocket  func(context.Context, observador.SocketEsperado) error
	fixar           func(context.Context, int32, string, string) error
	conferirPartida func(context.Context, int32, string, string) error
	partir          func(context.Context) error
	observar        ObservadorAditivo
	marcar          func(string)
}

func (s supervisorPartidaPrimeiroPaiQA) marco(m string) {
	if s.marcar != nil {
		s.marcar(m)
	}
}

func (s supervisorPartidaPrimeiroPaiQA) conferirVinculoAtor(ctx context.Context, q quadroAtorPrimeiroPaiQA) bool {
	return q.Material == nil && q.Fase == 0 && q.Engine == s.engine && s.conferirSocket(ctx, s.engine) == nil
}

func quadroConferenciaAtorQA(pin observador.SocketEsperado) quadroAtorPrimeiroPaiQA {
	return quadroAtorPrimeiroPaiQA{Acao: "conferir", Engine: pin}
}

func confirmarQuadroAtorQA(ctx context.Context, canal *net.UnixConn) bool {
	n, err := canal.Write([]byte{1})
	return err == nil && n == 1 && ctx.Err() == nil
}

func (s supervisorPartidaPrimeiroPaiQA) servir(ctx context.Context, canal *net.UnixConn) error {
	defer canal.Close()
	if ctx == nil || ctx.Err() != nil || !hashValido.MatchString(s.modelo) || s.conferirSocket == nil || s.fixar == nil || s.conferirPartida == nil || s.partir == nil {
		return errAtorPrimeiroPaiQA
	}
	parar := context.AfterFunc(ctx, func() { _ = canal.Close() })
	defer parar()
	var pid int32
	var intencao, recibo string
	partiu := false
	for range 256 {
		q, peer, err := receberAtorQA(canal, uidAtorSocketQA)
		if errors.Is(err, io.EOF) && ctx.Err() == nil && partiu {
			return nil
		}
		if err != nil || ctx.Err() != nil || (pid != 0 && pid != peer) {
			if ctx.Err() != nil {
				s.marco("contexto-cancelado-na-leitura")
			} else if errors.Is(err, io.EOF) {
				s.marco("canal-fechou-antes-da-partida")
			} else {
				s.marco("quadro-ou-credencial-recusados")
			}
			return errAtorPrimeiroPaiQA
		}
		pid = peer
		if q.Acao == "emitir" || q.Acao == "recuperacao" {
			if intencao != "" || partiu || s.responderPreparo(ctx, canal, pid, q) != nil {
				return errAtorPrimeiroPaiQA
			}
			continue
		}
		if q.Acao == "observar" {
			s.marco("observacao-solicitada")
			if q != (quadroAtorPrimeiroPaiQA{Acao: "observar", Fase: q.Fase}) ||
				(!partiu && q.Fase != ObservarAppBase) || (partiu && q.Fase != ObservarAppAlvo) ||
				s.responderObservacao(ctx, canal, q.Fase) != nil {
				s.marco("observacao-recusada")
				return errAtorPrimeiroPaiQA
			}
			s.marco("observacao-enviada")
			continue
		}
		if !s.conferirVinculoAtor(ctx, q) {
			s.marco("vinculo-do-quadro-recusado")
			return errAtorPrimeiroPaiQA
		}
		switch q.Acao {
		case "conferir":
			if q != quadroConferenciaAtorQA(s.engine) {
				return errAtorPrimeiroPaiQA
			}
		case "fixar":
			s.marco("fixacao-solicitada")
			if intencao != "" || q.ModeloSHA256 != "" || !hashValido.MatchString(q.IntencaoSHA256) || !hashValido.MatchString(q.ReciboSHA256) ||
				s.fixar(ctx, pid, q.IntencaoSHA256, q.ReciboSHA256) != nil {
				s.marco("fixacao-recusada")
				return errAtorPrimeiroPaiQA
			}
			intencao, recibo = q.IntencaoSHA256, q.ReciboSHA256
			s.marco("fixacao-verificada")
		case "partir":
			s.marco("partida-solicitada")
			if partiu || intencao == "" || q.IntencaoSHA256 != intencao || q.ModeloSHA256 != s.modelo || q.ReciboSHA256 != "" ||
				s.conferirPartida(ctx, pid, intencao, recibo) != nil || ctx.Err() != nil {
				s.marco("partida-recusada")
				return errAtorPrimeiroPaiQA
			}
			partiu = true
			if err := s.partir(ctx); err != nil {
				s.marco("partida-sem-confirmacao")
				return errAtorPrimeiroPaiQA
			}
		default:
			return errAtorPrimeiroPaiQA
		}
		if !confirmarQuadroAtorQA(ctx, canal) {
			s.marco("ack-sem-confirmacao")
			return errAtorPrimeiroPaiQA
		}
	}
	return errAtorPrimeiroPaiQA
}
