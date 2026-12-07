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

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/adocao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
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
	custodia    *os.Root
	publicacao  *adocao.VerificadorCatalogo
	vinculo     adocao.VinculoBackup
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
		cfg.MinimoConjuntos < 30 || !destinoValido(cfg.Destino) || !filepath.IsAbs(cfg.Socket) || filepath.Clean(cfg.Socket) != cfg.Socket {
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
	if s.custodia != nil {
		errs = append(errs, s.custodia.Close())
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
	if ctx == nil || ctx.Err() != nil || !srv.escrita {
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
		if !s.adquirido || s.publicado || srv.publicacao == nil || srv.custodia == nil ||
			p.Trava != srv.cfg.PinoTrava || p.Catalogo == nil || p.Destino != srv.cfg.Destino || p.Catalogo.Manifesto.Destino != srv.cfg.Destino ||
			!hashValido.MatchString(p.IntencaoSHA256) || !catalogoValido(*p.Catalogo) ||
			srv.cfg.MinimoConjuntos < 30 {
			return resposta{}, errCustodia
		}
		t, err := srv.tentativaPendente(p.IntencaoSHA256)
		if err != nil || t.Pedido.PlanoSHA256 != p.PlanoSHA256 || p.PlanoSHA256 != srv.vinculo.PlanoSHA256 {
			return resposta{}, errCustodia
		}
		// Uma reserva do candidato anterior também impede repetir a tentativa.
		// Encontrá-la não autoriza migrar, remover ou recriar o registro.
		for _, reserva := range []string{pastaReservas + "/" + t.Operacao, ".publicacao-" + t.Operacao} {
			if _, err := srv.catalogo.Lstat(reserva); !errors.Is(err, os.ErrNotExist) {
				return resposta{}, errCustodia
			}
		}
		// Entre o link e a remoção do temporário, coexistem a pasta de
		// reservas, o temporário e o registro final, mesmo após interrupção.
		nomes, err := listarRegistros(srv.catalogo, limiteVarredura-3)
		if err != nil || len(nomes) >= limiteRegistros {
			return resposta{}, errCustodia
		}
		b, err := registroCatalogo(p.IntencaoSHA256, *p.Catalogo)
		if err != nil {
			return resposta{}, errCustodia
		}
		dependencia, err := lerRegular(srv.custodia, t.Operacao+".json")
		if err != nil {
			return resposta{}, errCustodia
		}
		q := adocao.ConsultaCatalogo{Vinculo: srv.vinculo, Fase: adocao.PublicarCatalogo, Tentativa: t.Operacao,
			IntencaoSHA256: t.IntencaoSHA256, RegistroSHA256: fmt.Sprintf("%x", sha256.Sum256(b)),
			CustodiaSHA256: fmt.Sprintf("%x", sha256.Sum256(dependencia))}
		conferir := func() (adocao.VigenciaCatalogo, error) {
			vigencia, err := srv.publicacao.Decidir(ctx, q)
			if err != nil {
				return adocao.VigenciaCatalogo{}, errCustodia
			}
			atual, err := srv.tentativaPendente(p.IntencaoSHA256)
			d, errCust := lerRegular(srv.custodia, t.Operacao+".json")
			if err != nil || errCust != nil || atual.Operacao != t.Operacao || fmt.Sprintf("%x", sha256.Sum256(d)) != q.CustodiaSHA256 ||
				srv.guarda.ConferirCom(ctx, srv.cfg.PinoTrava) != nil || !vigencia.Vigente(ctx) {
				return adocao.VigenciaCatalogo{}, errCustodia
			}
			return vigencia, nil
		}
		if _, err := conferir(); err != nil {
			return resposta{}, errCustodia
		}
		antesDoLink := func() error {
			vigencia, err := conferir()
			if err != nil {
				return err
			}
			// A reserva sobrevive a uma resposta incerta ou a novo processo. A
			// conciliação é externa: nem a falha do link libera outra publicação.
			if err := reservarPublicacao(srv.catalogo, t.Operacao, q); err != nil {
				return err
			}
			s.publicado = true
			if srv.guarda.ConferirCom(ctx, srv.cfg.PinoTrava) != nil || !vigencia.Vigente(ctx) {
				return errCustodia
			}
			return nil
		}
		if publicarIntegralSobGuarda(srv.catalogo, p.Catalogo.Conjunto.Base, b, antesDoLink) != nil {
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

const pastaReservas = ".reservas-publicacao"

func reservarPublicacao(catalogo *os.Root, nome string, q adocao.ConsultaCatalogo) error {
	if err := catalogo.Mkdir(pastaReservas, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return errCustodia
	}
	i, err := catalogo.Lstat(pastaReservas)
	if err != nil || !i.IsDir() || i.Mode().Perm() != 0700 {
		return errCustodia
	}
	r, err := catalogo.OpenRoot(pastaReservas)
	if err != nil {
		return errCustodia
	}
	defer r.Close()
	f, err := r.OpenFile(nome, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return errCustodia
	}
	b := q.IntencaoSHA256 + "\n" + q.RegistroSHA256 + "\n"
	n, err := io.WriteString(f, b)
	if err != nil || n != len(b) {
		_ = f.Close()
		return errCustodia
	}
	if errors.Join(f.Sync(), f.Close()) != nil {
		return errCustodia
	}
	d, err := r.Open(".")
	if err != nil {
		return errCustodia
	}
	if errors.Join(d.Sync(), d.Close()) != nil {
		return errCustodia
	}
	pai, err := catalogo.Open(".")
	if err != nil {
		return errCustodia
	}
	return errors.Join(pai.Sync(), pai.Close())
}

func (s *sessaoServidor) liberar() {
	if s == nil {
		return
	}
	s.adquirido = false
}

func (s *Servidor) tentativaPendente(intencaoSHA256 string) (execucao.Tentativa, error) {
	var pendente execucao.Tentativa
	ids, err := s.journal.Open(".")
	if err != nil {
		return pendente, errCustodia
	}
	defer ids.Close()
	entradas, err := ids.ReadDir(10001)
	if err != nil && !errors.Is(err, io.EOF) || len(entradas) > 10000 {
		return pendente, errCustodia
	}
	for _, entrada := range entradas {
		if entrada.Name() == "ancora-qualificacao" && !entrada.IsDir() {
			continue
		}
		if !entrada.IsDir() || !operacaoValidaCatalogo.MatchString(entrada.Name()) {
			return pendente, errCustodia
		}
		dir, err := s.journal.OpenRoot(entrada.Name())
		if err != nil {
			return pendente, errCustodia
		}
		pasta, err := dir.Open(".")
		if err != nil {
			_ = dir.Close()
			return pendente, errCustodia
		}
		itens, err := pasta.ReadDir(3)
		_ = pasta.Close()
		final, errFormato := execucao.ValidarEntradasTentativa(itens)
		if (err != nil && !errors.Is(err, io.EOF)) || errFormato != nil {
			_ = dir.Close()
			return pendente, errCustodia
		}
		b, err := lerRegular(dir, "intencao.json")
		if err != nil {
			_ = dir.Close()
			return pendente, errCustodia
		}
		t, err := execucao.ValidarIntencaoExata(b, s.vinculo.Alvo)
		if err != nil || t.Operacao != entrada.Name() || t.Pedido.Acao != execucao.BackupBanco {
			_ = dir.Close()
			return pendente, errCustodia
		}
		fim, errDesfecho := lerRegular(dir, "desfecho.json")
		_ = dir.Close()
		if final {
			if errDesfecho != nil {
				return pendente, errCustodia
			}
			if _, err := execucao.ValidarConclusaoExata(t, fim); err != nil {
				return pendente, errCustodia
			}
			continue
		}
		if !errors.Is(errDesfecho, os.ErrNotExist) || t.IntencaoSHA256 != intencaoSHA256 || pendente.Operacao != "" {
			return pendente, errCustodia
		}
		pendente = t
	}
	if pendente.Operacao == "" {
		return pendente, errCustodia
	}
	return pendente, nil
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

func destinoValido(destino string) bool {
	return (espelho.Manifesto{Destino: destino}).DestinoValido()
}

func AbrirCliente(socket string, uid, gid uint32, trava Pino, destino string, publica ed25519.PublicKey) (*Cliente, error) {
	if !filepath.IsAbs(socket) || filepath.Clean(socket) != socket || uid == 0 || gid == 0 ||
		trava.Inode == 0 || !destinoValido(destino) || len(publica) != ed25519.PublicKeySize {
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
	if c == nil || !cat.Manifesto.DestinoValido() || cat.Manifesto.Destino != c.destino {
		return "", errCustodia
	}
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
