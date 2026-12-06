// Escritor restrito do journal: o lançador publica intenção e desfecho em
// nome do executor, depois de validar os bytes canônicos e o alvo.
package lancador

import (
	"context"
	"crypto/ed25519"
	"errors"
	"io"
	"net"
	"os"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/journalrpc"
)

type journalServidor struct {
	raiz        *os.Root
	alvo        string
	uidExecutor uint32
	gidExecutor uint32
	gidCustodia uint32
	chave       ed25519.PrivateKey
	socket      string
}

func abrirJournalServidor(c configuracao, comp composicaoBackup, chave ed25519.PrivateKey) (*journalServidor, error) {
	a := c.adocao()
	if !caminhoValido(a.RaizJournal) || !hexSHA256.MatchString(a.Alvo) || len(chave) != ed25519.PrivateKeySize ||
		comp.Selecao.UIDExecutor == 0 || comp.Selecao.GIDExecutor == 0 || comp.Catalogo.GIDCustodiante == 0 {
		return nil, errComposicao
	}
	r, err := os.OpenRoot(a.RaizJournal)
	if err != nil {
		return nil, errComposicao
	}
	i, err := r.Stat(".")
	st, ok := i.Sys().(*syscall.Stat_t)
	if err != nil || !ok || !i.IsDir() || i.Mode().Perm() != 0750 || st.Uid != uint32(os.Geteuid()) {
		_ = r.Close()
		return nil, errComposicao
	}
	if st.Gid != comp.Catalogo.GIDCustodiante && st.Gid != 0 {
		_ = r.Close()
		return nil, errComposicao
	}
	return &journalServidor{raiz: r, alvo: a.Alvo, uidExecutor: comp.Selecao.UIDExecutor,
		gidExecutor: comp.Selecao.GIDExecutor, gidCustodia: comp.Catalogo.GIDCustodiante, chave: chave,
		socket: comp.Selecao.SocketJournal}, nil
}

func (s *journalServidor) Fechar() error {
	if s == nil || s.raiz == nil {
		return nil
	}
	return s.raiz.Close()
}

func (s *journalServidor) Servir(ctx context.Context, l *net.UnixListener) error {
	if s == nil || ctx == nil || l == nil || !socketHerdadoValidoModo(l, s.socket, 0660, s.uidExecutor) {
		return errComposicao
	}
	parar := context.AfterFunc(ctx, func() { _ = l.Close() })
	defer parar()
	for {
		c, err := l.AcceptUnix()
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return errComposicao
		}
		go s.atender(ctx, c)
	}
}

func (s *journalServidor) atender(ctx context.Context, c *net.UnixConn) {
	defer c.Close()
	if !peerConfere(c, s.uidExecutor, s.gidExecutor) {
		return
	}
	_ = c.SetDeadline(time.Now().Add(2 * time.Minute))
	var inicio journalrpc.Pedido
	if err := journalrpc.Ler(c, &inicio); err != nil || inicio.Versao != journalrpc.Versao || len(inicio.Desafio) != 32 {
		return
	}
	assinatura := ed25519.Sign(s.chave, mensagemJournal(inicio.Desafio))
	if journalrpc.Escrever(c, journalrpc.Resposta{Versao: journalrpc.Versao, OK: true, Assinatura: assinatura}) != nil {
		return
	}
	for {
		var p journalrpc.Pedido
		if err := journalrpc.Ler(c, &p); err != nil || p.Versao != journalrpc.Versao {
			return
		}
		digest, err := s.executar(ctx, p)
		r := journalrpc.Resposta{Versao: journalrpc.Versao, OK: err == nil, Digest: digest}
		if journalrpc.Escrever(c, r) != nil {
			return
		}
	}
}

