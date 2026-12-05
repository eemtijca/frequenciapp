// Limita o consumidor ao pin em aberto, projetado em mounts somente leitura.
package custodiapin

import (
	"os"
	"path/filepath"
	"syscall"
)

// Leitura não fornece operações de escrita. O lançador deve excluir outros
// caminhos graváveis, descritores herdados e a capacidade de remontagem.
type Leitura struct {
	raiz    *os.Root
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
		return nil, ErrCustodia
	}
	raiz, err := AbrirRaiz(caminho)
	if err != nil {
		return nil, err
	}
	f, err := raiz.Open(".")
	if err != nil {
		raiz.Close()
		return nil, ErrCustodia
	}
	defer f.Close()
	i, err := f.Stat()
	if err != nil || !mountSomenteLeitura(f) || !mesmoNome(caminho, i) {
		raiz.Close()
		return nil, ErrCustodia
	}
	return &Leitura{raiz, caminho, i}, nil
}

func (l *Leitura) Close() error { return l.raiz.Close() }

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
		return ErrCustodia
	}
	return ComPasta(l.raiz, v, syscall.LOCK_SH, func(pasta *os.Root, ficha *os.File) error {
		i, err := ficha.Stat()
		if err != nil {
			return ErrCustodia
		}
		conferir := func() error {
			var fs syscall.Statfs_t
			if !mesmoNome(l.caminho, l.info) || syscall.Statfs(l.caminho, &fs) != nil || fs.Flags&stReadonly == 0 ||
				!mesmoNome(filepath.Join(l.caminho, v.IntencaoSHA256), i) || !mountSomenteLeitura(ficha) {
				return ErrCustodia
			}
			e, err := Consultar(pasta, ficha, v, true)
			if err != nil || e.Desfecho != nil {
				return ErrCustodia
			}
			return nil
		}
		if err := conferir(); err != nil {
			return err
		}
		return uso(conferir)
	})
}
