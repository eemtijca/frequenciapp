// Persiste o seletor e os binários sob uma trava estável em Linux.
package geracoes

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"syscall"
)

const (
	nomeTrava    = "trava"
	nomeSelecao  = "selecao.json"
	limiteEstado = 8 << 10
)

var errArmazenamento = errors.New("armazenamento do supervisor inválido")

func proprietario(info os.FileInfo) (*syscall.Stat_t, bool) {
	st, ok := info.Sys().(*syscall.Stat_t)
	return st, ok && st.Uid == uint32(os.Geteuid())
}

func abrirRaiz(caminho string) (*os.Root, error) {
	r, err := os.OpenRoot(caminho)
	if err != nil {
		return nil, err
	}
	info, err := r.Stat(".")
	if err == nil {
		if _, ok := proprietario(info); ok && info.IsDir() && info.Mode().Perm() == 0700 &&
			info.Mode()&(os.ModeSetuid|os.ModeSetgid|os.ModeSticky) == 0 {
			return r, nil
		}
	}
	r.Close()
	return nil, errArmazenamento
}

func abrirRaizProva(caminho string) (*os.Root, error) {
	r, err := os.OpenRoot(caminho)
	if err != nil {
		return nil, err
	}
	info, err := r.Stat(".")
	if err == nil {
		if _, ok := proprietario(info); ok && info.IsDir() &&
			(info.Mode().Perm() == 0700 || info.Mode().Perm() == 0750) &&
			info.Mode()&(os.ModeSetuid|os.ModeSetgid|os.ModeSticky) == 0 {
			return r, nil
		}
	}
	r.Close()
	return nil, errArmazenamento
}

func abrirPrivado(raiz *os.Root, nome string) (*os.File, os.FileInfo, error) {
	f, err := raiz.OpenFile(nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil, err
	}
	info, err := f.Stat()
	if err == nil {
		if st, ok := proprietario(info); ok && info.Mode().IsRegular() &&
			info.Mode()&^0600 == 0 && info.Mode()&0400 != 0 && st.Nlink == 1 {
			return f, info, nil
		}
	}
	f.Close()
	return nil, nil, errArmazenamento
}

func lerPrivado(raiz *os.Root, nome string, limite int64) ([]byte, error) {
	f, info, err := abrirPrivado(raiz, nome)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if info.Size() <= 0 || info.Size() > limite {
		return nil, errArmazenamento
	}
	b, err := io.ReadAll(io.LimitReader(f, limite+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) != info.Size() {
		return nil, errArmazenamento
	}
	return b, nil
}

func sincronizarRaiz(raiz *os.Root) error {
	d, err := raiz.Open(".")
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

func (s *Supervisor) trancado(operacao func() error) error {
	f, info, err := abrirPrivado(s.raiz, nomeTrava)
	if err != nil {
		return fmt.Errorf("abrir trava: %w", err)
	}
	defer f.Close()
	// A trava dura até fechar o descritor, inclusive durante a prova independente.
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return ErrOcupado
		}
		return fmt.Errorf("adquirir trava: %w", err)
	}
	atual, err := s.raiz.Lstat(nomeTrava)
	if err != nil || !os.SameFile(info, atual) {
		return errArmazenamento
	}
	// Se o processo anterior parou após rename, não liberar uma seleção apenas
	// visível no cache sem antes tentar sincronizar sua entrada de diretório.
	if err := sincronizarRaiz(s.raiz); err != nil {
		return fmt.Errorf("sincronizar armazenamento: %w", err)
	}
	return operacao()
}

func publicar(raiz *os.Root, nome string, b []byte, modo os.FileMode) error {
	var aleatorio [16]byte
	rand.Read(aleatorio[:])
	temporario := ".selecao-" + hex.EncodeToString(aleatorio[:])
	f, err := raiz.OpenFile(temporario, os.O_WRONLY|os.O_CREATE|os.O_EXCL, modo)
	if err != nil {
		return err
	}
	defer raiz.Remove(temporario)
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	// O modo final não depende da umask do chamador.
	if err := f.Chmod(modo); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := raiz.Rename(temporario, nome); err != nil {
		return err
	}
	return sincronizarRaiz(raiz)
}

func nomeBinario(hash string) string { return "motor-" + hash }

func (s *Supervisor) preservarBinario(r *registro, b []byte) error {
	nome := nomeBinario(r.Manifesto.SHA256)
	atual, err := lerPrivado(s.raiz, nome, limiteBinario)
	if errors.Is(err, os.ErrNotExist) {
		return publicar(s.raiz, nome, b, 0400)
	}
	if err != nil || digest(atual) != r.Manifesto.SHA256 {
		return ErrRelease
	}
	return nil
}

func (s *Supervisor) conferirRegistro(r *registro) ([]byte, error) {
	if !s.politica.autentica(r) {
		return nil, ErrRelease
	}
	b, err := lerPrivado(s.raiz, nomeBinario(r.Manifesto.SHA256), limiteBinario)
	if err != nil || digest(b) != r.Manifesto.SHA256 {
		return nil, ErrRelease
	}
	return b, nil
}
