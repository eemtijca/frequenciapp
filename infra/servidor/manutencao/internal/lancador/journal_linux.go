// Escritor restrito do journal: o lançador publica intenção e desfecho em
// nome do executor, depois de validar os bytes canônicos e o alvo.
package lancador

import (
	"bytes"
	"context"
	"crypto/ed25519"

	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"

	"syscall"
	"time"
	"unsafe"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/adocao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/catalogo"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/guardiao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/journalrpc"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

type journalServidor struct {
	raiz          *os.Root
	custodia      *os.Root
	catalogo      *os.Root
	recibos       *os.Root
	alvo          string
	uidExecutor   uint32
	gidExecutor   uint32
	gidCustodia   uint32
	chave         ed25519.PrivateKey
	chaveGuardiao ed25519.PublicKey
	guarda        *guardiao.Cliente
	pino          guardiao.Pino
	composicao    string
	unidade       string
	decisaoFinal  *adocao.VerificadorCatalogo
	vinculo       adocao.VinculoBackup
	escrita       bool
	socket        string
}

func abrirJournalServidor(c configuracao, comp composicaoBackup, pinos pinosComposicao, chave ed25519.PrivateKey) (*journalServidor, error) {
	a := c.adocao()
	if !caminhoValido(a.RaizJournal) || !hexSHA256.MatchString(a.Alvo) || len(chave) != ed25519.PrivateKeySize ||
		!caminhoValido(comp.Selecao.Custodia) || !caminhoValido(comp.Catalogo.Diretorio) ||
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
	custodia, err := os.OpenRoot(comp.Selecao.Custodia)
	if err != nil {
		_ = r.Close()
		return nil, errComposicao
	}
	ci, err := custodia.Stat(".")
	cst, ok := ci.Sys().(*syscall.Stat_t)
	if err != nil || !ok || !ci.IsDir() || ci.Mode().Perm() != 0750 ||
		(cst.Uid != 0 && cst.Uid != uint32(os.Geteuid())) || (cst.Gid != 0 && cst.Gid != comp.Catalogo.GIDCustodiante) {
		_ = custodia.Close()
		_ = r.Close()
		return nil, errComposicao
	}
	catalogo, err := os.OpenRoot(comp.Catalogo.Diretorio)
	if err != nil {
		_ = custodia.Close()
		_ = r.Close()
		return nil, errComposicao
	}
	ki, err := catalogo.Stat(".")
	kst, ok := ki.Sys().(*syscall.Stat_t)
	if err != nil || !ok || !ki.IsDir() || (ki.Mode().Perm() != 0700 && ki.Mode().Perm() != 0750) ||
		(kst.Uid != 0 && kst.Uid != comp.Catalogo.UIDCustodiante) {
		_ = catalogo.Close()
		_ = custodia.Close()
		_ = r.Close()
		return nil, errComposicao
	}
	publica, ok := chaveBase64(comp.Selecao.ChaveGuardiao)
	if !ok {
		_ = catalogo.Close()
		_ = custodia.Close()
		_ = r.Close()
		return nil, errComposicao
	}
	guarda, err := guardiao.AbrirCliente(comp.Selecao.Guardiao, 0, 0, publica)
	if err != nil {
		_ = catalogo.Close()
		_ = custodia.Close()
		_ = r.Close()
		return nil, errComposicao
	}
	pin := pinos.Recursos["trava"]
	pino := guardiao.Pino{Dispositivo: pin.Dispositivo, Inode: pin.Inode}
	if err := guarda.ConferirCom(context.Background(), pino); err != nil {
		_ = guarda.Close()
		_ = catalogo.Close()
		_ = custodia.Close()
		_ = r.Close()
		return nil, errComposicao
	}
	return &journalServidor{raiz: r, custodia: custodia, catalogo: catalogo, alvo: a.Alvo,
		uidExecutor: comp.Selecao.UIDExecutor, gidExecutor: comp.Selecao.GIDExecutor,
		gidCustodia: comp.Catalogo.GIDCustodiante, chave: chave, chaveGuardiao: publica,
		guarda: guarda, pino: pino, composicao: pinos.ComposicaoSHA256,
		unidade: comp.Selecao.UnidadeGuardiao, socket: comp.Selecao.SocketJournal}, nil
}

func (s *journalServidor) Fechar() error {
	if s == nil {
		return nil
	}
	var errs []error
	if s.guarda != nil {
		errs = append(errs, s.guarda.Close())
	}
	if s.catalogo != nil {
		errs = append(errs, s.catalogo.Close())
	}
	if s.recibos != nil {
		errs = append(errs, s.recibos.Close())
	}
	if s.custodia != nil {
		errs = append(errs, s.custodia.Close())
	}
	if s.raiz != nil {
		errs = append(errs, s.raiz.Close())
	}
	return errors.Join(errs...)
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
	if ctx == nil || ctx.Err() != nil || !s.escrita {
		return "", errComposicao
	}
	switch p.Acao {
	case "intencao":
		t, err := execucao.ValidarIntencaoExata(p.Dados, s.alvo)
		if err != nil || t.Operacao != p.Operacao {
			return "", errComposicao
		}
		if err := s.criarTentativa(ctx, t, p.Dados); err != nil {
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
		e, err := execucao.ValidarConclusaoExata(t, p.Dados)
		if err != nil || e.Desfecho != execucao.Aplicado || s.decisaoFinal == nil ||
			s.vinculo.Alvo != t.Alvo || s.vinculo.PlanoSHA256 != t.Pedido.PlanoSHA256 || s.vinculo.ComposicaoSHA256 != s.composicao {
			return "", errComposicao
		}
		if _, err := dir.Lstat("desfecho.json"); !errors.Is(err, os.ErrNotExist) {
			return "", errComposicao
		}
		nomeCatalogo, membro, err := s.conferirCatalogo(t, e)
		if err != nil {
			return "", errComposicao
		}
		recibo, err := s.conferirRecibo(membro)
		if err != nil {
			return "", errComposicao
		}
		custodia, err := s.verificarDependencia(ctx, t)
		if err != nil {
			return "", errComposicao
		}
		consulta := adocao.ConsultaCatalogo{
			Vinculo: s.vinculo, Fase: adocao.DesfechoCatalogo, Tentativa: t.Operacao,
			IntencaoSHA256: t.IntencaoSHA256, RegistroSHA256: e.ProvaSHA256, CustodiaSHA256: custodia,
			ReciboSHA256: recibo, DesfechoSHA256: hashBytes(p.Dados),
		}
		vigencia, err := s.decisaoFinal.Decidir(ctx, consulta)
		if err != nil {
			return "", errComposicao
		}
		// A fonte vê apenas o journal canônico. O temporário é preparado
		// depois da consulta, e o link exige que a decisão ainda esteja vigente.
		antesDoLink := func() error {
			fixada, err := dir.Stat(".")
			atual, errAtual := s.raiz.Lstat(t.Operacao)
			if err != nil || errAtual != nil || !os.SameFile(fixada, atual) {
				return errComposicao
			}
			i, err := lerRegistroJournal(dir, "intencao.json")
			b, errCatalogo := lerCatalogo(s.catalogo, nomeCatalogo)
			r, errRecibo := s.conferirRecibo(membro)
			if err != nil || errCatalogo != nil || errRecibo != nil || !bytes.Equal(i, intencao) ||
				hashBytes(b) != consulta.RegistroSHA256 || r != consulta.ReciboSHA256 {
				return errComposicao
			}
			// A confirmação da continuidade feita por verificarDependencia
			// deve suceder as releituras do catálogo e do recibo.
			d, err := s.verificarDependencia(ctx, t)
			if err != nil || d != consulta.CustodiaSHA256 || !vigencia.Vigente(ctx) {
				return errComposicao
			}
			return nil
		}
		if err := s.gravarDesfecho(dir, p.Dados, antesDoLink); err != nil {
			return "", errComposicao
		}
		return execucao.DigestPublicado(p.Dados), nil
	default:
		return "", errComposicao
	}
}

func (s *journalServidor) criarTentativa(ctx context.Context, t execucao.Tentativa, b []byte) error {
	id := t.Operacao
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
	if err := s.gravarDependencia(ctx, t); err != nil {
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
	if err := s.sincronizarRegistro(f, b); err != nil {
		return errors.Join(err, f.Close())
	}
	return errors.Join(f.Close(), sincronizarRoot(d))
}

func (s *journalServidor) gravarDesfecho(dir *os.Root, b []byte, antesDoLink func() error) error {
	// Um temporário nomeado, mesmo oculto, quebraria a leitura canônica do journal.
	const oTmpfile = 0x400000 | syscall.O_DIRECTORY
	pasta, err := dir.Open(".")
	if err != nil {
		return err
	}
	defer pasta.Close()
	f, err := dir.OpenFile(".", os.O_WRONLY|oTmpfile, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	if err := s.sincronizarRegistro(f, b); err != nil {
		return err
	}
	if err := antesDoLink(); err != nil {
		return err
	}
	// O descritor fica aberto até o link exclusivo. Não há segundo nome.
	const atSymlinkFollow = 0x400
	origem := append(fmt.Appendf(nil, "/proc/self/fd/%d", f.Fd()), 0)
	destino := []byte("desfecho.json\x00")
	_, _, errno := syscall.Syscall6(syscall.SYS_LINKAT, pasta.Fd(), uintptr(unsafe.Pointer(&origem[0])),
		pasta.Fd(), uintptr(unsafe.Pointer(&destino[0])), atSymlinkFollow, 0)
	if errno != 0 {
		return errno
	}
	return pasta.Sync()
}

func (s *journalServidor) sincronizarRegistro(f *os.File, b []byte) error {
	_, err := f.Write(b)
	if err == nil {
		err = f.Chmod(0640)
	}
	if err == nil {
		err = f.Chown(uidDonoRegistro(), int(s.gidCustodia))
	}
	if err == nil {
		err = f.Sync()
	}
	return err
}

func lerRegistroJournal(d *os.Root, nome string) ([]byte, error) {
	f, err := d.OpenFile(nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil {
		return nil, errComposicao
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || !i.Mode().IsRegular() || i.Mode().Perm() != 0640 || st.Nlink != 1 ||
		(st.Uid != 0 && st.Uid != uint32(os.Geteuid())) || i.Size() < 1 || i.Size() > 4096 {
		return nil, errComposicao
	}
	b, err := io.ReadAll(io.LimitReader(f, i.Size()+1))
	if err != nil || int64(len(b)) != i.Size() {
		return nil, errComposicao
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

type dependenciaCustodia struct {
	Versao           int           `json:"versao"`
	Operacao         string        `json:"operacao"`
	IntencaoSHA256   string        `json:"intencaoSha256"`
	PlanoSHA256      string        `json:"planoSha256"`
	Alvo             string        `json:"alvo"`
	Pino             guardiao.Pino `json:"pino"`
	ComposicaoSHA256 string        `json:"composicaoSha256"`
	Unidade          string        `json:"unidade"`
	Assinatura       []byte        `json:"assinatura"`
	Em               time.Time     `json:"em"`
}

func mensagemCustodia(t execucao.Tentativa, pino guardiao.Pino, composicao, unidade string) []byte {
	return []byte(fmt.Sprintf("frequenciapp/custodia/v1\n%s\n%s\n%s\n%d\n%d\n%s\n%s",
		t.IntencaoSHA256, t.Pedido.PlanoSHA256, t.Alvo, pino.Dispositivo, pino.Inode, composicao, unidade))
}

func (s *journalServidor) gravarDependencia(ctx context.Context, t execucao.Tentativa) error {
	assinatura, err := s.guarda.Atestar(ctx, mensagemCustodia(t, s.pino, s.composicao, s.unidade))
	if err != nil {
		return errComposicao
	}
	d := dependenciaCustodia{
		Versao: 1, Operacao: t.Operacao, IntencaoSHA256: t.IntencaoSHA256,
		PlanoSHA256: t.Pedido.PlanoSHA256, Alvo: t.Alvo, Pino: s.pino,
		ComposicaoSHA256: s.composicao, Unidade: s.unidade, Assinatura: assinatura, Em: time.Now().UTC(),
	}
	b, err := json.Marshal(d)
	if err != nil {
		return errComposicao
	}
	b = append(b, '\n')
	f, err := s.custodia.OpenFile(t.Operacao+".json", os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0640)
	if err != nil {
		return errComposicao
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
	err = errors.Join(err, f.Close())
	if err != nil {
		_ = s.custodia.Remove(t.Operacao + ".json")
		return errComposicao
	}
	return sincronizarRoot(s.custodia)
}

func (s *journalServidor) verificarDependencia(ctx context.Context, t execucao.Tentativa) (string, error) {
	f, err := s.custodia.OpenFile(t.Operacao+".json", os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return "", errComposicao
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil {
		return "", errComposicao
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || !i.Mode().IsRegular() || i.Mode().Perm() != 0640 || st.Nlink != 1 ||
		(st.Uid != 0 && st.Uid != uint32(os.Geteuid())) || i.Size() < 1 || i.Size() > 64<<10 {
		return "", errComposicao
	}
	b, err := io.ReadAll(io.LimitReader(f, i.Size()+1))
	if err != nil || int64(len(b)) != i.Size() {
		return "", errComposicao
	}
	var d dependenciaCustodia
	if json.Unmarshal(b, &d) != nil || d.Versao != 1 || d.Operacao != t.Operacao ||
		d.IntencaoSHA256 != t.IntencaoSHA256 || d.PlanoSHA256 != t.Pedido.PlanoSHA256 ||
		d.Alvo != t.Alvo || d.Pino != s.pino || d.ComposicaoSHA256 != s.composicao || d.Unidade != s.unidade ||
		len(d.Assinatura) != ed25519.SignatureSize || d.Em.IsZero() ||
		!ed25519.Verify(s.chaveGuardiao, guardiao.MensagemAtestado(mensagemCustodia(t, s.pino, s.composicao, s.unidade)), d.Assinatura) {
		return "", errComposicao
	}
	if err := s.guarda.ConferirCom(ctx, s.pino); err != nil {
		return "", errComposicao
	}
	return hashBytes(b), nil
}

func (s *journalServidor) conferirCatalogo(t execucao.Tentativa, e execucao.Evidencia) (string, espelho.Membro, error) {
	var recibo espelho.Membro
	nomes, err := catalogo.ListarRegistros(s.catalogo)
	if err != nil {
		return "", recibo, errComposicao
	}
	nomeRegistro := ""
	for _, nome := range nomes {
		b, err := lerCatalogo(s.catalogo, nome)
		if err != nil {
			return "", espelho.Membro{}, errComposicao
		}
		soma := sha256.Sum256(b)
		if hex.EncodeToString(soma[:]) != e.ProvaSHA256 {
			continue
		}
		confirmado, ok := catalogo.MembroRecibo(nome, t.IntencaoSHA256, b)
		if !ok || nomeRegistro != "" {
			return "", espelho.Membro{}, errComposicao
		}
		nomeRegistro, recibo = nome, confirmado
	}
	if nomeRegistro == "" {
		return "", espelho.Membro{}, errComposicao
	}
	return nomeRegistro, recibo, nil
}

// A raiz de recibos não vem do pedido ou do catálogo. Sem o leitor
// independente, o desfecho não pode ser autorizado.
func (s *journalServidor) conferirRecibo(m espelho.Membro) (string, error) {
	if s.recibos == nil || m.Bytes < 1 || m.Bytes > limites.Recibo {
		return "", errComposicao
	}
	f, err := s.recibos.OpenFile(m.Nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return "", errComposicao
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || i.Size() != m.Bytes {
		return "", errComposicao
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || st.Nlink != 1 {
		return "", errComposicao
	}
	b, err := io.ReadAll(io.LimitReader(f, m.Bytes+1))
	if err != nil || int64(len(b)) != m.Bytes {
		return "", errComposicao
	}
	sha := hashBytes(b)
	if sha != m.SHA256 {
		return "", errComposicao
	}
	return sha, nil
}

func lerCatalogo(r *os.Root, nome string) ([]byte, error) {
	f, err := r.OpenFile(nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, errComposicao
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || i.Size() < 1 || i.Size() > 1<<20 {
		return nil, errComposicao
	}
	b := make([]byte, i.Size())
	if _, err := io.ReadFull(f, b); err != nil {
		return nil, errComposicao
	}
	return b, nil
}
