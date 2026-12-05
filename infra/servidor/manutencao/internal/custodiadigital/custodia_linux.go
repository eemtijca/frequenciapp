// Mantém cópias privadas e registros sem substituição em um armazenamento do custodiante.
package custodiadigital

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

const (
	nomeFixacao   = "fixacao.json"
	nomeConclusao = "conclusao.json"
)

type registro struct {
	Versao   int
	Vinculo  Vinculo
	Desfecho *Desfecho       `json:",omitempty"`
	Terminal *ReciboTerminal `json:",omitempty"`
}

// Custodia ancora operações em uma raiz provisionada e exclusiva. O lançador
// mantém essa raiz e seus ancestrais fora da autoridade de escrita do executor.
// Um bind somente leitura exige ausência de mounts filhos graváveis, outros
// acessos de escrita ao armazenamento, descritores graváveis e poder de remontagem.
type Custodia struct{ raiz *os.Root }

// Abrir não cria a raiz nem concede autoridade. Os métodos mutantes devem ser
// chamados apenas no processo custodiante, com a raiz montada para escrita.
func Abrir(diretorio string) (*Custodia, error) {
	if !filepath.IsAbs(diretorio) || diretorio == "/" || filepath.Clean(diretorio) != diretorio {
		return nil, erroCustodia
	}
	i, err := os.Lstat(diretorio)
	if err != nil || !privado(i, true) {
		return nil, erroCustodia
	}
	r, err := os.OpenRoot(diretorio)
	if err != nil {
		return nil, erroCustodia
	}
	f, err := r.Stat(".")
	if err != nil || !os.SameFile(i, f) || !privado(f, true) {
		_ = r.Close()
		return nil, erroCustodia
	}
	return &Custodia{r}, nil
}

func (c *Custodia) Close() error { return c.raiz.Close() }

func privado(i os.FileInfo, diretorio bool) bool {
	s, ok := i.Sys().(*syscall.Stat_t)
	if !ok || s.Uid != uint32(os.Geteuid()) {
		return false
	}
	if diretorio {
		return i.Mode() == os.ModeDir|0700
	}
	return i.Mode() == 0600 && s.Nlink == 1
}

func abrirDiretorio(r *os.Root, nome string) (*os.Root, error) {
	i, err := r.Lstat(nome)
	if err != nil || !privado(i, true) {
		return nil, erroCustodia
	}
	d, err := r.OpenRoot(nome)
	if err != nil {
		return nil, erroCustodia
	}
	f, err := d.Stat(".")
	if err != nil || !os.SameFile(i, f) || !privado(f, true) {
		_ = d.Close()
		return nil, erroCustodia
	}
	return d, nil
}

func abrirRegular(r *os.Root, nome string, tamanho int64, somenteLeitura bool) (*os.File, error) {
	f, err := r.OpenFile(nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	i, err := f.Stat()
	if err != nil || !privado(i, false) || (somenteLeitura && !mountSomenteLeitura(f)) || i.Size() <= 0 || i.Size() > tamanho {
		_ = f.Close()
		return nil, erroCustodia
	}
	return f, nil
}

func trancar(r *os.Root, modo int) (*os.File, error) {
	f, err := r.Open(".")
	if err != nil {
		return nil, erroCustodia
	}
	if syscall.Flock(int(f.Fd()), modo|syscall.LOCK_NB) != nil {
		_ = f.Close()
		return nil, erroCustodia
	}
	return f, nil
}

func transferir(origem *os.Root, m espelho.Membro, w io.Writer, somenteLeitura bool) error {
	f, err := abrirRegular(origem, m.Nome, m.Bytes, somenteLeitura)
	if err != nil {
		return erroCustodia
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(w, h), io.LimitReader(f, m.Bytes))
	var sobra [1]byte
	if _, fim := io.ReadFull(f, sobra[:]); err != nil || fim != io.EOF || n != m.Bytes || hex.EncodeToString(h.Sum(nil)) != m.SHA256 {
		return erroCustodia
	}
	return nil
}

func criarMembro(origem, pasta *os.Root, m espelho.Membro) error {
	f, err := pasta.OpenFile(m.Nome, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return erroCustodia
	}
	if err := errors.Join(transferir(origem, m, f, false), f.Sync(), f.Close()); err != nil {
		return erroCustodia
	}
	return nil
}

func lerRegistro(pasta *os.Root, nome string, somenteLeitura bool) ([]byte, error) {
	f, err := abrirRegular(pasta, nome, limites.Recibo, somenteLeitura)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, limites.Recibo+1))
	if err != nil || int64(len(b)) > limites.Recibo {
		return nil, erroCustodia
	}
	return b, nil
}

func gravarRegistro(pasta *os.Root, ficha *os.File, nome string, r registro) error {
	b, err := json.Marshal(r)
	if err != nil || int64(len(b)) > limites.Recibo {
		return erroCustodia
	}
	tmp := "." + nome
	f, err := pasta.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return erroCustodia
	}
	_, err = f.Write(b)
	if errors.Join(err, f.Sync(), f.Close()) != nil || pasta.Link(tmp, nome) != nil ||
		pasta.Remove(tmp) != nil || ficha.Sync() != nil {
		return erroCustodia
	}
	return nil
}

