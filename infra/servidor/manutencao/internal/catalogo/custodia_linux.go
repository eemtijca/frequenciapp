// Mantém a trava e publica o catálogo em um processo custodiante separado.
package catalogo

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/guardiao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/sdnotify"
)

const (
	versaoCustodia = 1
	limiteMensagem = 1 << 20
)

var (
	errCustodia            = errors.New("custódia do catálogo recusada")
	hashValido             = regexp.MustCompile(`^[a-f0-9]{64}$`)
	operacaoValidaCatalogo = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
)

// Pino é uma identidade física provisionada fora do pedido.
type Pino = guardiao.Pino

// ConfiguracaoServidor é lida pelo processo custodiante, nunca pelo executor.
type ConfiguracaoServidor struct {
	Socket          string `json:"socket"`
	Catalogo        string `json:"catalogo"`
	Journal         string `json:"journal"`
	UIDCliente      uint32 `json:"uidCliente"`
	GIDCliente      uint32 `json:"gidCliente"`
	UIDCustodiante  uint32 `json:"uidCustodiante"`
	GIDCustodiante  uint32 `json:"gidCustodiante"`
	PinoCatalogo    Pino   `json:"pinoCatalogo"`
	PinoJournal     Pino   `json:"pinoJournal"`
	PinoTrava       Pino   `json:"pinoTrava"`
	Guardiao        string `json:"guardiao"`
	ChaveGuardiao   string `json:"chaveGuardiao"`
	ChavePrivada    string `json:"chavePrivada"`
	PlanoSHA256     string `json:"planoSha256,omitempty"`
	Destino         string `json:"destino"`
	MinimoConjuntos int    `json:"minimoConjuntos"`
}

type pedido struct {
	Versao         int                     `json:"versao"`
	Acao           string                  `json:"acao"`
	Trava          Pino                    `json:"trava"`
	Desafio        []byte                  `json:"desafio,omitempty"`
	IntencaoSHA256 string                  `json:"intencaoSha256,omitempty"`
	PlanoSHA256    string                  `json:"planoSha256,omitempty"`
	Destino        string                  `json:"destino,omitempty"`
	Catalogo       *rotina.CatalogoDropbox `json:"catalogo,omitempty"`
}

type resposta struct {
	Versao     int    `json:"versao"`
	OK         bool   `json:"ok"`
	Digest     string `json:"digest,omitempty"`
	Assinatura []byte `json:"assinatura,omitempty"`
}

type Servidor struct {
	cfg         ConfiguracaoServidor
	catalogo    *os.Root
	journal     *os.Root
	guarda      *guardiao.Cliente
	chave       ed25519.PrivateKey
	notificador *sdnotify.Notificador
	listener    *net.UnixListener
	escrita     bool
	mu          sync.Mutex
	ativo       bool
}

func identidade(st syscall.Stat_t) Pino { return Pino{Dispositivo: uint64(st.Dev), Inode: st.Ino} }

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
	pub, err := chavePublicaGuardiao(cfg.ChaveGuardiao)
	if err != nil {
		_ = cat.Close()
		_ = j.Close()
		return nil, err
	}
	chave, err := chavePrivadaCatalogo(cfg.ChavePrivada, cfg.UIDCustodiante)
	if err != nil {
		_ = cat.Close()
		_ = j.Close()
		return nil, err
	}
	guarda, err := guardiao.AbrirCliente(cfg.Guardiao, cfg.UIDCustodiante, cfg.GIDCustodiante, pub)
	if err != nil {
		_ = cat.Close()
		_ = j.Close()
		return nil, err
	}
	return &Servidor{cfg: cfg, catalogo: cat, journal: j, guarda: guarda, chave: chave}, nil
}

func (s *Servidor) Fechar() error {
	if s == nil {
		return nil
	}
	if s.listener != nil {
		_ = s.listener.Close()
	}
	var errs []error
	if s.guarda != nil {
		errs = append(errs, s.guarda.Close())
	}
	if s.catalogo != nil {
		errs = append(errs, s.catalogo.Close())
	}
	if s.journal != nil {
		errs = append(errs, s.journal.Close())
	}
	return errors.Join(errs...)
}

func (s *Servidor) DefinirNotificador(n *sdnotify.Notificador) {
	if s != nil {
		s.notificador = n
	}
}

func (s *Servidor) Pronto(ctx context.Context) error {
	if s == nil || ctx == nil || s.guarda == nil || s.notificador == nil {
		return errCustodia
	}
	if err := s.guarda.ConferirCom(ctx, s.cfg.PinoTrava); err != nil {
		return errCustodia
	}
	if err := s.notificador.Pronto(); err != nil {
		return errCustodia
	}
	return nil
}

