// Confere o descritor de metadados e a leitura de arquivos privados no Linux.
package execucao

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestAbrirArquivoLeituraValidaAntesDeLer(t *testing.T) {
	dir := t.TempDir()
	r, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	const conteudo = "somente dados sintéticos"
	if err := os.WriteFile(filepath.Join(dir, "regular"), []byte(conteudo), 0600); err != nil {
		t.Fatal(err)
	}
	for _, aceita := range []bool{false, true} {
		var fixado os.FileInfo
		f, i, err := AbrirArquivoLeitura(r, "regular", func(pino *os.File, observado os.FileInfo) bool {
			flags, _, errno := syscall.Syscall(syscall.SYS_FCNTL, pino.Fd(), syscall.F_GETFL, 0)
			if errno != 0 || flags&oPath == 0 {
				t.Fatalf("A validação precisa ocorrer sobre um descritor O_PATH: flags=%#x, errno=%v", flags, errno)
			}
			fixado = observado
			return aceita
		})
		if f != nil {
			defer f.Close()
		}
		if !aceita {
			if !errors.Is(err, os.ErrInvalid) || fixado == nil || f != nil {
				t.Fatalf("Validação recusada não entrega descritor de leitura: %v", err)
			}
			continue
		}
		if err != nil || fixado == nil || !os.SameFile(fixado, i) {
			t.Fatalf("A leitura deve usar o inode fixado: %v", err)
		}
		b, err := io.ReadAll(f)
		if err != nil || string(b) != conteudo {
			t.Fatalf("Bytes inesperados: %q, %v", b, err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "reserva"), []byte(conteudo), 0600); err != nil {
		t.Fatal(err)
	}
	f, _, err := AbrirArquivoLeitura(r, "regular", func(_ *os.File, _ os.FileInfo) bool {
		if err := os.Rename(filepath.Join(dir, "reserva"), filepath.Join(dir, "regular")); err != nil {
			t.Fatal(err)
		}
		return true
	})
	if f != nil {
		f.Close()
	}
	if !errors.Is(err, os.ErrInvalid) || f != nil {
		t.Fatalf("Substituir a entrada durante a validação deve invalidar a leitura: %v", err)
	}
	if err := syscall.Mkfifo(filepath.Join(dir, "fila"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("regular", filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	for _, nome := range []string{"fila", "link"} {
		f, _, err := AbrirArquivoLeitura(r, nome, func(*os.File, os.FileInfo) bool {
			t.Fatal("Um objeto não regular chegou à validação de leitura.")
			return false
		})
		if f != nil {
			f.Close()
		}
		if !errors.Is(err, os.ErrPermission) || f != nil {
			t.Fatalf("%s deve ser recusado sem abrir conteúdo: %v", nome, err)
		}
	}
}
