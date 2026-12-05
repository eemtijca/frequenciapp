// Confere identidade, montagem e bytes dos arquivos no armazenamento privado.
package retencao

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

// Dev e Inode sozinhos não distinguem um bind na mesma partição.
type identidadeLocal struct{ Dev, Inode, Montagem uint64 }

type membroLocal struct {
	Identidade identidadeLocal
	Tamanho    int64
	Mtime      syscall.Timespec
	Ctime      syscall.Timespec
}

type conjuntoLocal struct {
	Conjunto  Conjunto
	Diretorio identidadeLocal
	Membros   []membroLocal
}

type diretorioLocal struct {
	r  *os.Root
	f  *os.File
	id identidadeLocal
}

func ausente(r *os.Root, nome string) bool {
	_, err := r.Lstat(nome)
	return errors.Is(err, os.ErrNotExist)
}

func montagem(f *os.File) (uint64, error) {
	info, err := os.Open(fmt.Sprintf("/proc/self/fdinfo/%d", f.Fd()))
	if err != nil {
		return 0, err
	}
	defer info.Close()
	linhas := bufio.NewScanner(io.LimitReader(info, 4096))
	for linhas.Scan() {
		if id, ok := strings.CutPrefix(linhas.Text(), "mnt_id:\t"); ok {
			return strconv.ParseUint(id, 10, 64)
		}
	}
	return 0, errArmazenamento
}

func caminhoNoDescritor(f *os.File, nome string) string {
	return fmt.Sprintf("/proc/self/fd/%d/%s", f.Fd(), nome)
}

func identidade(f *os.File, i os.FileInfo) (identidadeLocal, error) {
	m, err := montagem(f)
	if err != nil || m == 0 {
		return identidadeLocal{}, errArmazenamento
	}
	st := i.Sys().(*syscall.Stat_t)
	return identidadeLocal{uint64(st.Dev), uint64(st.Ino), m}, nil
}

func privado(i os.FileInfo, modo os.FileMode) bool {
	return i.Mode() == modo && i.Sys().(*syscall.Stat_t).Uid == uint32(os.Geteuid())
}

func abrirDiretorioLocal(pai *os.Root, nome string, mnt uint64) (*diretorioLocal, error) {
	antes, err := pai.Lstat(nome)
	if err != nil || !privado(antes, os.ModeDir|0700) {
		return nil, errArmazenamento
	}
	r, err := pai.OpenRoot(nome)
	if err != nil {
		return nil, errArmazenamento
	}
	f, err := r.Open(".")
	if err != nil {
		r.Close()
		return nil, errArmazenamento
	}
	d := &diretorioLocal{r: r, f: f}
	i, err := f.Stat()
	if err == nil && privado(i, os.ModeDir|0700) && os.SameFile(antes, i) {
		d.id, err = identidade(f, i)
		if err == nil && (mnt == 0 || d.id.Montagem == mnt) && d.vigente() {
			return d, nil
		}
	}
	d.fechar()
	return nil, errArmazenamento
}

func (d *diretorioLocal) fechar() { d.f.Close(); d.r.Close() }

// O descritor permanece preso ao inode; a observação pelo nome também precisa
// continuar apontando ao mesmo objeto, inclusive depois da sincronização.
func (d *diretorioLocal) vigente() bool {
	nome := filepath.Clean(d.r.Name())
	if nome == "/" || !filepath.IsAbs(nome) {
		return false
	}
	f, err := os.OpenFile(nome, os.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return false
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil || !privado(i, os.ModeDir|0700) {
		return false
	}
	atual, err := identidade(f, i)
	return err == nil && atual == d.id
}

func (d *diretorioLocal) abrirConjunto(c Conjunto) (*diretorioLocal, error) {
	s, err := abrirDiretorioLocal(d.r, c.Base, d.id.Montagem)
	if err != nil {
		return nil, err
	}
	// Uma pasta selecionada nunca pode carregar nomes alheios ao recibo.
	nomes, err := s.f.Readdirnames(len(c.Membros) + 1)
	if (err != nil && err != io.EOF) || len(nomes) != len(c.Membros) {
		s.fechar()
		return nil, errArmazenamento
	}
	return s, nil
}

func (d *diretorioLocal) observarConjunto(ctx context.Context, c Conjunto) (conjuntoLocal, error) {
	s, err := d.abrirConjunto(c)
	if err != nil {
		return conjuntoLocal{}, err
	}
	defer s.fechar()
	vistos := make([]membroLocal, 0, len(c.Membros))
	for _, a := range c.Membros {
		m, err := s.conferirMembro(ctx, a, true)
		if err != nil {
			return conjuntoLocal{}, err
		}
		vistos = append(vistos, m)
	}
	return conjuntoLocal{c, s.id, vistos}, nil
}

func (d *diretorioLocal) conferirConjunto(ctx context.Context, c conjuntoLocal) error {
	s, err := d.abrirConjunto(c.Conjunto)
	if err != nil {
		return err
	}
	defer s.fechar()
	if s.id != c.Diretorio {
		return errArmazenamento
	}
	for i, a := range c.Conjunto.Membros {
		m, err := s.conferirMembro(ctx, a, false)
		if err != nil || m != c.Membros[i] {
			return errArmazenamento
		}
	}
	return nil
}

func arquivoLocal(i os.FileInfo, limite int64) bool {
	return privado(i, 0600) && i.Sys().(*syscall.Stat_t).Nlink == 1 && i.Size() > 0 && i.Size() <= limite
}

func (d *diretorioLocal) conferirMembro(ctx context.Context, a Artefato, lerBytes bool) (membroLocal, error) {
	var zero membroLocal
	limite, ok := limites.DeNome(a.Nome)
	if err := ctx.Err(); err != nil {
		return zero, err
	}
	if !ok {
		return zero, errArmazenamento
	}
	antes, err := d.r.Lstat(a.Nome)
	if err != nil || !arquivoLocal(antes, limite) {
		return zero, errArmazenamento
	}
	f, err := d.r.OpenFile(a.Nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return zero, errArmazenamento
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil || !arquivoLocal(i, limite) || !os.SameFile(antes, i) {
		return zero, errArmazenamento
	}
	id, err := identidade(f, i)
	if err != nil || id.Montagem != d.id.Montagem {
		return zero, errArmazenamento
	}
	st := i.Sys().(*syscall.Stat_t)
	m := membroLocal{id, i.Size(), st.Mtim, st.Ctim}
	if lerBytes {
		limitada := &io.LimitedReader{R: leituraLocal{ctx, f}, N: m.Tamanho + 1}
		h := sha256.New()
		n, err := io.Copy(h, limitada)
		if err != nil || n != m.Tamanho || hex.EncodeToString(h.Sum(nil)) != a.SHA256 {
			return zero, errArmazenamento
		}
	}
	depois, err := d.r.Lstat(a.Nome)
	if err != nil || !arquivoLocal(depois, limite) || !os.SameFile(i, depois) {
		return zero, errArmazenamento
	}
	st = depois.Sys().(*syscall.Stat_t)
	if m != (membroLocal{id, depois.Size(), st.Mtim, st.Ctim}) {
		return zero, errArmazenamento
	}
	return m, nil
}

type leituraLocal struct {
	ctx context.Context
	f   *os.File
}

func (l leituraLocal) Read(b []byte) (int, error) {
	if err := l.ctx.Err(); err != nil {
		return 0, err
	}
	return l.f.Read(b)
}