func listaValida(l *net.UnixListener, caminho string, uid, gid uint32) bool {
	if l == nil || !filepath.IsAbs(caminho) || filepath.Clean(caminho) != caminho {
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
	if st.Uid != 0 && st.Uid != uid {
		return false
	}
	if st.Gid != 0 && st.Gid != gid {
		return false
	}
	return true
}

func (s *Servidor) ServirListener(ctx context.Context, l *net.UnixListener) error {
	if s == nil || ctx == nil || l == nil || !listaValida(l, s.cfg.Socket, s.cfg.UIDCustodiante, s.cfg.GIDCustodiante) {
		return errCustodia
	}
	s.listener = l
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
	var inicio pedido
	if err := lerMensagem(c, &inicio); err != nil || inicio.Versao != versaoCustodia || len(inicio.Desafio) != 32 {
		return
	}
	assinatura := ed25519.Sign(s.chave, mensagemDesafio(inicio.Desafio))
	if escreverMensagem(c, resposta{Versao: versaoCustodia, OK: true, Assinatura: assinatura}) != nil {
		return
	}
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
	adquirido bool
	publicado bool
}

func (s *sessaoServidor) executar(srv *Servidor, ctx context.Context, p pedido) (resposta, error) {
	if !srv.escrita {
		return resposta{}, errCustodia
	}
	switch p.Acao {
	case "adquirir":
		if s.adquirido || p.Trava != srv.cfg.PinoTrava || srv.guarda.ConferirCom(ctx, srv.cfg.PinoTrava) != nil {
			return resposta{}, errCustodia
		}
		s.adquirido = true
		return resposta{Versao: versaoCustodia, OK: true}, nil
	case "conferir":
		if !s.adquirido || p.Trava != srv.cfg.PinoTrava || srv.guarda.ConferirCom(ctx, srv.cfg.PinoTrava) != nil {
			return resposta{}, errCustodia
		}
		return resposta{Versao: versaoCustodia, OK: true}, nil
	case "publicar":
		if !s.adquirido || s.publicado || p.Trava != srv.cfg.PinoTrava || srv.guarda.ConferirCom(ctx, srv.cfg.PinoTrava) != nil || p.Catalogo == nil ||
			!hashValido.MatchString(p.IntencaoSHA256) || !p.Catalogo.Manifesto.Valido() ||
			!baseValida.MatchString(p.Catalogo.Conjunto.Base) || p.Catalogo.Conjunto.Base != p.Catalogo.Manifesto.Base ||
			p.Catalogo.Conjunto.ReciboSHA256 != p.Catalogo.Manifesto.Membros[len(p.Catalogo.Manifesto.Membros)-1].SHA256 ||
			srv.cfg.MinimoConjuntos < 30 {
			return resposta{}, errCustodia
		}
		plano, err := srv.planoPendente(p.IntencaoSHA256)
		if err != nil || plano != p.PlanoSHA256 {
			return resposta{}, errCustodia
		}
		b, err := registroCatalogo(p.IntencaoSHA256, *p.Catalogo)
		if err != nil || publicarIntegral(srv.catalogo, p.Catalogo.Conjunto.Base, b) != nil {
			return resposta{}, errCustodia
		}
		if srv.guarda.ConferirCom(ctx, srv.cfg.PinoTrava) != nil {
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

func (s *sessaoServidor) liberar() {
	if s == nil {
		return
	}
	s.adquirido = false
}

func (s *Servidor) planoPendente(intencaoSHA256 string) (string, error) {
	ids, err := s.journal.Open(".")
	if err != nil {
		return "", errCustodia
	}
	defer ids.Close()
	entradas, err := ids.ReadDir(-1)
	if err != nil {
		return "", errCustodia
	}
	var pendente string
	for _, entrada := range entradas {
		if entrada.Name() == "ancora-qualificacao" && !entrada.IsDir() {
			continue
		}
		if !entrada.IsDir() || !operacaoValidaCatalogo.MatchString(entrada.Name()) {
			return "", errCustodia
		}
		dir, err := s.journal.OpenRoot(entrada.Name())
		if err != nil {
			return "", errCustodia
		}
		b, err := lerRegular(dir, "intencao.json")
		if err != nil {
			_ = dir.Close()
			return "", errCustodia
		}
		var i struct {
			Pedido struct {
				Acao        string `json:"acao"`
				PlanoSHA256 string `json:"planoSha256"`
			} `json:"pedido"`
		}
		soma := sha256.Sum256(b)
		if json.Unmarshal(b, &i) != nil || !hashValido.MatchString(i.Pedido.PlanoSHA256) ||
			i.Pedido.Acao != "backup-banco" {
			_ = dir.Close()
			return "", errCustodia
		}
		_, errDesfecho := dir.Stat("desfecho.json")
		if errDesfecho == nil {
			fim, err := lerRegular(dir, "desfecho.json")
			_ = dir.Close()
			if err != nil || !desfechoValido(fim, fmt.Sprintf("%x", soma)) {
				return "", errCustodia
			}
			continue
		}
		_ = dir.Close()
		if !errors.Is(errDesfecho, os.ErrNotExist) {
			return "", errCustodia
		}
		if fmt.Sprintf("%x", soma) != intencaoSHA256 || pendente != "" {
			return "", errCustodia
		}
		pendente = i.Pedido.PlanoSHA256
	}
	if pendente == "" {
		return "", errCustodia
	}
	return pendente, nil
}
func desfechoValido(b []byte, intencaoSHA256 string) bool {
	var f struct {
		Versao    int `json:"versao"`
		Evidencia struct {
			IntencaoSHA256 string `json:"intencaoSha256"`
			Desfecho       string `json:"desfecho"`
			ProvaSHA256    string `json:"provaSha256"`
		} `json:"evidencia"`
	}
	return json.Unmarshal(b, &f) == nil && f.Versao == 1 && f.Evidencia.IntencaoSHA256 == intencaoSHA256 &&
		(f.Evidencia.Desfecho == "aplicado" || f.Evidencia.Desfecho == "sem-efeito") &&
		hashValido.MatchString(f.Evidencia.ProvaSHA256)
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
	if !ok || !i.Mode().IsRegular() || (i.Mode().Perm() != 0600 && i.Mode().Perm() != 0640) || st.Nlink != 1 ||
		(st.Uid != 0 && st.Uid != uint32(os.Geteuid())) || i.Size() < 1 || i.Size() > limiteMensagem {
		return nil, errCustodia
	}
	b, err := io.ReadAll(io.LimitReader(f, limiteMensagem+1))
	if err != nil || int64(len(b)) != i.Size() {
		return nil, errCustodia
	}
	return b, nil
}

func mensagemDesafio(desafio []byte) []byte {
	return append([]byte("frequenciapp/catalogo/v1\x00"), desafio...)
}

func chavePublicaGuardiao(s string) (ed25519.PublicKey, error) {
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil || len(b) != ed25519.PublicKeySize {
		return nil, errCustodia
	}
	return ed25519.PublicKey(b), nil
}

func chavePrivadaCatalogo(caminho string, uid uint32) (ed25519.PrivateKey, error) {
	if !filepath.IsAbs(caminho) || filepath.Clean(caminho) != caminho {
		return nil, errCustodia
	}
	f, err := os.OpenFile(caminho, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, errCustodia
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil {
		return nil, errCustodia
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || !i.Mode().IsRegular() || (i.Mode().Perm() != 0600 && i.Mode().Perm() != 0640) || st.Nlink != 1 ||
		(st.Uid != 0 && st.Uid != uid) || i.Size() != ed25519.PrivateKeySize {
		return nil, errCustodia
	}
	b := make([]byte, ed25519.PrivateKeySize)
	if _, err := io.ReadFull(f, b); err != nil {
		return nil, errCustodia
	}
	return ed25519.PrivateKey(b), nil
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
	chave   ed25519.PublicKey
	trava   Pino
	plano   string
	destino string
}

func AbrirCliente(socket string, uid, gid uint32, trava Pino, destino string, publica ed25519.PublicKey) (*Cliente, error) {
	if !filepath.IsAbs(socket) || filepath.Clean(socket) != socket || uid == 0 || gid == 0 ||
		trava.Inode == 0 || destino == "" || len(publica) != ed25519.PublicKeySize {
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
	cliente := &Cliente{conn: c, chave: publica, trava: trava, destino: destino}
	var desafio [32]byte
	if _, err := rand.Read(desafio[:]); err != nil {
		_ = c.Close()
		return nil, errCustodia
	}
	if err := escreverMensagem(c, pedido{Versao: versaoCustodia, Desafio: desafio[:]}); err != nil {
		_ = c.Close()
		return nil, errCustodia
	}
	var inicio resposta
	if err := lerMensagem(c, &inicio); err != nil || inicio.Versao != versaoCustodia || !inicio.OK ||
		!ed25519.Verify(publica, mensagemDesafio(desafio[:]), inicio.Assinatura) {
		_ = c.Close()
		return nil, errCustodia
	}
	return cliente, nil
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
	p.Trava, p.Destino = c.trava, c.destino
	if p.Acao == "publicar" {
		p.PlanoSHA256 = c.plano
	}
	if err := escreverMensagem(c.conn, p); err != nil {
		return resposta{}, errCustodia
	}
	var r resposta
	if err := lerMensagem(c.conn, &r); err != nil || r.Versao != versaoCustodia || !r.OK {
		return resposta{}, errCustodia
	}
	return r, nil
}

func (c *Cliente) DefinirPlano(plano string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.plano = plano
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
