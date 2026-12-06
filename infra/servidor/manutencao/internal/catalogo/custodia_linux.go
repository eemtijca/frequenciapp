// Mantém a trava e publica o catálogo em um processo custodiante separado.
package catalogo

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

const (
	versaoCustodia = 1
	limiteMensagem = 1 << 20
)

var (
	errCustodia = errors.New("custódia do catálogo recusada")
	hashValido  = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

// Pino é uma identidade física provisionada fora do pedido.
type Pino struct {
	Dispositivo uint64 `json:"dispositivo"`
	Inode       uint64 `json:"inode"`
}

// ConfiguracaoServidor é lida pelo processo custodiante, nunca pelo executor.
type ConfiguracaoServidor struct {
	Socket          string `json:"socket"`
	Catalogo        string `json:"catalogo"`
	Journal         string `json:"journal"`
	Trava           string `json:"trava"`
	UIDCliente      uint32 `json:"uidCliente"`
	GIDCliente      uint32 `json:"gidCliente"`
	UIDCustodiante  uint32 `json:"uidCustodiante"`
	GIDCustodiante  uint32 `json:"gidCustodiante"`
	PinoCatalogo    Pino   `json:"pinoCatalogo"`
	PinoJournal     Pino   `json:"pinoJournal"`
	PinoTrava       Pino   `json:"pinoTrava"`
	MinimoConjuntos int    `json:"minimoConjuntos"`
}

type pedido struct {
	Versao         int                     `json:"versao"`
	Acao           string                  `json:"acao"`
	IntencaoSHA256 string                  `json:"intencaoSha256,omitempty"`
	Catalogo       *rotina.CatalogoDropbox `json:"catalogo,omitempty"`
}

type resposta struct {
	Versao int    `json:"versao"`
	OK     bool   `json:"ok"`
	Digest string `json:"digest,omitempty"`
}

type Servidor struct {
	cfg      ConfiguracaoServidor
	catalogo *os.Root
	journal  *os.Root
	trava    *os.File
	listener *net.UnixListener
	mu       sync.Mutex
	ativo    bool
}

func identidade(st syscall.Stat_t) Pino { return Pino{uint64(st.Dev), st.Ino} }

func abrirRaiz(caminho string, pino Pino, compartilhado bool) (*os.Root, error) {
	if !filepath.IsAbs(caminho) || caminho == "/" || filepath.Clean(caminho) != caminho {
		return nil, errCustodia
	}
	r, err := os.OpenRoot(caminho)
	if err != nil {
		return nil, errCustodia
	}
	i, err := r.Stat(".")
	if err != nil {
		_ = r.Close()
		return nil, errCustodia
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok {
		_ = r.Close()
		return nil, errCustodia
	}
	modo := (i.Mode().Perm() == 0700 || i.Mode().Perm() == 0750) && st.Uid == uint32(os.Geteuid())
	if compartilhado {
		modo = i.Mode().Perm() == 0750 && (st.Uid == 0 || st.Uid == uint32(os.Geteuid()))
	}
	if !i.IsDir() || !modo || identidade(*st) != pino {
		_ = r.Close()
		return nil, errCustodia
	}
	return r, nil
}

// AbrirServidor fixa os descritores e pinos próprios do custodiante.
func AbrirServidor(cfg ConfiguracaoServidor) (*Servidor, error) {
	if cfg.UIDCustodiante == 0 || cfg.GIDCustodiante == 0 ||
		uint32(os.Geteuid()) != cfg.UIDCustodiante || uint32(os.Getegid()) != cfg.GIDCustodiante ||
		cfg.MinimoConjuntos < 30 || !filepath.IsAbs(cfg.Socket) || filepath.Clean(cfg.Socket) != cfg.Socket {
		return nil, errCustodia
	}
	cat, err := abrirRaiz(cfg.Catalogo, cfg.PinoCatalogo, false)
	if err != nil {
		return nil, err
	}
	j, err := abrirRaiz(cfg.Journal, cfg.PinoJournal, true)
	if err != nil {
		_ = cat.Close()
		return nil, err
	}
	f, err := os.OpenFile(cfg.Trava, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		_ = cat.Close()
		_ = j.Close()
		return nil, errCustodia
	}
	i, err := f.Stat()
	if err != nil {
		_ = f.Close()
		_ = cat.Close()
		_ = j.Close()
		return nil, errCustodia
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || !i.Mode().IsRegular() || (i.Mode().Perm() != 0600 && i.Mode().Perm() != 0640) || st.Nlink != 1 ||
		st.Uid != 0 && st.Uid != cfg.UIDCustodiante || identidade(*st) != cfg.PinoTrava {
		_ = f.Close()
		_ = cat.Close()
		_ = j.Close()
		return nil, errCustodia
	}
	return &Servidor{cfg: cfg, catalogo: cat, journal: j, trava: f}, nil
}

func (s *Servidor) Fechar() error {
	if s == nil {
		return nil
	}
	if s.listener != nil {
		_ = s.listener.Close()
	}
	var errs []error
	if s.trava != nil {
		errs = append(errs, s.trava.Close())
	}
	if s.catalogo != nil {
		errs = append(errs, s.catalogo.Close())
	}
	if s.journal != nil {
		errs = append(errs, s.journal.Close())
	}
	return errors.Join(errs...)
}

func (s *Servidor) Servir(ctx context.Context) error {
	if s == nil || ctx == nil {
		return errCustodia
	}
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: s.cfg.Socket, Net: "unix"})
	if err != nil {
		return errCustodia
	}
	s.listener = l
	if err := os.Chmod(s.cfg.Socket, 0660); err != nil {
		_ = l.Close()
		return errCustodia
	}
	parar := context.AfterFunc(ctx, func() { _ = l.Close() })
	defer parar()
	for {
		c, err := l.AcceptUnix()
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return errCustodia
		}
		go s.atender(ctx, c)
	}
}

