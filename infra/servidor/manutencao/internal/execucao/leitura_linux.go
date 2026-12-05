// Reutiliza a trava comum para observações síncronas sem abrir um motor de escrita.
package execucao

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

// ComTravaLeitura usa o inode operacional cadastrado pelo supervisor, sem
// criar arquivos nem sincronizar o journal. O observacao é síncrono, coopera
// com o cancelamento e deve terminar toda a leitura antes de retornar.
func ComTravaLeitura(ctx context.Context, raiz, alvo string, adotada IdentidadeArquivo, observar func() error) error {
	if ctx == nil || !caminhoCanonico(raiz) || !hashValido(alvo) || observar == nil {
		return ErrConfiguracao
	}
	if adotada.Ino == 0 {
		return ErrTrava
	}
	t, err := conhecerTrava(raiz, alvo)
	if err != nil || identidade(t.arquivo) != adotada {
		return ErrTrava
	}
	f, err := t.adquirir(ctx)
	if err != nil {
		return err
	}
	defer f.Close()
	conferirDescritor := func() error {
		i, err := f.Stat()
		if err != nil || identidade(i) != adotada || !arquivoPrivado(i) {
			return ErrTrava
		}
		return nil
	}
	if err := conferirDescritor(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := observar(); err != nil {
		return err
	}
	if err := t.conferir(); err != nil {
		return err
	}
	if err := conferirDescritor(); err != nil {
		return err
	}
	if prazo, ok := ctx.Deadline(); ok && !time.Now().Before(prazo) {
		return context.DeadlineExceeded
	}
	return ctx.Err()
}

const oPath = 0x200000 // O_PATH no Linux.

// AbrirArquivoLeitura fixa um arquivo privado regular por O_PATH. Se houver
// validação adicional, ela recebe esse descritor antes do acesso aos bytes.
// O único open de leitura usa o mesmo inode, via procfs; não há fallback pelo nome.
func AbrirArquivoLeitura(r *os.Root, nome string, validar func(*os.File, os.FileInfo) bool) (*os.File, os.FileInfo, error) {
	if !filepath.IsLocal(nome) || filepath.Base(nome) != nome || nome == "." {
		return nil, nil, os.ErrInvalid
	}
	antes, err := r.Lstat(nome)
	if err != nil {
		return nil, nil, err
	}
	if !arquivoPrivado(antes) {
		return nil, nil, os.ErrPermission
	}
	pino, err := r.OpenFile(nome, oPath|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, nil, err
	}
	defer pino.Close()
	i, err := pino.Stat()
	if err != nil || !mesmoArquivoPrivado(antes, i) || (validar != nil && !validar(pino, i)) {
		return nil, nil, os.ErrInvalid
	}
	f, err := os.OpenFile("/proc/self/fd/"+strconv.FormatUint(uint64(pino.Fd()), 10), os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil, err
	}
	info, err := f.Stat()
	if err != nil || !mesmoArquivoPrivado(i, info) {
		f.Close()
		return nil, nil, os.ErrInvalid
	}
	return f, info, nil
}

func mesmoArquivoPrivado(antes, depois os.FileInfo) bool {
	if !arquivoPrivado(depois) || !os.SameFile(antes, depois) || antes.Size() != depois.Size() {
		return false
	}
	a, b := dono(antes), dono(depois)
	return a.Ctim == b.Ctim && a.Mtim == b.Mtim && a.Gid == b.Gid
}

// AbrirRaizLeitura exige um caminho canônico e protegido, sem links nos componentes.
func AbrirRaizLeitura(caminho string) (*os.Root, error) {
	if !caminhoCanonico(caminho) {
		return nil, ErrConfiguracao
	}
	r, _, err := abrirRaizPrivada(caminho)
	return r, err
}
