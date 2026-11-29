// Transporta bytes com rclone local e usa operações Linux confinadas ao diretório aprovado.
package espelho

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

var (
	erroRaiz   = errors.New("Diretório privado do espelho ou estágio não comprovado.")
	erroEscopo = errors.New("Destino do espelho ou manifesto divergente.")
	erroMembro = errors.New("Arquivo ausente, não regular, sem privacidade ou de tamanho divergente.")
	erroBytes  = errors.New("Transferência local não concluída com o tamanho e o SHA-256 esperados.")
)

const prazo = 5 * time.Minute

// Local é o único backend aceito. Seus métodos exigem a trava cooperativa do
// chamador e diretórios pais sob controle da mesma autoridade.
type Local struct {
	binario, destino string
	raiz             *os.Root
	identidade       os.FileInfo
}

// AbrirLocal fixa a identidade de um diretório existente, absoluto e privado.
// binario é o caminho absoluto do executável rclone confiável.
func AbrirLocal(binario, destino string) (*Local, error) {
	if !absoluto(binario) {
		return nil, errors.New("Caminho absoluto do rclone não informado.")
	}
	i, err := os.Stat(binario)
	if err != nil || !i.Mode().IsRegular() || i.Mode().Perm()&0111 == 0 {
		return nil, errors.New("Executável rclone indisponível.")
	}
	raiz, id, err := abrirDiretorio(destino)
	if err != nil {
		return nil, err
	}
	return &Local{binario: binario, destino: destino, raiz: raiz, identidade: id}, nil
}

// Close libera o descritor do destino fixado.
func (l *Local) Close() error { return l.raiz.Close() }

func absoluto(c string) bool {
	return filepath.IsAbs(c) && filepath.Clean(c) == c && c != "/"
}

func privado(info os.FileInfo, modo os.FileMode) bool {
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && st.Uid == uint32(os.Geteuid()) && info.Mode().Perm() == modo
}

func abrirDiretorio(caminho string) (*os.Root, os.FileInfo, error) {
	if !absoluto(caminho) {
		return nil, nil, erroRaiz
	}
	fd, err := syscall.Open(caminho, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, nil, erroRaiz
	}
	f := os.NewFile(uintptr(fd), "diretório privado")
	defer f.Close()
	i, err := f.Stat()
	if err != nil || !i.IsDir() || !privado(i, 0700) || !sistemaLocal(fd) {
		return nil, nil, erroRaiz
	}
	raiz, err := os.OpenRoot("/proc/self/fd/" + strconv.Itoa(fd))
	if err != nil {
		return nil, nil, erroRaiz
	}
	return raiz, i, nil
}

func sistemaLocal(fd int) bool {
	var fs syscall.Statfs_t
	if syscall.Fstatfs(fd, &fs) != nil {
		return false
	}
	switch uint32(fs.Type) {
	case 0x01021994, 0xef53, 0x58465342, 0x9123683e: // tmpfs, ext, XFS, Btrfs
		return true
	default:
		return false
	}
}

func (l *Local) destinoAtual() bool {
	return mesmoDiretorio(l.destino, l.identidade)
}

func mesmoDiretorio(caminho string, id os.FileInfo) bool {
	i, err := os.Lstat(caminho)
	return err == nil && i.IsDir() && privado(i, 0700) && os.SameFile(i, id)
}

func (l *Local) exigirEscopo(m Manifesto) ([]Membro, error) {
	if l == nil || l.raiz == nil || m.Destino != l.destino || !l.destinoAtual() {
		return nil, erroEscopo
	}
	ordem, ok := m.ordenar()
	if !ok {
		return nil, erroEscopo
	}
	return ordem, nil
}

type saidaLimitada struct {
	destino io.Writer
	total   int64
	limite  int64
}

func (s *saidaLimitada) Write(p []byte) (int, error) {
	if int64(len(p)) > s.limite-s.total {
		return 0, erroBytes
	}
	n, err := s.destino.Write(p)
	s.total += int64(n)
	return n, err
}

func (l *Local) transferir(ctx context.Context, raiz *os.Root, m Membro, destino io.Writer) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	f, err := raiz.OpenFile(m.Nome, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return erroMembro
	}
	defer f.Close()
	antes, err := f.Stat()
	if err != nil || !antes.Mode().IsRegular() || !privado(antes, 0600) || antes.Size() != m.Bytes {
		return erroMembro
	}
	soma := sha256.New()
	saida := &saidaLimitada{destino: io.MultiWriter(destino, soma), limite: m.Bytes}
	// O único link seguido pelo rclone é o descritor já validado, não um nome do backup.
	cmd := exec.CommandContext(ctx, l.binario, "cat", "--config=/dev/null", "--retries=1", "--low-level-retries=1",
		"--count="+strconv.FormatInt(m.Bytes+1, 10), ":local,copy_links=true:/proc/self/fd/3")
	cmd.Env = []string{"HOME=/nonexistent", "XDG_CONFIG_HOME=/nonexistent", "XDG_CACHE_HOME=/nonexistent"}
	cmd.Dir = "/"
	cmd.ExtraFiles = []*os.File{f}
	cmd.Stdout = saida
	cmd.WaitDelay = time.Second
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return erroBytes
	}
	depois, err := raiz.Lstat(m.Nome)
	if err != nil || !os.SameFile(antes, depois) || depois.Size() != antes.Size() || !depois.ModTime().Equal(antes.ModTime()) ||
		!privado(depois, 0600) || saida.total != m.Bytes || fmt.Sprintf("%x", soma.Sum(nil)) != m.SHA256 {
		return erroBytes
	}
	return ctx.Err()
}

func (l *Local) conferir(ctx context.Context, membros []Membro) error {
	for _, m := range membros {
		if err := l.transferir(ctx, l.raiz, m, io.Discard); err != nil {
			return fmt.Errorf("Espelho: %s: %w", m.Nome, err)
		}
	}
	if !l.destinoAtual() {
		return erroEscopo
	}
	return ctx.Err()
}

// Verificar relê todos os bytes do conjunto, sem escrita, retenção ou restauração.
func (l *Local) Verificar(ctx context.Context, m Manifesto) error {
	membros, err := l.exigirEscopo(m)
	if err != nil {
		return err
	}
	ctx, cancelar := context.WithTimeout(ctx, prazo)
	defer cancelar()
	return l.conferir(ctx, membros)
}
