// Fixa o executável e o socket que o cliente PostgreSQL local usará.
package retratoapp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

// DiretorioSocketLocal é o diretório privado passado ao libpq por PGHOST ou -h.
const DiretorioSocketLocal = "/proc/self/fd/3"

// PrepararClienteLocal monta um comando ainda não iniciado. O chamador deve
// indicar DiretorioSocketLocal ao libpq e adiar a liberação até o fim do filho.
// O pin do socket e o hash do cliente vêm da autoridade, não da consulta.
func PrepararClienteLocal(ctx context.Context, pin observador.SocketEsperado, porta uint16, psql, sha string, args ...string) (*exec.Cmd, func(), error) {
	nome := ".s.PGSQL." + strconv.Itoa(int(porta))
	if ctx == nil || ctx.Err() != nil || porta == 0 || filepath.Base(pin.Caminho) != nome {
		return nil, nil, errPostgres
	}
	exe, err := abrirPsqlLocal(psql, sha)
	if err != nil {
		return nil, nil, err
	}
	socket, err := fixarSocketLocal(pin)
	if err != nil {
		_ = exe.Close()
		return nil, nil, err
	}
	dir, fecharDir, err := criarAliasSocketLocal(nome)
	if err != nil {
		_ = socket.Close()
		_ = exe.Close()
		return nil, nil, err
	}
	cmd := exec.CommandContext(ctx, "/proc/self/fd/5", args...)
	cmd.ExtraFiles = []*os.File{dir, socket, exe}
	return cmd, func() {
		fecharDir()
		_ = socket.Close()
		_ = exe.Close()
	}, nil
}

// libpq acrescenta .s.PGSQL.<porta> ao diretório. O único nome ali aponta
// para o descritor do socket no filho, não para o caminho original.
func criarAliasSocketLocal(nome string) (*os.File, func(), error) {
	alias, err := os.MkdirTemp("/tmp", "fa-pg-local-")
	if err != nil {
		return nil, nil, errPostgres
	}
	fd, err := syscall.Open(alias, flagsSocketLocal|syscall.O_DIRECTORY, 0)
	if err != nil {
		_ = os.Remove(alias)
		return nil, nil, errPostgres
	}
	dir := os.NewFile(uintptr(fd), "alias-postgres")
	fechar := func() {
		_ = dir.Close()
		_ = os.RemoveAll(alias)
	}
	var st syscall.Stat_t
	if syscall.Fstat(fd, &st) != nil || st.Mode != syscall.S_IFDIR|0700 || st.Uid != uint32(os.Geteuid()) ||
		os.Symlink("/proc/self/fd/4", "/proc/self/fd/"+strconv.Itoa(fd)+"/"+nome) != nil {
		fechar()
		return nil, nil, errPostgres
	}
	return dir, fechar, nil
}

const flagsSocketLocal = 0x200000 | syscall.O_NOFOLLOW | syscall.O_CLOEXEC // O_PATH no Linux.

func fixarSocketLocal(pin observador.SocketEsperado) (*os.File, error) {
	p := pin.Caminho
	if pin.Inode == 0 || !caminhoAbsoluto(p) || strings.ContainsRune(p, ',') {
		return nil, errPostgres
	}
	fd, err := syscall.Open("/", flagsSocketLocal|syscall.O_DIRECTORY, 0)
	if err != nil {
		return nil, errPostgres
	}
	partes := strings.Split(p[1:], "/")
	for i, parte := range partes {
		flags := flagsSocketLocal
		if i < len(partes)-1 {
			flags |= syscall.O_DIRECTORY
		}
		proximo, err := syscall.Openat(fd, parte, flags, 0)
		_ = syscall.Close(fd)
		if err != nil {
			return nil, errPostgres
		}
		fd = proximo
	}
	var st syscall.Stat_t
	if syscall.Fstat(fd, &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFSOCK || st.Uid != pin.UID || uint64(st.Dev) != pin.Dispositivo || uint64(st.Ino) != pin.Inode {
		_ = syscall.Close(fd)
		return nil, errPostgres
	}
	return os.NewFile(uintptr(fd), "socket-postgres"), nil
}

// O processo usa o descritor comprovado, não reabre o nome do executável.
// A autoridade mantém os bytes do inode e o carregador/bibliotecas protegidos.
func abrirPsqlLocal(caminho, sha string) (*os.File, error) {
	if !caminhoAbsoluto(caminho) || !hashValido.MatchString(sha) {
		return nil, errPostgres
	}
	fd, err := syscall.Open(caminho, syscall.O_RDONLY|syscall.O_CLOEXEC|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, errPostgres
	}
	f := os.NewFile(uintptr(fd), caminho)
	var st syscall.Stat_t
	h := sha256.New()
	if syscall.Fstat(fd, &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFREG || st.Mode&0022 != 0 || st.Mode&06000 != 0 ||
		st.Mode&0111 == 0 || (st.Uid != 0 && st.Uid != uint32(os.Geteuid())) || st.Size <= 0 || st.Size > 16<<20 {
		_ = f.Close()
		return nil, errPostgres
	}
	n, err := io.Copy(h, io.LimitReader(f, st.Size+1))
	if err != nil || n != st.Size || hex.EncodeToString(h.Sum(nil)) != sha {
		_ = f.Close()
		return nil, errPostgres
	}
	return f, nil
}
