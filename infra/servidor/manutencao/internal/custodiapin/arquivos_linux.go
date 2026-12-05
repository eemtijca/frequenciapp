// Abre e confere arquivos do cofre sob as mesmas travas que o custodiante usa.
package custodiapin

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
)

// AbrirRaiz fixa um diretório privado provisionado, sem criá-lo.
func AbrirRaiz(diretorio string) (*os.Root, error) {
	if !filepath.IsAbs(diretorio) || diretorio == "/" || filepath.Clean(diretorio) != diretorio {
		return nil, ErrCustodia
	}
	i, err := os.Lstat(diretorio)
	if err != nil || !privado(i, true) {
		return nil, ErrCustodia
	}
	r, err := os.OpenRoot(diretorio)
	if err != nil {
		return nil, ErrCustodia
	}
	f, err := r.Stat(".")
	if err != nil || !os.SameFile(i, f) || !privado(f, true) {
		_ = r.Close()
		return nil, ErrCustodia
	}
	return r, nil
}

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

// AbrirDiretorio confere a identidade do slot privado entre Lstat e OpenRoot.
func AbrirDiretorio(r *os.Root, nome string) (*os.Root, error) {
	i, err := r.Lstat(nome)
	if err != nil || !privado(i, true) {
		return nil, ErrCustodia
	}
	d, err := r.OpenRoot(nome)
	if err != nil {
		return nil, ErrCustodia
	}
	f, err := d.Stat(".")
	if err != nil || !os.SameFile(i, f) || !privado(f, true) {
		_ = d.Close()
		return nil, ErrCustodia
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
		return nil, ErrCustodia
	}
	return f, nil
}

// Trancar mantém o flock enquanto o descritor do diretório estiver aberto.
func Trancar(r *os.Root, modo int) (*os.File, error) {
	f, err := r.Open(".")
	if err != nil {
		return nil, ErrCustodia
	}
	if syscall.Flock(int(f.Fd()), modo|syscall.LOCK_NB) != nil {
		_ = f.Close()
		return nil, ErrCustodia
	}
	return f, nil
}

// Transferir lê o membro e confere seu tamanho e hash. O destino é do chamador.
func Transferir(origem *os.Root, m espelho.Membro, w io.Writer, somenteLeitura bool) error {
	f, err := abrirRegular(origem, m.Nome, m.Bytes, somenteLeitura)
	if err != nil {
		return ErrCustodia
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(w, h), io.LimitReader(f, m.Bytes))
	var sobra [1]byte
	if _, fim := io.ReadFull(f, sobra[:]); err != nil || fim != io.EOF || n != m.Bytes || hex.EncodeToString(h.Sum(nil)) != m.SHA256 {
		return ErrCustodia
	}
	return nil
}

func lerRegistro(pasta *os.Root, nome string, somenteLeitura bool) ([]byte, error) {
	f, err := abrirRegular(pasta, nome, LimiteRegistro, somenteLeitura)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, LimiteRegistro+1))
	if err != nil || int64(len(b)) > LimiteRegistro {
		return nil, ErrCustodia
	}
	return b, nil
}

// ConferirMembros relê todo o manifesto contido no vínculo já validado.
func ConferirMembros(pasta *os.Root, v Vinculo, somenteLeitura bool) error {
	for _, m := range v.Manifesto.Membros {
		if err := Transferir(pasta, m, io.Discard, somenteLeitura); err != nil {
			return err
		}
	}
	return nil
}

// Consultar verifica a fixação e seu estado sob a trava do slot de um vínculo validado.
func Consultar(pasta *os.Root, ficha *os.File, v Vinculo, somenteLeitura bool) (Estado, error) {
	var e Estado
	fixacao := Registro{Versao: 1, Vinculo: v}
	esperado, err := json.Marshal(fixacao)
	if err != nil {
		return e, ErrCustodia
	}
	lido, err := lerRegistro(pasta, NomeFixacao, somenteLeitura)
	if err != nil || !bytes.Equal(lido, esperado) || ConferirMembros(pasta, v, somenteLeitura) != nil {
		return e, ErrCustodia
	}
	b, err := lerRegistro(pasta, NomeConclusao, somenteLeitura)
	if !errors.Is(err, os.ErrNotExist) {
		if err != nil {
			return e, ErrCustodia
		}
		e, err = decodificarConclusao(b, v)
		if err != nil {
			return e, ErrCustodia
		}
	}
	// Cobre uma interrupção entre publicar um nome e sincronizar o diretório.
	// Não cria, altera ou remove nomes; falha se este mount não sustenta fsync.
	if ficha.Sync() != nil {
		return Estado{}, ErrCustodia
	}
	return e, nil
}

// ComPasta valida o vínculo e conserva as travas da raiz e do slot durante a ação.
func ComPasta(raiz *os.Root, v Vinculo, modo int, acao func(*os.Root, *os.File) error) error {
	if !v.Valido() {
		return ErrVinculo
	}
	// A ordem global é raiz, depois slot. Não deixe o leitor tomar um slot
	// recém-criado antes do fixador, mesmo sem haver ali um pin utilizável.
	pai, err := Trancar(raiz, syscall.LOCK_SH)
	if err != nil {
		return err
	}
	defer pai.Close()
	pasta, err := AbrirDiretorio(raiz, v.IntencaoSHA256)
	if err != nil {
		return err
	}
	defer pasta.Close()
	ficha, err := Trancar(pasta, modo)
	if err != nil {
		return err
	}
	defer ficha.Close()
	return acao(pasta, ficha)
}