func (s *journalServidor) executar(ctx context.Context, p journalrpc.Pedido) (string, error) {
	if ctx == nil || ctx.Err() != nil {
		return "", errComposicao
	}
	switch p.Acao {
	case "intencao":
		t, err := execucao.ValidarIntencaoExata(p.Dados, s.alvo)
		if err != nil || t.Operacao != p.Operacao {
			return "", errComposicao
		}
		if err := s.criarTentativa(t.Operacao, p.Dados); err != nil {
			return "", errComposicao
		}
		return execucao.DigestPublicado(p.Dados), nil
	case "desfecho":
		if !execucao.OperacaoValida(p.Operacao) {
			return "", errComposicao
		}
		dir, err := s.raiz.OpenRoot(p.Operacao)
		if err != nil {
			return "", errComposicao
		}
		defer dir.Close()
		intencao, err := lerRegistroJournal(dir, "intencao.json")
		if err != nil {
			return "", errComposicao
		}
		t, err := execucao.ValidarIntencaoExata(intencao, s.alvo)
		if err != nil || t.Operacao != p.Operacao {
			return "", errComposicao
		}
		if _, err := execucao.ValidarConclusaoExata(t, p.Dados); err != nil {
			return "", errComposicao
		}
		if err := s.gravar(p.Operacao, "desfecho.json", p.Dados); err != nil {
			return "", errComposicao
		}
		return execucao.DigestPublicado(p.Dados), nil
	default:
		return "", errComposicao
	}
}

func (s *journalServidor) criarTentativa(id string, b []byte) error {
	if err := s.raiz.Mkdir(id, 0750); err != nil {
		return err
	}
	if err := s.raiz.Chown(id, uidDonoRegistro(), int(s.gidCustodia)); err != nil {
		_ = s.raiz.Remove(id)
		return err
	}
	if err := s.raiz.Chmod(id, 0750); err != nil {
		_ = s.raiz.Remove(id)
		return err
	}
	if err := s.gravar(id, "intencao.json", b); err != nil {
		_ = s.raiz.Remove(id)
		return err
	}
	return sincronizarRoot(s.raiz)
}

func (s *journalServidor) gravar(dir, nome string, b []byte) error {
	d, err := s.raiz.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	f, err := d.OpenFile(nome, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0640)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if err == nil {
		err = f.Chmod(0640)
	}
	if err == nil {
		err = f.Chown(uidDonoRegistro(), int(s.gidCustodia))
	}
	if err == nil {
		err = f.Sync()
	}
	if err == nil {
		err = sincronizarRoot(d)
	}
	return errors.Join(err, f.Close())
}

func lerRegistroJournal(d *os.Root, nome string) ([]byte, error) {
	f, err := d.OpenFile(nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	i, err := f.Stat()
	st, ok := i.Sys().(*syscall.Stat_t)
	if err != nil || !ok || !i.Mode().IsRegular() || i.Mode().Perm() != 0640 || st.Nlink != 1 ||
		(st.Uid != 0 && st.Uid != uint32(os.Geteuid())) || i.Size() < 1 || i.Size() > 4096 {
		return nil, errComposicao
	}
	b := make([]byte, i.Size())
	if _, err := io.ReadFull(f, b); err != nil {
		return nil, err
	}
	return b, nil
}

func uidDonoRegistro() int {
	if os.Geteuid() == 0 {
		return 0
	}
	return -1
}

func sincronizarRoot(r *os.Root) error {
	f, err := r.Open(".")
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Sync()
}

func socketHerdadoValidoModo(l *net.UnixListener, caminho string, modo os.FileMode, uid uint32) bool {
	if l == nil || !caminhoValido(caminho) {
		return false
	}
	endereco, ok := l.Addr().(*net.UnixAddr)
	if !ok || endereco.Name != caminho {
		return false
	}
	p, err := os.Lstat(caminho)
	if err != nil || p.Mode()&os.ModeSocket == 0 || p.Mode().Perm()&^modo != 0 {
		return false
	}
	st, ok := p.Sys().(*syscall.Stat_t)
	return ok && (st.Uid == 0 || st.Uid == uid)
}

func mensagemJournal(desafio []byte) []byte {
	return append([]byte("frequenciapp/journal/v1\x00"), desafio...)
}
