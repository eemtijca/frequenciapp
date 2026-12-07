// Adquire o flock do inode já provisionado pelo controlador legado em Linux.
package execucao

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

type trava struct {
	caminho string
	nome    string
	raiz    os.FileInfo
	arquivo os.FileInfo
}

func caminhoCanonico(caminho string) bool {
	return filepath.IsAbs(caminho) && caminho != "/" && filepath.Clean(caminho) == caminho
}

func dono(info os.FileInfo) *syscall.Stat_t { return info.Sys().(*syscall.Stat_t) }

func diretorioPrivado(info os.FileInfo) bool {
	return info.Mode() == os.ModeDir|0700 && dono(info).Uid == uint32(os.Geteuid())
}

func diretorioCompartilhadoCom(info os.FileInfo, uid uint32) bool {
	if info.Mode() != os.ModeDir|0750 {
		return false
	}
	return dono(info).Uid == 0 || dono(info).Uid == uid
}

// Abre componentes um por vez, sem aceitar atalhos ou ancestrais que um
// operador alheio possa trocar. Um ancestral como /tmp pode ser sticky.
func abrirRaizPrivada(caminho string) (*os.Root, os.FileInfo, error) {
	return abrirRaizPrivadaCom(caminho, false)
}

func abrirRaizPrivadaCom(caminho string, journalCompartilhado bool) (*os.Root, os.FileInfo, error) {
	r, err := os.OpenRoot("/")
	if err != nil {
		return nil, nil, err
	}
	var info os.FileInfo
	for _, componente := range strings.Split(caminho[1:], "/") {
		novo, observado, err := abrirDiretorio(r, componente)
		r.Close()
		if err != nil {
			return nil, nil, err
		}
		r, info = novo, observado
		modo, uid := info.Mode(), dono(info).Uid
		if (uid != 0 && uid != uint32(os.Geteuid())) || (modo.Perm()&0022 != 0 && modo&os.ModeSticky == 0) {
			r.Close()
			return nil, nil, os.ErrPermission
		}
	}
	if !diretorioPrivado(info) && !(journalCompartilhado && info.Mode() == os.ModeDir|0750 &&
		(dono(info).Uid == 0 || dono(info).Uid == uint32(os.Geteuid()))) {
		r.Close()
		return nil, nil, os.ErrPermission
	}
	return r, info, nil
}

func abrirDiretorio(r *os.Root, nome string) (*os.Root, os.FileInfo, error) {
	antes, err := r.Lstat(nome)
	if err != nil {
		return nil, nil, err
	}
	if !antes.IsDir() {
		return nil, nil, os.ErrInvalid
	}
	d, err := r.OpenRoot(nome)
	if err != nil {
		return nil, nil, err
	}
	info, err := d.Stat(".")
	if err != nil || !os.SameFile(antes, info) {
		d.Close()
		return nil, nil, os.ErrInvalid
	}
	return d, info, nil
}

func arquivoPrivado(info os.FileInfo) bool {
	st := dono(info)
	return info.Mode() == 0600 && st.Uid == uint32(os.Geteuid()) && st.Nlink == 1
}

func abrirArquivoPrivado(r *os.Root, nome string) (*os.File, os.FileInfo, error) {
	return AbrirArquivoLeitura(r, nome, nil)
}

func conhecerTrava(caminho, alvo string) (trava, error) {
	nome := "operacoes-" + alvo + ".lock"
	r, raiz, err := abrirRaizPrivada(caminho)
	if err != nil {
		return trava{}, fmt.Errorf("%w: raiz de travas: %v", ErrTrava, err)
	}
	defer r.Close()
	f, info, err := abrirArquivoPrivado(r, nome)
	if err != nil {
		return trava{}, fmt.Errorf("%w: arquivo de trava: %v", ErrTrava, err)
	}
	f.Close()
	return trava{caminho: caminho, nome: nome, raiz: raiz, arquivo: info}, nil
}

func (t trava) conferir() error {
	r, raiz, err := abrirRaizPrivada(t.caminho)
	if err != nil {
		return ErrTrava
	}
	defer r.Close()
	atual, err := r.Lstat(t.nome)
	if err != nil || !os.SameFile(raiz, t.raiz) || !os.SameFile(atual, t.arquivo) || !arquivoPrivado(atual) {
		return ErrTrava
	}
	return nil
}

func (t trava) adquirir(ctx context.Context) (*os.File, error) {
	r, raiz, err := abrirRaizPrivada(t.caminho)
	if err != nil {
		return nil, ErrTrava
	}
	defer r.Close()
	if !os.SameFile(raiz, t.raiz) {
		return nil, ErrTrava
	}
	f, info, err := abrirArquivoPrivado(r, t.nome)
	if err != nil {
		return nil, ErrTrava
	}
	if !os.SameFile(info, t.arquivo) {
		f.Close()
		return nil, ErrTrava
	}
	for {
		if err = ctx.Err(); err != nil {
			break
		}
		err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if !errors.Is(err, syscall.EINTR) {
			break
		}
	}
	if errors.Is(err, syscall.EWOULDBLOCK) {
		err = ErrOcupado
	}
	if err != nil {
		f.Close()
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if errors.Is(err, ErrOcupado) {
			return nil, err
		}
		return nil, ErrTrava
	}
	if err := t.conferir(); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}
