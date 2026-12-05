// Limita o consumidor ao pin em aberto, projetado em mounts somente leitura.
package custodiadigital

import (
	"os"
	"path/filepath"
	"syscall"
)

// Leitura não fornece operações de escrita. O lançador deve excluir outros
// caminhos graváveis, descritores herdados e a capacidade de remontagem.
type Leitura struct {
	c       *Custodia
	caminho string
	info    os.FileInfo
}

const stReadonly = 1 // ST_RDONLY (statvfs Linux).

func mountSomenteLeitura(f *os.File) bool {
	var fs syscall.Statfs_t
	return syscall.Fstatfs(int(f.Fd()), &fs) == nil && fs.Flags&stReadonly != 0
}

func AbrirLeitura(caminho string) (*Leitura, error) {
	if real, err := filepath.EvalSymlinks(caminho); err != nil || real != caminho {
		return nil, erroCustodia
	}
	c, err := Abrir(caminho)
	if err != nil {
		return nil, err
	}
	f, err := c.raiz.Open(".")
	if err != nil {
		c.Close()
		return nil, erroCustodia
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil || !mountSomenteLeitura(f) || !mesmoNome(caminho, i) {
		c.Close()
		return nil, erroCustodia
	}
	return &Leitura{c, caminho, i}, nil
}

func (l *Leitura) Close() error { return l.c.Close() }

func (l *Leitura) Identidade() (dev, ino uint64) {
	s := l.info.Sys().(*syscall.Stat_t)
	return uint64(s.Dev), s.Ino
}

func mesmoNome(caminho string, i os.FileInfo) bool {
	j, err := os.Lstat(caminho)
	return err == nil && privado(j, true) && os.SameFile(i, j)
}

// ComPinAberto relê o pin e seus membros e impede Concluir pelo custodiante
// durante uso. A guarda entregue a uso pode ser chamada repetidamente, de
// forma síncrona e apenas durante a chamada, inclusive antes do COMMIT.
func (l *Leitura) ComPinAberto(v Vinculo, uso func(conferir func() error) error) error {
	if uso == nil {
		return erroCustodia
	}
	return l.c.comPasta(v, syscall.LOCK_SH, func(pasta *os.Root, ficha *os.File) error {
		i, err := ficha.Stat()
		if err != nil {
			return erroCustodia
		}
		conferir := func() error {
			var fs syscall.Statfs_t
			if !mesmoNome(l.caminho, l.info) || syscall.Statfs(l.caminho, &fs) != nil || fs.Flags&stReadonly == 0 ||
				!mesmoNome(filepath.Join(l.caminho, v.IntencaoSHA256), i) || !mountSomenteLeitura(ficha) {
				return erroCustodia
			}
			e, err := consultar(pasta, ficha, v, true)
			if err != nil || e.Desfecho != nil {
				return erroCustodia
			}
			return nil
		}
		if err := conferir(); err != nil {
			return err
		}
		return uso(conferir)
	})
}
