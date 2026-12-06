// Cliente do escritor restrito do journal e validação canônica dos registros.
package execucao

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net"
	"path/filepath"
	"sync"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/journalrpc"
)

// EscritorJournal publica exatamente a intenção preparada e o desfecho
// observado. O executor não escreve diretamente na raiz do journal.
type EscritorJournal interface {
	PublicarIntencao(context.Context, string, []byte) error
	PublicarDesfecho(context.Context, Tentativa, []byte) error
	Close() error
}

type escritorRPC struct {
	mu     sync.Mutex
	conn   *net.UnixConn
	public ed25519.PublicKey
}

func AbrirEscritorJournal(socket string, publica ed25519.PublicKey, uid, gid uint32) (EscritorJournal, error) {
	if !filepath.IsAbs(socket) || filepath.Clean(socket) != socket || uid == 0 || gid == 0 ||
		len(publica) != ed25519.PublicKeySize {
		return nil, ErrConfiguracao
	}
	c, err := net.DialUnix("unix", nil, &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		return nil, ErrConfiguracao
	}
	e := &escritorRPC{conn: c, public: publica}
	var desafio [32]byte
	if _, err := rand.Read(desafio[:]); err != nil {
		_ = c.Close()
		return nil, ErrConfiguracao
	}
	if err := journalrpc.Escrever(c, journalrpc.Pedido{Versao: journalrpc.Versao, Desafio: desafio[:]}); err != nil {
		_ = c.Close()
		return nil, ErrConfiguracao
	}
	var r journalrpc.Resposta
	if err := journalrpc.Ler(c, &r); err != nil || r.Versao != journalrpc.Versao || !r.OK ||
		!ed25519.Verify(publica, mensagemJournal(desafio[:]), r.Assinatura) {
		_ = c.Close()
		return nil, ErrConfiguracao
	}
	return e, nil
}

func mensagemJournal(desafio []byte) []byte {
	return append([]byte("frequenciapp/journal/v1\x00"), desafio...)
}

func (e *escritorRPC) pedir(ctx context.Context, p journalrpc.Pedido, digest string) error {
	if e == nil || e.conn == nil || ctx == nil || ctx.Err() != nil {
		return ErrJournal
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	deadline, ok := ctx.Deadline()
	if !ok {
		deadline = time.Now().Add(2 * time.Minute)
	}
	_ = e.conn.SetDeadline(deadline)
	if err := journalrpc.Escrever(e.conn, p); err != nil {
		return ErrJournal
	}
	var r journalrpc.Resposta
	if err := journalrpc.Ler(e.conn, &r); err != nil || r.Versao != journalrpc.Versao || !r.OK || r.Digest != digest {
		return ErrJournal
	}
	return nil
}

func (e *escritorRPC) PublicarIntencao(ctx context.Context, id string, b []byte) error {
	if !operacaoValida.MatchString(id) {
		return ErrJournal
	}
	return e.pedir(ctx, journalrpc.Pedido{Versao: journalrpc.Versao, Acao: "intencao", Operacao: id, Dados: b}, digest(b))
}

func (e *escritorRPC) PublicarDesfecho(ctx context.Context, t Tentativa, b []byte) error {
	if !operacaoValida.MatchString(t.Operacao) {
		return ErrJournal
	}
	return e.pedir(ctx, journalrpc.Pedido{Versao: journalrpc.Versao, Acao: "desfecho", Operacao: t.Operacao, Dados: b}, digest(b))
}

func (e *escritorRPC) Close() error {
	if e == nil || e.conn == nil {
		return nil
	}
	return e.conn.Close()
}

// ValidarIntencaoExata aceita somente o formato canônico já produzido pelo
// motor, sem campos extras, e liga a tentativa ao alvo fixado.
func ValidarIntencaoExata(b []byte, alvo string) (Tentativa, error) {
	var i intencao
	if json.Unmarshal(b, &i) != nil {
		return Tentativa{}, ErrJournal
	}
	canonico, err := codificar(i)
	if err != nil || !bytes.Equal(b, canonico) || i.Versao != versaoJournal || i.Alvo != alvo ||
		!operacaoValida.MatchString(i.Operacao) || !i.Pedido.valido() || i.Em.IsZero() {
		return Tentativa{}, ErrJournal
	}
	if i.Qualificacao != nil && !i.Qualificacao.valido() {
		return Tentativa{}, ErrJournal
	}
	return tentativa(i, b), nil
}

// ValidarConclusaoExata confere o desfecho contra a intenção já validada.
func ValidarConclusaoExata(t Tentativa, b []byte) (Evidencia, error) {
	var c conclusao
	if json.Unmarshal(b, &c) != nil {
		return Evidencia{}, ErrJournal
	}
	canonico, err := codificar(c)
	if err != nil || !bytes.Equal(b, canonico) || c.Versao != versaoJournal ||
		c.Em.IsZero() || !c.Evidencia.confirma(t) {
		return Evidencia{}, ErrJournal
	}
	return c.Evidencia, nil
}

// DigestPublicado permite ao chamador conferir o retorno do escritor.
// OperacaoValida informa se o identificador é o UUID v4 canônico do journal.
func OperacaoValida(s string) bool { return operacaoValida.MatchString(s) }

func DigestPublicado(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}
