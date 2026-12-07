// Guardião separado da trava operacional. Só ele e o FileDescriptorStore do
// gerenciador mantêm o flock durante uma tentativa.
package guardiao

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/sdnotify"
)

const (
	versaoGuardiao = 1
	limiteMensagem = 4096
)

var (
	ErrGuardiao = errors.New("guardião da trava recusou")
	chaveHex    = func(b []byte) string { return hex.EncodeToString(b) }
)

type Pino struct {
	Dispositivo uint64 `json:"dispositivo"`
	Inode       uint64 `json:"inode"`
}

func (p Pino) valido() bool { return p.Inode != 0 }

type Configuracao struct {
	Socket       string `json:"socket"`
	Trava        string `json:"trava"`
	Estado       string `json:"estado"`
	Pino         Pino   `json:"pino"`
	UIDProprio   uint32 `json:"uidProprio"`
	GIDProprio   uint32 `json:"gidProprio"`
	UIDCliente   uint32 `json:"uidCliente"`
	GIDCliente   uint32 `json:"gidCliente"`
	UIDLancador  uint32 `json:"uidLancador,omitempty"`
	GIDLancador  uint32 `json:"gidLancador,omitempty"`
	ChavePrivada string `json:"chavePrivada"`
	Unidade      string `json:"unidade"`
	Autorizacao  string `json:"autorizacao"`
	Sessao       string `json:"sessao"`
	Preparacao   string `json:"preparacao"`
	UIDDonoTrava uint32 `json:"uidDonoTrava"`
	GIDDonoTrava uint32 `json:"gidDonoTrava"`
	ModoTrava    uint32 `json:"modoTrava"`
}

type Servidor struct {
	cfg         Configuracao
	chave       ed25519.PrivateKey
	trava       *os.File
	listener    *net.UnixListener
	notificador *sdnotify.Notificador

	mu                sync.Mutex
	perda             bool
	preparacao        bool
	nonce             string
	autorizacaoSHA256 string
}

type pedido struct {
	Versao  int    `json:"versao"`
	Acao    string `json:"acao"`
	Desafio []byte `json:"desafio,omitempty"`
	Dados   []byte `json:"dados,omitempty"`
}

type resposta struct {
	Versao     int    `json:"versao"`
	OK         bool   `json:"ok"`
	Assinatura []byte `json:"assinatura,omitempty"`
	Perda      bool   `json:"perda,omitempty"`
	Pino       Pino   `json:"pino,omitempty"`
}

func identidade(st syscall.Stat_t) Pino { return Pino{uint64(st.Dev), st.Ino} }

func caminhoAbsoluto(caminho string) bool {
	return filepath.IsAbs(caminho) && caminho != "/" && filepath.Clean(caminho) == caminho
}