func (s *Servidor) atender(ctx context.Context, c *net.UnixConn) {
	defer c.Close()
	s.mu.Lock()
	if s.ativo {
		s.mu.Unlock()
		return
	}
	s.ativo = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.ativo = false
		s.mu.Unlock()
	}()
	if !peerEsperado(c, s.cfg.UIDCliente, s.cfg.GIDCliente) {
		return
	}
	_ = c.SetDeadline(time.Now().Add(5 * time.Minute))
	sessao := &sessaoServidor{c: c}
	defer sessao.liberar()
	for {
		var p pedido
		if err := lerMensagem(c, &p); err != nil || p.Versao != versaoCustodia {
			return
		}
		r, err := sessao.executar(s, ctx, p)
		if err != nil {
			r = resposta{Versao: versaoCustodia}
		}
		if escreverMensagem(c, r) != nil {
			return
		}
		if p.Acao == "liberar" {
			return
		}
	}
}

type sessaoServidor struct {
	c         *net.UnixConn
	trava     *os.File
	publicado bool
}

func (s *sessaoServidor) executar(srv *Servidor, ctx context.Context, p pedido) (resposta, error) {
	switch p.Acao {
	case "adquirir":
		if s.trava != nil || !srv.travaVigente() {
			return resposta{}, errCustodia
		}
		if err := syscall.Flock(int(srv.trava.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
			return resposta{}, errCustodia
		}
		s.trava = srv.trava
		return resposta{Versao: versaoCustodia, OK: true}, nil
	case "conferir":
		if s.trava == nil || !srv.travaVigente() || !travaMantida(s.trava) {
			return resposta{}, errCustodia
		}
		return resposta{Versao: versaoCustodia, OK: true}, nil
	case "publicar":
		if s.trava == nil || s.publicado || !srv.travaVigente() || !travaMantida(s.trava) || p.Catalogo == nil ||
			!hashValido.MatchString(p.IntencaoSHA256) || !p.Catalogo.Manifesto.Valido() ||
			!baseValida.MatchString(p.Catalogo.Conjunto.Base) || p.Catalogo.Conjunto.Base != p.Catalogo.Manifesto.Base ||
			p.Catalogo.Conjunto.ReciboSHA256 != p.Catalogo.Manifesto.Membros[len(p.Catalogo.Manifesto.Membros)-1].SHA256 ||
			srv.cfg.MinimoConjuntos < 30 {
			return resposta{}, errCustodia
		}
		plano, err := srv.planoPendente(p.IntencaoSHA256)
		if err != nil {
			return resposta{}, errCustodia
		}
		_ = plano
		b, err := registroCatalogo(p.IntencaoSHA256, *p.Catalogo)
		if err != nil || publicarIntegral(srv.catalogo, p.Catalogo.Conjunto.Base, b) != nil {
			return resposta{}, errCustodia
		}
		s.publicado = true
		return resposta{Versao: versaoCustodia, OK: true, Digest: fmt.Sprintf("%x", sha256.Sum256(b))}, nil
	case "liberar":
		s.liberar()
		return resposta{Versao: versaoCustodia, OK: true}, nil
	default:
		return resposta{}, errCustodia
	}
}

func (s *Servidor) travaVigente() bool {
	i, err := os.Lstat(s.cfg.Trava)
	if err != nil {
		return false
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	f, err := s.trava.Stat()
	if err != nil || !ok || !os.SameFile(i, f) || !i.Mode().IsRegular() ||
		(i.Mode().Perm() != 0600 && i.Mode().Perm() != 0640) || st.Nlink != 1 || identidade(*st) != s.cfg.PinoTrava {
		return false
	}
	return true
}

func (s *sessaoServidor) liberar() {
	if s == nil || s.trava == nil {
		return
	}
	_ = syscall.Flock(int(s.trava.Fd()), syscall.LOCK_UN)
	s.trava = nil
}

func (s *Servidor) planoPendente(intencaoSHA256 string) (string, error) {
	ids, err := s.journal.Open(".")
	if err != nil {
		return "", errCustodia
	}
	defer ids.Close()
	// A enumeração usa o journal provisionado; somente um slot pendente é
	// aceito. O hash exato da intenção e a ausência de desfecho são a prova
	// local do custodiante, não campos do pedido.
	entradas, err := ids.ReadDir(-1)
	if err != nil {
		return "", errCustodia
	}
	for _, entrada := range entradas {
		if !entrada.IsDir() {
			continue
		}
		dir, err := s.journal.OpenRoot(entrada.Name())
		if err != nil {
			continue
		}
		b, err := lerRegular(dir, "intencao.json")
		if err != nil {
			_ = dir.Close()
			continue
		}
		var i struct {
			Pedido struct {
				Acao        string `json:"acao"`
				PlanoSHA256 string `json:"planoSha256"`
			} `json:"pedido"`
		}
		soma := sha256.Sum256(b)
		if json.Unmarshal(b, &i) != nil || fmt.Sprintf("%x", soma) != intencaoSHA256 ||
			i.Pedido.Acao != "backup-banco" || !hashValido.MatchString(i.Pedido.PlanoSHA256) {
			_ = dir.Close()
			return "", errCustodia
		}
		if _, err := dir.Stat("desfecho.json"); err == nil {
			_ = dir.Close()
			return "", errCustodia
		}
		_ = dir.Close()
		return i.Pedido.PlanoSHA256, nil
	}
	return "", errCustodia
}

func lerRegular(raiz *os.Root, nome string) ([]byte, error) {
	f, err := raiz.OpenFile(nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil {
		return nil, errCustodia
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || st.Nlink != 1 ||
		(st.Uid != 0 && st.Uid != uint32(os.Geteuid())) || i.Size() < 1 || i.Size() > limiteMensagem {
		return nil, errCustodia
	}
	b, err := io.ReadAll(io.LimitReader(f, limiteMensagem+1))
	if err != nil || int64(len(b)) != i.Size() {
		return nil, errCustodia
	}
	return b, nil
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
		return errCustodia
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
		return errCustodia
	}
	b := make([]byte, n)
	if _, err := io.ReadFull(r, b); err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

// Cliente implementa a trava externa e o custodiante do catálogo no executor.
type Cliente struct {
	mu      sync.Mutex
	conn    *net.UnixConn
	fechado bool
}

func AbrirCliente(socket string, uid, gid uint32) (*Cliente, error) {
	if !filepath.IsAbs(socket) || filepath.Clean(socket) != socket || uid == 0 || gid == 0 {
		return nil, errCustodia
	}
	var c *net.UnixConn
	var err error
	for tentativa := 0; tentativa < 20; tentativa++ {
		c, err = net.DialUnix("unix", nil, &net.UnixAddr{Name: socket, Net: "unix"})
		if err == nil {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if err != nil || !peerEsperado(c, uid, gid) {
		if c != nil {
			_ = c.Close()
		}
		return nil, errCustodia
	}
	return &Cliente{conn: c}, nil
}

func (c *Cliente) pedir(ctx context.Context, p pedido) (resposta, error) {
	if c == nil || c.conn == nil || ctx == nil || ctx.Err() != nil {
		return resposta{}, errCustodia
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.fechado {
		return resposta{}, errCustodia
	}
	deadline, ok := ctx.Deadline()
	if !ok {
		deadline = time.Now().Add(5 * time.Minute)
	}
	if err := c.conn.SetDeadline(deadline); err != nil {
		return resposta{}, errCustodia
	}
	p.Versao = versaoCustodia
	if err := escreverMensagem(c.conn, p); err != nil {
		return resposta{}, errCustodia
	}
	var r resposta
	if err := lerMensagem(c.conn, &r); err != nil || r.Versao != versaoCustodia || !r.OK {
		return resposta{}, errCustodia
	}
	return r, nil
}

// Adquirir é a trava externa do motor. A conexão permanece aberta até Close.
func (c *Cliente) Adquirir(ctx context.Context) (io.Closer, error) {
	if _, err := c.pedir(ctx, pedido{Acao: "adquirir"}); err != nil {
		return nil, errCustodia
	}
	return c, nil
}

func (c *Cliente) Conferir(ctx context.Context) error {
	if _, err := c.pedir(ctx, pedido{Acao: "conferir"}); err != nil {
		return errCustodia
	}
	return nil
}

func (c *Cliente) PublicarIntegral(ctx context.Context, _ rotina.Adocao, cat rotina.CatalogoDropbox, intencaoSHA256 string) (string, error) {
	r, err := c.pedir(ctx, pedido{Acao: "publicar", IntencaoSHA256: intencaoSHA256, Catalogo: &cat})
	if err != nil || !hashValido.MatchString(r.Digest) {
		return "", errCustodia
	}
	return r.Digest, nil
}

func (c *Cliente) Close() error {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.fechado {
		return nil
	}
	c.fechado = true
	if c.conn != nil {
		_ = c.conn.SetDeadline(time.Now().Add(time.Second))
		_ = escreverMensagem(c.conn, pedido{Versao: versaoCustodia, Acao: "liberar"})
		var r resposta
		_ = lerMensagem(c.conn, &r)
		return c.conn.Close()
	}
	return nil
}
