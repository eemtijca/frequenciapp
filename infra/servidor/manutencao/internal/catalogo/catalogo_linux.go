// Publica o catálogo de recuperação em diretório privado, sem sobrescrita.
package catalogo

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

var (
	errCatalogo = errors.New("catálogo de recuperação inválido")
	baseValida  = regexp.MustCompile(`^frequenciapp-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}$`)
)

// Custodiante mantém a raiz privada do catálogo. A publicação usa a trava
// operacional já adquirida pelo chamador; não readquire a trava.
type Custodiante struct {
	raiz *os.Root
	uid  uint32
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
	st, ok := i.Sys().(*syscall.Stat_t)
	if err != nil || !ok || !i.IsDir() || i.Mode().Perm() != 0700 || st.Uid != uid {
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
// relê os bytes e devolve o digest do catálogo vinculado à adoção.
func (c *Custodiante) PublicarIntegral(ctx context.Context, a rotina.Adocao, cat rotina.CatalogoDropbox) (string, error) {
	if c == nil || c.raiz == nil || ctx == nil || ctx.Err() != nil || !cat.Manifesto.Valido() ||
		!baseValida.MatchString(cat.Conjunto.Base) || cat.Conjunto.Base != cat.Manifesto.Base {
		return "", errCatalogo
	}
	b, err := json.Marshal(cat)
	if err != nil {
		return "", errCatalogo
	}
	nome := cat.Conjunto.Base + ".catalogo.json"
	f, err := c.raiz.OpenFile(nome, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return "", errCatalogo
	}
	if _, werr := f.Write(b); werr != nil {
		_ = f.Close()
		return "", errCatalogo
	}
	if serr, cerr := f.Sync(), f.Close(); serr != nil || cerr != nil {
		return "", errCatalogo
	}
	// A releitura prova que o registro publicado é exatamente o catálogo
	// conferido e que o digest devolvido corresponde ao desfecho.
	lido, err := c.raiz.OpenFile(nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return "", errCatalogo
	}
	defer lido.Close()
	conteudo, err := io.ReadAll(io.LimitReader(lido, int64(len(b))+1))
	if err != nil || !bytes.Equal(conteudo, b) {
		return "", errCatalogo
	}
	d, err := c.raiz.Open(".")
	if err != nil || d.Sync() != nil {
		return "", errCatalogo
	}
	_ = d.Close()
	return cat.SHA256(a), nil
}
