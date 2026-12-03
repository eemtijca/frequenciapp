// Mantém os membros verificados da recuperação sob custódia durante a tentativa.
package recuperacao

import (
	"os"
	"syscall"
)

type membroCustodiado struct {
	nome    string
	arquivo *os.File
	info    os.FileInfo
}

// Custodia fixa o diretório e os membros de um conjunto privado, sob a trava
// operacional. Não substitui a releitura dos bytes nem a exclusão de escritores
// externos pelo supervisor. Deve permanecer aberta até recolher o aplicador.
type Custodia struct {
	caminho, base  string
	raiz, conjunto *os.Root
	membros        []membroCustodiado
}

func Custodiar(i Insumos, v Vinculo) (*Custodia, error) {
	if !v.Valido() {
		return nil, ErrBackup
	}
	raiz, err := os.OpenRoot(i.Diretorio)
	if err != nil {
		return nil, ErrBackup
	}
	c := &Custodia{caminho: i.Diretorio, base: v.Base, raiz: raiz}
	concluir := false
	defer func() {
		if !concluir {
			c.Fechar()
		}
	}()
	c.conjunto, err = raiz.OpenRoot(v.Base)
	if err != nil {
		return nil, ErrBackup
	}
	dump := v.Base + ".dump.gpg"
	if i.Age {
		dump = v.Base + ".dump.age"
	}
	for _, nome := range []string{v.Base + ".confirmado.json", dump + ".sha256", dump} {
		f, err := c.conjunto.OpenFile(nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
		if err != nil {
			return nil, ErrBackup
		}
		info, err := f.Stat()
		c.membros = append(c.membros, membroCustodiado{nome, f, info})
		if err != nil {
			return nil, ErrBackup
		}
	}
	if err := c.Conferir(); err != nil {
		return nil, err
	}
	concluir = true
	return c, nil
}

// Conferir exige que os mesmos descritores ainda correspondam aos nomes
// privados. O ctime detecta alteração no inode, inclusive com mtime preservado.
func (c *Custodia) Conferir() error {
	raiz, err := os.Lstat(c.caminho)
	if err != nil || !mesmoDiretorio(c.raiz, raiz) {
		return ErrBackup
	}
	pasta, err := c.raiz.Lstat(c.base)
	if err != nil || !mesmoDiretorio(c.conjunto, pasta) {
		return ErrBackup
	}
	for _, m := range c.membros {
		atual, err := c.conjunto.Lstat(m.nome)
		if err != nil || !mesmoMembro(m.info, atual) {
			return ErrBackup
		}
	}
	return nil
}

func (c *Custodia) Fechar() {
	for _, m := range c.membros {
		m.arquivo.Close()
	}
	if c.conjunto != nil {
		c.conjunto.Close()
	}
	c.raiz.Close()
}

func mesmoDiretorio(r *os.Root, info os.FileInfo) bool {
	atual, err := r.Stat(".")
	st, ok := info.Sys().(*syscall.Stat_t)
	return err == nil && ok && info.Mode() == os.ModeDir|0700 && st.Uid == uint32(os.Geteuid()) && os.SameFile(atual, info)
}

func mesmoMembro(a, b os.FileInfo) bool {
	x, xx := a.Sys().(*syscall.Stat_t)
	y, yy := b.Sys().(*syscall.Stat_t)
	return xx && yy && b.Mode() == 0600 && b.Size() > 0 && y.Uid == uint32(os.Geteuid()) && y.Nlink == 1 &&
		os.SameFile(a, b) && x.Ctim == y.Ctim && a.Size() == b.Size()
}
