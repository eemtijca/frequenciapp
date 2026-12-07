// Abre caminhos sem seguir links e confere proprietário, modo e identidade física.
package lancador

import (
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

type tipoRecurso int

const (
	diretorioPrivado tipoRecurso = iota + 1
	arquivoPrivado
	arquivoPrivadoComHash
	arquivoTrava
	diretorioJournal
	diretorioCustodia
	diretorioProva
	diretorioServico
	socketPrivado
	executavel
	executavelProva
	// O_PATH abre o inode de um socket ou diretório sem acessar seu conteúdo.
	oPath = 0x200000
)

func caminhoValido(c string) bool {
	return filepath.IsAbs(c) && c != "/" && filepath.Clean(c) == c && !strings.ContainsAny(c, "\x00\r\n")
}

func identidade(st syscall.Stat_t) pino { return pino{Dispositivo: st.Dev, Inode: st.Ino} }

func abrirProtegido(c string, uid uint32, tipo tipoRecurso) (*os.File, syscall.Stat_t, error) {
	var st syscall.Stat_t
	if !caminhoValido(c) {
		return nil, st, errConfiguracao
	}
	const base = syscall.O_CLOEXEC | syscall.O_NOFOLLOW
	fd, err := syscall.Open("/", base|oPath|syscall.O_DIRECTORY, 0)
	if err != nil {
		return nil, st, err
	}
	partes := strings.Split(c[1:], "/")
	for i, nome := range partes {
		ultimo := i == len(partes)-1
		flags := base | oPath | syscall.O_DIRECTORY
		if ultimo {
			switch tipo {
			case socketPrivado:
				flags = base | oPath
			case arquivoPrivado, arquivoPrivadoComHash, arquivoTrava, executavel, executavelProva:
				flags = base | syscall.O_NONBLOCK | syscall.O_RDONLY
			}
		}
		pai := fd
		fd, err = syscall.Openat(pai, nome, flags, 0)
		_ = syscall.Close(pai)
		if err != nil {
			return nil, st, err
		}
		if syscall.Fstat(fd, &st) != nil || (!ultimo && !ancestralSeguro(st, uid)) || (ultimo && !recursoSeguro(st, uid, tipo)) {
			_ = syscall.Close(fd)
			return nil, st, errConfiguracao
		}
	}
	return os.NewFile(uintptr(fd), filepath.Base(c)), st, nil
}

func ancestralSeguro(st syscall.Stat_t, uid uint32) bool {
	// Um diretório sticky pertence ao administrador do sistema; o próximo
	// componente também terá o dono conferido. Isso permite /tmp no QA.
	return st.Mode&syscall.S_IFMT == syscall.S_IFDIR && (st.Uid == 0 || st.Uid == uid) &&
		(st.Mode&0022 == 0 || (st.Uid == 0 && st.Mode&syscall.S_ISVTX != 0))
}

func recursoSeguro(st syscall.Stat_t, uid uint32, tipo tipoRecurso) bool {
	switch tipo {
	case diretorioPrivado:
		return st.Uid == uid && st.Mode == syscall.S_IFDIR|0700
	case diretorioJournal:
		return st.Uid == uid && st.Mode == syscall.S_IFDIR|0750
	case diretorioCustodia:
		return st.Uid == uid && st.Mode == syscall.S_IFDIR|0750
	case diretorioProva:
		return st.Uid == uid && st.Mode == syscall.S_IFDIR|0750
	case diretorioServico:
		return st.Uid == uid && st.Mode == syscall.S_IFDIR|0750
	case arquivoPrivado, arquivoPrivadoComHash:
		return st.Uid == uid && st.Mode == syscall.S_IFREG|0600 && st.Nlink == 1
	case arquivoTrava:
		return st.Uid == uid && st.Mode&syscall.S_IFMT == syscall.S_IFREG &&
			(st.Mode&0777 == 0600 || st.Mode&0777 == 0640) && st.Nlink == 1
	case socketPrivado:
		return st.Uid == uid && st.Mode&syscall.S_IFMT == syscall.S_IFSOCK && st.Nlink == 1
	case executavel:
		return (st.Uid == 0 || st.Uid == uid) && st.Mode&syscall.S_IFMT == syscall.S_IFREG && st.Mode&07022 == 0 && st.Mode&0100 != 0 && st.Nlink == 1
	case executavelProva:
		return (st.Uid == 0 || st.Uid == uid) && st.Mode&syscall.S_IFMT == syscall.S_IFREG && st.Mode&07022 == 0 &&
			st.Mode&0100 != 0 && st.Mode&0001 != 0 && st.Nlink == 1
	}
	return false
}

func lerAdministrativo(raiz *os.File, nome string, uid uint32) ([]byte, pino, error) {
	var st syscall.Stat_t
	fd, err := syscall.Openat(int(raiz.Fd()), nome, syscall.O_RDONLY|syscall.O_CLOEXEC|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, pino{}, err
	}
	f := os.NewFile(uintptr(fd), nome)
	defer f.Close()
	if syscall.Fstat(fd, &st) != nil || !recursoSeguro(st, uid, arquivoPrivado) || st.Size < 1 || st.Size > limiteConfiguracao {
		return nil, pino{}, errConfiguracao
	}
	b, err := io.ReadAll(io.LimitReader(f, limiteConfiguracao+1))
	if err != nil || int64(len(b)) != st.Size || !inalterado(f, st) {
		return nil, pino{}, errConfiguracao
	}
	p := identidade(st)
	p.SHA256 = hashBytes(b)
	return b, p, nil
}

func observarRecurso(r recurso, uid uint32) (pino, error) {
	f, st, err := abrirProtegido(r.caminho, r.dono(uid), r.tipo)
	if err != nil {
		return pino{}, err
	}
	defer f.Close()
	return pinoDeArquivo(f, st, r.tipo)
}

func pinoDeArquivo(f *os.File, st syscall.Stat_t, tipo tipoRecurso) (pino, error) {
	p := identidade(st)
	if tipo == executavel || tipo == executavelProva || tipo == arquivoPrivadoComHash {
		const max = 64 << 20
		if st.Size < 1 || st.Size > max {
			return pino{}, errConfiguracao
		}
		h := sha256.New()
		n, err := io.Copy(h, io.LimitReader(f, max+1))
		if err != nil || n != st.Size || !inalterado(f, st) {
			return pino{}, errConfiguracao
		}
		p.SHA256 = fmt.Sprintf("%x", h.Sum(nil))
	}
	return p, nil
}

func inalterado(f *os.File, antes syscall.Stat_t) bool {
	var depois syscall.Stat_t
	return syscall.Fstat(int(f.Fd()), &depois) == nil && identidade(depois) == identidade(antes) &&
		depois.Size == antes.Size && depois.Ctim == antes.Ctim && depois.Mtim == antes.Mtim
}