func carregarChave(caminho string, uid uint32) (ed25519.PrivateKey, error) {
	if !caminhoAbsoluto(caminho) {
		return nil, ErrGuardiao
	}
	f, err := os.OpenFile(caminho, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, ErrGuardiao
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil {
		return nil, ErrGuardiao
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || st.Nlink != 1 ||
		(st.Uid != 0 && st.Uid != uid) || i.Size() != ed25519.PrivateKeySize {
		return nil, ErrGuardiao
	}
	b := make([]byte, ed25519.PrivateKeySize)
	if _, err := io.ReadFull(f, b); err != nil {
		return nil, ErrGuardiao
	}
	return ed25519.PrivateKey(b), nil
}

func validarTrava(f *os.File, cfg Configuracao) bool {
	if f == nil {
		return false
	}
	i, err := f.Stat()
	if err != nil {
		return false
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || !i.Mode().IsRegular() || st.Nlink != 1 || identidade(*st) != cfg.Pino {
		return false
	}
	if cfg.ModoTrava != 0 && uint32(i.Mode().Perm()) != cfg.ModoTrava&0777 {
		return false
	}
	if cfg.UIDDonoTrava != 0 && st.Uid != cfg.UIDDonoTrava {
		return false
	}
	// O dono provisionado pode ser root ou o próprio guardião; nunca outro UID.
	if st.Uid != 0 && st.Uid != cfg.UIDProprio {
		return false
	}
	return true
}

func travaMantida(f *os.File) bool {
	if f == nil {
		return false
	}
	i, err := f.Stat()
	if err != nil {
		return false
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok {
		return false
	}
	b, err := os.ReadFile(fmt.Sprintf("/proc/self/fdinfo/%d", f.Fd()))
	if err != nil || len(b) > 4096 {
		return false
	}
	for _, linha := range strings.Split(string(b), "\n") {
		campos := strings.Fields(linha)
		if len(campos) == 9 && campos[0] == "lock:" && campos[2] == "FLOCK" &&
			campos[3] == "ADVISORY" && campos[4] == "WRITE" &&
			campos[6] == fmt.Sprintf("%02x:%02x:%d", major(st.Dev), minor(st.Dev), st.Ino) {
			return true
		}
	}
	return false
}

func major(d uint64) uint64 { return (d>>8)&0xfff | (d >> 32 &^ 0xfff) }
func minor(d uint64) uint64 { return d&0xff | (d >> 12 &^ 0xff) }

// AbrirServidor fixa a chave, o listener e o descritor herdado da trava.
func AbrirServidor(cfg Configuracao, travaHerdada *os.File, listener *net.UnixListener) (*Servidor, error) {
	if !cfg.Pino.valido() || cfg.UIDProprio == 0 || cfg.GIDProprio == 0 ||
		uint32(os.Geteuid()) != cfg.UIDProprio || uint32(os.Getegid()) != cfg.GIDProprio ||
		!caminhoAbsoluto(cfg.Socket) || !caminhoAbsoluto(cfg.Trava) || !caminhoAbsoluto(cfg.Estado) ||
		listener == nil {
		return nil, ErrGuardiao
	}
	chave, err := carregarChave(cfg.ChavePrivada, cfg.UIDProprio)
	if err != nil {
		return nil, err
	}
	if cfg.Unidade != "" && !validarUnidade(cfg.Unidade) {
		return nil, ErrGuardiao
	}
	s := &Servidor{cfg: cfg, chave: chave, listener: listener}
	perda, err := estadoContinuidadePerdida(cfg.Estado)
	if err != nil {
		return nil, err
	}
	if perda {
		s.perda = true
		s.trava = travaHerdada
		return s, nil
	}
	if cfg.Sessao != "" || cfg.Preparacao != "" || cfg.Autorizacao != "" {
		if !caminhoAbsoluto(cfg.Sessao) || !caminhoAbsoluto(cfg.Preparacao) || !caminhoAbsoluto(cfg.Autorizacao) {
			return nil, ErrGuardiao
		}
		sessao, prep, erro := lerEstadoAquisicao(cfg.Sessao, cfg.Preparacao, cfg.Unidade, cfg.Pino)
		if erro != nil {
			return nil, erro
		}
		switch {
		case sessao && travaHerdada != nil:
			s.trava = travaHerdada
			if !validarTrava(s.trava, cfg) || !travaMantida(s.trava) {
				s.perda = true
				_ = s.registrarPerda()
			}
			return s, nil
		case sessao || prep:
			s.perda = true
			s.trava = travaHerdada
			_ = s.registrarPerda()
			return s, nil
		case travaHerdada != nil:
			s.perda = true
			s.trava = travaHerdada
			_ = s.registrarPerda()
			return s, nil
		}
		autorizacao, erro := lerAutorizacao(cfg.Autorizacao)
		if erro != nil {
			return nil, erro
		}
		s.nonce, erro = novoNonce()
		if erro != nil {
			return nil, ErrGuardiao
		}
		s.autorizacaoSHA256 = hashTexto(autorizacao)
		if err := gravarRegistro(cfg.Preparacao, registroAquisicao{
			Versao: versaoGuardiao, Tipo: "preparacao", Unidade: cfg.Unidade, Pino: cfg.Pino,
			Nonce: s.nonce, AutorizacaoSHA256: s.autorizacaoSHA256, Em: time.Now().UTC(),
		}); err != nil {
			return nil, ErrGuardiao
		}
		s.preparacao = true
	}
	if travaHerdada != nil {
		s.trava = travaHerdada
		if !validarTrava(s.trava, cfg) || !travaMantida(s.trava) {
			s.perda = true
			_ = s.registrarPerda()
			// Continua apenas para diagnóstico; nunca emite READY operacional.
		}
	} else {
		f, err := os.OpenFile(cfg.Trava, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
		if err != nil {
			return nil, ErrGuardiao
		}
		if !validarTrava(f, cfg) {
			_ = f.Close()
			return nil, ErrGuardiao
		}
		if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
			_ = f.Close()
			return nil, ErrGuardiao
		}
		s.trava = f
	}
	return s, nil
}

// DefinirNotificador fixa o endereço capturado antes de os.Clearenv.
func (s *Servidor) DefinirNotificador(n *sdnotify.Notificador) {
	if s != nil {
		s.notificador = n
	}
}

// ArmazenarNoGerente guarda uma cópia do descritor no systemd. Só deve ser
// chamado quando a aquisição foi feita por este processo.
func (s *Servidor) ArmazenarNoGerente() error {
	if s == nil || s.trava == nil || s.perda {
		return ErrGuardiao
	}
	if err := sdArmazenar(s.notificador, s.trava.Fd(), "trava", "trava retida"); err != nil {
		return ErrGuardiao
	}
	if err := s.provarRetencao(); err != nil {
		return ErrGuardiao
	}
	return s.estabelecerSessao()
}

func validarUnidade(unidade string) bool {
	if unidade == "" || !strings.HasSuffix(unidade, ".service") || strings.ContainsAny(unidade, "/\x00") {
		return false
	}
	b, err := os.ReadFile("/proc/self/cgroup")
	if err != nil || len(b) > 4096 {
		return false
	}
	for _, linha := range strings.Split(string(b), "\n") {
		if !strings.HasPrefix(linha, "0::") {
			continue
		}
		caminho := strings.TrimPrefix(linha, "0::")
		return caminho == "/"+unidade || strings.HasSuffix(caminho, "/"+unidade)
	}
	return false
}

func estadoContinuidadePerdida(caminho string) (bool, error) {
	f, err := os.OpenFile(caminho, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, ErrGuardiao
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil {
		return false, ErrGuardiao
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || st.Nlink != 1 ||
		(st.Uid != 0 && st.Uid != uint32(os.Geteuid())) || i.Size() < 1 || i.Size() > limiteMensagem {
		return false, ErrGuardiao
	}
	b := make([]byte, i.Size())
	if _, err := io.ReadFull(f, b); err != nil {
		return false, ErrGuardiao
	}
	var estado struct {
		Versao int    `json:"versao"`
		Estado string `json:"estado"`
	}
	if json.Unmarshal(b, &estado) != nil || estado.Versao != versaoGuardiao || estado.Estado != "continuidade-perdida" {
		return false, ErrGuardiao
	}
	return true, nil
}

func (s *Servidor) PerdaContinuidade() bool {
	if s == nil {
		return true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.perda
}

func (s *Servidor) Pronto() error {
	if s == nil || s.listener == nil || s.perda || s.preparacao {
		return ErrGuardiao
	}
	if !validarTrava(s.trava, s.cfg) || !travaMantida(s.trava) {
		s.marcarPerda()
		return ErrGuardiao
	}
	if s.cfg.Unidade != "" {
		if err := s.provarRetencao(); err != nil {
			return ErrGuardiao
		}
	}
	return sdReady(s.notificador)
}

func (s *Servidor) marcarPerda() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.perda {
		return
	}
	s.perda = true
	_ = s.registrarPerda()
}

func (s *Servidor) registrarPerda() error {
	b, err := json.Marshal(struct {
		Versao int    `json:"versao"`
		Estado string `json:"estado"`
		Em     string `json:"em"`
	}{versaoGuardiao, "continuidade-perdida", time.Now().UTC().Format(time.RFC3339Nano)})
	if err != nil {
		return ErrGuardiao
	}
	b = append(b, '\n')
	dir := filepath.Dir(s.cfg.Estado)
	if !caminhoAbsoluto(dir) {
		return ErrGuardiao
	}
	temporario := s.cfg.Estado + ".tmp"
	_ = os.Remove(temporario)
	f, err := os.OpenFile(temporario, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return ErrGuardiao
	}
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	err = errors.Join(err, f.Close())
	if err == nil {
		err = os.Rename(temporario, s.cfg.Estado)
	}
	if err != nil {
		_ = os.Remove(temporario)
		return ErrGuardiao
	}
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}

func (s *Servidor) Fechar() error {
	if s == nil {
		return nil
	}
	if s.listener != nil {
		_ = s.listener.Close()
	}
	if s.trava != nil {
		return s.trava.Close()
	}
	return nil
}

func (s *Servidor) Servir(ctx context.Context) error {
	if s == nil || ctx == nil {
		return ErrGuardiao
	}
	parar := context.AfterFunc(ctx, func() { _ = s.listener.Close() })
	defer parar()
	for {
		c, err := s.listener.AcceptUnix()
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return ErrGuardiao
		}
		go s.atender(ctx, c)
	}
}

func (s *Servidor) atender(ctx context.Context, c *net.UnixConn) {
	defer c.Close()
	if !peerEsperado(c, s.cfg.UIDCliente, s.cfg.GIDCliente) &&
		!(s.cfg.UIDLancador != 0 && peerEsperado(c, s.cfg.UIDLancador, s.cfg.GIDLancador)) {
		return
	}
	_ = c.SetDeadline(time.Now().Add(2 * time.Minute))
	var p pedido
	if err := lerMensagem(c, &p); err != nil || p.Versao != versaoGuardiao || len(p.Desafio) != 32 {
		return
	}
	assinatura := ed25519.Sign(s.chave, mensagemDesafio(p.Desafio))
	if escreverMensagem(c, resposta{Versao: versaoGuardiao, OK: true, Assinatura: assinatura}) != nil {
		return
	}
	for {
		var q pedido
		if err := lerMensagem(c, &q); err != nil || q.Versao != versaoGuardiao {
			return
		}
		if s.operacional() {
			if q.Acao != "conferir" && q.Acao != "diagnostico" && q.Acao != "atestar" {
				return
			}
		} else if q.Acao != "diagnostico" {
			return
		}
		r := resposta{Versao: versaoGuardiao, OK: true, Perda: !s.operacional()}
		if !r.Perda {
			r.Pino = s.cfg.Pino
			if q.Acao == "atestar" {
				if len(q.Dados) == 0 || len(q.Dados) > 64<<10 {
					return
				}
				r.Assinatura = ed25519.Sign(s.chave, mensagemAtestado(q.Dados))
			}
		}
		if escreverMensagem(c, r) != nil {
			return
		}
	}
}

func (s *Servidor) operacional() bool {
	if s == nil {
		return false
	}
	if s.perda || s.preparacao {
		return false
	}
	if s.trava == nil {
		s.marcarPerda()
		return false
	}
	if !validarTrava(s.trava, s.cfg) || !travaMantida(s.trava) {
		s.marcarPerda()
		return false
	}
	return true
}

// MensagemAtestado devolve o domínio assinado pelo guardião.
func MensagemAtestado(dados []byte) []byte { return mensagemAtestado(dados) }

func mensagemAtestado(dados []byte) []byte {
	return append([]byte("frequenciapp/guardiao/atestado/v1\x00"), dados...)
}

func mensagemDesafio(desafio []byte) []byte {
	return append([]byte("frequenciapp/guardiao/v1\x00"), desafio...)
}

func peerEsperado(c *net.UnixConn, uid, gid uint32) bool {
	raw, err := c.SyscallConn()
	if err != nil {
		return false
	}
	var cred *syscall.Ucred
	var e error
	if raw.Control(func(fd uintptr) {
		cred, e = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	}) != nil || e != nil || cred == nil {
		return false
	}
	return cred.Uid == uid && cred.Gid == gid
}

func escreverMensagem(w io.Writer, v any) error {
	b, err := json.Marshal(v)
	if err != nil || len(b) == 0 || len(b) > limiteMensagem {
		return ErrGuardiao
	}
	var h [4]byte
	binary.BigEndian.PutUint32(h[:], uint32(len(b)))
	if _, err := w.Write(h[:]); err != nil {
		return err
	}
	_, err = w.Write(b)
	return err
}

func lerMensagem(r io.Reader, v any) error {
	var h [4]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return err
	}
	n := binary.BigEndian.Uint32(h[:])
	if n == 0 || n > limiteMensagem {
		return ErrGuardiao
	}
	b := make([]byte, n)
	if _, err := io.ReadFull(r, b); err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

// Cliente consulta o guardião por canal autenticado, sem receber o flock.
type Cliente struct {
	conn      *net.UnixConn
	publica   ed25519.PublicKey
	challenge [32]byte
	mu        sync.Mutex
}

func AbrirCliente(socket string, uid, gid uint32, publica ed25519.PublicKey) (*Cliente, error) {
	if !caminhoAbsoluto(socket) || len(publica) != ed25519.PublicKeySize {
		return nil, ErrGuardiao
	}
	c, err := net.DialUnix("unix", nil, &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		return nil, ErrGuardiao
	}
	cliente := &Cliente{conn: c, publica: publica}
	if _, err := rand.Read(cliente.challenge[:]); err != nil {
		_ = c.Close()
		return nil, ErrGuardiao
	}
	if err := escreverMensagem(c, pedido{Versao: versaoGuardiao, Desafio: cliente.challenge[:]}); err != nil {
		_ = c.Close()
		return nil, ErrGuardiao
	}
	var r resposta
	if err := lerMensagem(c, &r); err != nil || r.Versao != versaoGuardiao || !r.OK ||
		!ed25519.Verify(publica, mensagemDesafio(cliente.challenge[:]), r.Assinatura) {
		_ = c.Close()
		return nil, ErrGuardiao
	}
	return cliente, nil
}

func (c *Cliente) pedir(ctx context.Context, p pedido) (resposta, error) {
	if c == nil || c.conn == nil || ctx == nil || ctx.Err() != nil {
		return resposta{}, ErrGuardiao
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	deadline, ok := ctx.Deadline()
	if !ok {
		deadline = time.Now().Add(30 * time.Second)
	}
	_ = c.conn.SetDeadline(deadline)
	p.Versao = versaoGuardiao
	if err := escreverMensagem(c.conn, p); err != nil {
		return resposta{}, ErrGuardiao
	}
	var r resposta
	if err := lerMensagem(c.conn, &r); err != nil || r.Versao != versaoGuardiao || !r.OK {
		return resposta{}, ErrGuardiao
	}
	return r, nil
}

// Conferir falha se a trava não está mais retida ou o guardião perdeu a
// continuidade. Não fixa o pino; use ConferirCom quando ele for conhecido.
func (c *Cliente) Conferir(ctx context.Context) error {
	r, err := c.pedir(ctx, pedido{Acao: "conferir"})
	if err != nil || r.Perda {
		return ErrGuardiao
	}
	return nil
}

// ConferirCom exige que o guardião autenticado confirme o mesmo pino.
func (c *Cliente) ConferirCom(ctx context.Context, esperado Pino) error {
	if !esperado.valido() {
		return ErrGuardiao
	}
	r, err := c.pedir(ctx, pedido{Acao: "conferir"})
	if err != nil || r.Perda || r.Pino != esperado {
		return ErrGuardiao
	}
	return nil
}

// Atestar obtém uma assinatura do guardião operacional sobre dados exatos.
func (c *Cliente) Atestar(ctx context.Context, dados []byte) ([]byte, error) {
	if len(dados) == 0 || len(dados) > 64<<10 {
		return nil, ErrGuardiao
	}
	r, err := c.pedir(ctx, pedido{Acao: "atestar", Dados: dados})
	if err != nil || r.Perda || len(r.Assinatura) != ed25519.SignatureSize ||
		!ed25519.Verify(c.publica, mensagemAtestado(dados), r.Assinatura) {
		return nil, ErrGuardiao
	}
	return r.Assinatura, nil
}

func (c *Cliente) Diagnostico(ctx context.Context) (bool, error) {
	r, err := c.pedir(ctx, pedido{Acao: "diagnostico"})
	if err != nil {
		return false, ErrGuardiao
	}
	return r.Perda, nil
}

func (c *Cliente) Close() error {
	if c == nil || c.conn == nil {
		return nil
	}
	return c.conn.Close()
}

// ChavePublica devolve a chave pública correspondente a uma chave privada
// ed25519, para fixação na composição.
func ChavePublica(privada ed25519.PrivateKey) ed25519.PublicKey {
	if len(privada) != ed25519.PrivateKeySize {
		return nil
	}
	pub, ok := privada.Public().(ed25519.PublicKey)
	if !ok {
		return nil
	}
	return pub
}

// HashChave devolve a impressão usada nos pinos de configuração.
func HashChave(publica ed25519.PublicKey) string {
	s := sha256.Sum256(publica)
	return chaveHex(s[:])
}
