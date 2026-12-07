// Publica o catálogo de recuperação em diretório privado, sem sobrescrita.
package catalogo

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

var (
	errCatalogo = errors.New("catálogo de recuperação inválido")
	baseValida  = regexp.MustCompile(`^frequenciapp-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}$`)
	hexSHA256   = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

const (
	limiteRegistros = 10000
	limiteVarredura = limiteRegistros + 64
)

// ListarRegistros limita a releitura aos nomes de catálogo. A pasta de
// reservas, as reservas anteriores e os temporários não consomem vagas de
// catálogo. O teto da varredura continua contando todos os nomes.
func ListarRegistros(raiz *os.Root) ([]string, error) {
	return listarRegistros(raiz, limiteVarredura)
}

func listarRegistros(raiz *os.Root, teto int) ([]string, error) {
	d, err := raiz.Open(".")
	if err != nil {
		return nil, errCatalogo
	}
	defer d.Close()
	nomes, err := d.Readdirnames(teto + 1)
	if (err != nil && !errors.Is(err, io.EOF)) || len(nomes) > teto {
		return nil, errCatalogo
	}
	registros := nomes[:0]
	for _, nome := range nomes {
		if strings.HasSuffix(nome, ".catalogo.json") {
			registros = append(registros, nome)
		}
	}
	if len(registros) > limiteRegistros {
		return nil, errCatalogo
	}
	return registros, nil
}

// Custodiante mantém a raiz privada do catálogo. A publicação usa a trava
// operacional já adquirida pelo chamador; não readquire a trava.
type Custodiante struct {
	raiz    *os.Root
	uid     uint32
	escrita bool
}

func Abrir(diretorio string, uid uint32) (*Custodiante, error) {
	if !filepath.IsAbs(diretorio) || filepath.Clean(diretorio) != diretorio {
		return nil, errCatalogo
	}
	r, err := os.OpenRoot(diretorio)
	if err != nil {
		return nil, errCatalogo
	}
	i, err := r.Stat(".")
	if err != nil {
		_ = r.Close()
		return nil, errCatalogo
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || !i.IsDir() || i.Mode().Perm() != 0700 || st.Uid != uid {
		_ = r.Close()
		return nil, errCatalogo
	}
	return &Custodiante{raiz: r, uid: uid}, nil
}

func (c *Custodiante) Fechar() error {
	if c == nil || c.raiz == nil {
		return nil
	}
	return c.raiz.Close()
}

// PublicarIntegral grava um registro novo, sincroniza arquivo e diretório,
// relê os bytes e devolve o digest do catálogo vinculado à intenção.
func (c *Custodiante) PublicarIntegral(ctx context.Context, a rotina.Adocao, cat rotina.CatalogoDropbox, intencaoSHA256 string) (string, error) {
	if c == nil || c.raiz == nil || !c.escrita || ctx == nil || ctx.Err() != nil || !hexSHA256.MatchString(intencaoSHA256) || !catalogoValido(cat) {
		return "", errCatalogo
	}
	b, err := registroCatalogo(intencaoSHA256, cat)
	if err != nil {
		return "", errCatalogo
	}
	if err := publicarIntegral(c.raiz, cat.Conjunto.Base, b); err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256(b)), nil
}

func registroCatalogo(intencaoSHA256 string, cat rotina.CatalogoDropbox) ([]byte, error) {
	return json.Marshal(registroPersistido{Versao: 1, IntencaoSHA256: intencaoSHA256, Catalogo: cat})
}

// MembroRecibo confere o envelope canônico e retorna a referência a verificar.
// Essa referência não comprova a leitura ou a integridade do arquivo.
func MembroRecibo(nome, intencaoSHA256 string, b []byte) (espelho.Membro, bool) {
	registro, ok := decodificarRegistro(nome, b)
	if !ok || registro.IntencaoSHA256 != intencaoSHA256 {
		return espelho.Membro{}, false
	}
	return membroRecibo(registro.Catalogo)
}

type registroPersistido struct {
	Versao         int
	IntencaoSHA256 string
	Catalogo       rotina.CatalogoDropbox
}

func decodificarRegistro(nome string, b []byte) (registroPersistido, bool) {
	var r registroPersistido
	if json.Unmarshal(b, &r) != nil || r.Versao != 1 || !hexSHA256.MatchString(r.IntencaoSHA256) ||
		!catalogoValido(r.Catalogo) || nome != r.Catalogo.Conjunto.Base+".catalogo.json" {
		return registroPersistido{}, false
	}
	canonico, err := registroCatalogo(r.IntencaoSHA256, r.Catalogo)
	if err != nil || !bytes.Equal(b, canonico) {
		return registroPersistido{}, false
	}
	return r, true
}

func catalogoValido(c rotina.CatalogoDropbox) bool {
	if c.Conjunto.Base != c.Manifesto.Base || !c.Manifesto.Valido() || !c.Manifesto.DestinoValido() {
		return false
	}
	_, ok := membroRecibo(c)
	return ok
}

func membroRecibo(c rotina.CatalogoDropbox) (espelho.Membro, bool) {
	for _, m := range c.Manifesto.Membros {
		if m.Nome == c.Manifesto.Base+".confirmado.json" {
			return m, c.Conjunto.ReciboSHA256 == m.SHA256
		}
	}
	return espelho.Membro{}, false
}

// publicarIntegral publica por temporário sincronizado e link exclusivo.
// O nome final nunca recebe escrita parcial; outro registro no mesmo nome
// não é substituído.
func publicarIntegral(raiz *os.Root, base string, b []byte) error {
	return publicarIntegralSobGuarda(raiz, base, b, nil)
}

func publicarIntegralSobGuarda(raiz *os.Root, base string, b []byte, antesDoLink func() error) error {
	var aleatorio [8]byte
	if _, err := rand.Read(aleatorio[:]); err != nil {
		return errCatalogo
	}
	tmp := "." + base + ".tmp-" + hex.EncodeToString(aleatorio[:])
	f, err := raiz.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return errCatalogo
	}
	publicado := false
	defer func() {
		_ = f.Close()
		if !publicado {
			_ = raiz.Remove(tmp)
		}
	}()
	if n, err := f.Write(b); err != nil || n != len(b) {
		return errCatalogo
	}
	if err := f.Sync(); err != nil {
		return errCatalogo
	}
	if err := f.Close(); err != nil {
		return errCatalogo
	}
	if antesDoLink != nil && antesDoLink() != nil {
		return errCatalogo
	}
	nome := base + ".catalogo.json"
	if err := raiz.Link(tmp, nome); err != nil {
		return errCatalogo
	}
	if err := raiz.Remove(tmp); err != nil {
		return errCatalogo
	}
	d, err := raiz.Open(".")
	if err != nil || d.Sync() != nil {
		_ = d.Close()
		return errCatalogo
	}
	_ = d.Close()
	lido, err := raiz.OpenFile(nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return errCatalogo
	}
	defer lido.Close()
	conteudo, err := io.ReadAll(io.LimitReader(lido, int64(len(b))+1))
	if err != nil || !bytes.Equal(conteudo, b) {
		return errCatalogo
	}
	publicado = true
	return nil
}