func conferirMembros(pasta *os.Root, v Vinculo, somenteLeitura bool) error {
	for _, m := range v.Manifesto.Membros {
		if err := transferir(pasta, m, io.Discard, somenteLeitura); err != nil {
			return err
		}
	}
	return nil
}

// Fixar copia os membros para novos inodes e só publica o pin após conferir e
// sincronizar arquivos e diretórios. Uma colisão ou falha não autoriza repetir,
// reparar ou remover a tentativa; o resíduo fica para conciliação externa.
func (c *Custodia) Fixar(diretorioOrigem string, v Vinculo) error {
	if !v.valido() {
		return erroVinculo
	}
	origem, err := Abrir(diretorioOrigem)
	if err != nil {
		return err
	}
	defer origem.Close()
	fonte, err := origem.raiz.Stat(".")
	if err != nil {
		return erroCustodia
	}
	pai, err := trancar(c.raiz, syscall.LOCK_EX)
	if err != nil {
		return err
	}
	defer pai.Close()
	id, err := pai.Stat()
	if err != nil || os.SameFile(fonte, id) || c.raiz.Mkdir(v.IntencaoSHA256, 0700) != nil || pai.Sync() != nil {
		return erroCustodia
	}
	pasta, err := abrirDiretorio(c.raiz, v.IntencaoSHA256)
	if err != nil {
		return err
	}
	defer pasta.Close()
	ficha, err := trancar(pasta, syscall.LOCK_EX)
	if err != nil {
		return err
	}
	defer ficha.Close()
	for _, m := range v.Manifesto.Membros {
		if err := criarMembro(origem.raiz, pasta, m); err != nil {
			return err
		}
	}
	if conferirMembros(pasta, v, false) != nil || ficha.Sync() != nil || pai.Sync() != nil {
		return erroCustodia
	}
	return gravarRegistro(pasta, ficha, nomeFixacao, registro{Versao: 1, Vinculo: v})
}

func consultar(pasta *os.Root, ficha *os.File, v Vinculo, somenteLeitura bool) (Estado, error) {
	var e Estado
	fixacao := registro{Versao: 1, Vinculo: v}
	esperado, err := json.Marshal(fixacao)
	if err != nil {
		return e, erroCustodia
	}
	lido, err := lerRegistro(pasta, nomeFixacao, somenteLeitura)
	if err != nil || !bytes.Equal(lido, esperado) || conferirMembros(pasta, v, somenteLeitura) != nil {
		return e, erroCustodia
	}
	b, err := lerRegistro(pasta, nomeConclusao, somenteLeitura)
	if !errors.Is(err, os.ErrNotExist) {
		if err != nil {
			return e, erroCustodia
		}
		e, err = decodificarConclusao(b, v)
		if err != nil {
			return e, erroCustodia
		}
	}
	// Cobre uma interrupção entre publicar um nome e sincronizar o diretório.
	// Não cria, altera ou remove nomes; falha se este mount não sustenta fsync.
	if ficha.Sync() != nil {
		return Estado{}, erroCustodia
	}
	return e, nil
}

func (c *Custodia) comPasta(v Vinculo, modo int, acao func(*os.Root, *os.File) error) error {
	if !v.valido() {
		return erroVinculo
	}
	// A ordem global é raiz, depois slot. Não deixe o leitor tomar um slot
	// recém-criado antes do fixador, mesmo sem haver ali um pin utilizável.
	pai, err := trancar(c.raiz, syscall.LOCK_SH)
	if err != nil {
		return err
	}
	defer pai.Close()
	pasta, err := abrirDiretorio(c.raiz, v.IntencaoSHA256)
	if err != nil {
		return err
	}
	defer pasta.Close()
	ficha, err := trancar(pasta, modo)
	if err != nil {
		return err
	}
	defer ficha.Close()
	return acao(pasta, ficha)
}

// Consultar relê o conjunto inteiro a partir do vínculo independente. Um pin
// ausente, parcial ou íntegro para outra intenção nunca serve de substituto.
func (c *Custodia) Consultar(v Vinculo) (e Estado, err error) {
	err = c.comPasta(v, syscall.LOCK_SH, func(pasta *os.Root, ficha *os.File) error {
		e, err = consultar(pasta, ficha, v, false)
		return err
	})
	return e, err
}

// Concluir acrescenta um único desfecho da intenção, sem retirar o backup ou
// liberar retenção. A autenticação da evidência é responsabilidade do chamador.
func (c *Custodia) Concluir(v Vinculo, d Desfecho) error {
	if !d.valido(v) {
		return erroVinculo
	}
	return c.comPasta(v, syscall.LOCK_EX, func(pasta *os.Root, ficha *os.File) error {
		e, err := consultar(pasta, ficha, v, false)
		if err != nil || e.Desfecho != nil {
			return erroCustodia
		}
		return gravarRegistro(pasta, ficha, nomeConclusao, registro{Versao: 1, Vinculo: v, Desfecho: &d})
	})
}
