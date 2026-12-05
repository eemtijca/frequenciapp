//go:build integration

// Observa os mounts dos processos de controle sem entrar nos namespaces observados.
package compose

import (
	"fmt"
	"io"
	"maps"
	"os"
	"path"
	"strconv"
	"strings"
	"sync"
	"syscall"
)

type dispositivoMontagemQA struct{ maior, menor uint64 }

type montagemEngineQA struct {
	dispositivo             dispositivoMontagemQA
	raiz, alvo, tipo, linha string
}

type tabelaMontagensEngineQA map[uint64]montagemEngineQA

func numeroMontagemQA(s string, bits int) (uint64, bool) {
	n, err := strconv.ParseUint(s, 10, bits)
	return n, err == nil && strconv.FormatUint(n, 10) == s
}

func caminhoMontagemQA(s string) (string, bool) {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] != '\\' {
			if s[i] == 0 || s[i] == '\n' || s[i] == '\t' {
				return "", false
			}
			b.WriteByte(s[i])
			continue
		}
		if i+4 > len(s) {
			return "", false
		}
		switch s[i+1 : i+4] {
		case "040":
			b.WriteByte(' ')
		case "011":
			b.WriteByte('\t')
		case "012":
			b.WriteByte('\n')
		case "134":
			b.WriteByte('\\')
		default:
			return "", false
		}
		i += 3
	}
	v := b.String()
	return v, path.IsAbs(v) && path.Clean(v) == v
}

func lerTabelaMontagensEngineQA(s string) (tabelaMontagensEngineQA, error) {
	corpo, fim := strings.CutSuffix(s, "\n")
	if !fim || corpo == "" {
		return nil, errCgroupQA
	}
	tabela := make(tabelaMontagensEngineQA)
	for linha := range strings.SplitSeq(corpo, "\n") {
		antes, depois, ok := strings.Cut(linha, " - ")
		a, d := strings.Split(antes, " "), strings.Split(depois, " ")
		if !ok || len(a) < 6 || len(d) != 3 || strings.Contains(linha, "\x00") ||
			strings.Contains(linha, "  ") || d[0] == "" || d[1] == "" || d[2] == "" || a[5] == "" {
			return nil, errCgroupQA
		}
		id, idOK := numeroMontagemQA(a[0], 64)
		pai, paiOK := numeroMontagemQA(a[1], 64)
		maior, menor, sep := strings.Cut(a[2], ":")
		maj, majOK := numeroMontagemQA(maior, 32)
		min, minOK := numeroMontagemQA(menor, 32)
		raiz, raizOK := caminhoMontagemQA(a[3])
		alvo, alvoOK := caminhoMontagemQA(a[4])
		if !idOK || id == 0 || !paiOK || pai == 0 || !sep || !majOK || !minOK || !raizOK || !alvoOK || tabela[id].linha != "" {
			return nil, errCgroupQA
		}
		tabela[id] = montagemEngineQA{dispositivoMontagemQA{maj, min}, raiz, alvo, d[0], linha}
	}
	return tabela, nil
}

func sobCaminhoMontagemQA(p, raiz string) bool {
	return raiz == "/" || p == raiz || strings.HasPrefix(p, raiz+"/")
}

type origemMontagensEngineQA struct {
	dispositivo dispositivoMontagemQA
	idRun       uint64
}

func (o origemMontagensEngineQA) semMontagens(tabela tabelaMontagensEngineQA, rodada bool) bool {
	if o.idRun == 0 || len(tabela) == 0 {
		return false
	}
	if rodada {
		m := tabela[o.idRun]
		if m.dispositivo != o.dispositivo || m.tipo != "tmpfs" || m.raiz != "/" || m.alvo != "/run" {
			return false
		}
	}
	for id, m := range tabela {
		if rodada && id == o.idRun {
			continue // Única montagem esperada que contém toda a árvore protegida.
		}
		for _, protegido := range []string{adocaoQA, referenciaQA} {
			raizFS := strings.TrimPrefix(protegido, "/run")
			if sobCaminhoMontagemQA(m.alvo, protegido) ||
				(m.dispositivo == o.dispositivo && (sobCaminhoMontagemQA(m.raiz, raizFS) || sobCaminhoMontagemQA(raizFS, m.raiz))) {
				return false
			}
		}
		if m.alvo == raizQA || (rodada && m.alvo == "/run") {
			return false
		}
	}
	return true
}

// Mantém o tmpfs fixado mesmo após a saída da rodada. Além da comparação
// física, nenhuma montagem pode aparecer ou mudar nos dois observacaoes
// após a admissão (inclusive aliases do tmpfs posterior da referência).
type testemunhoMontagensEngineQA struct {
	mu                   sync.Mutex
	run                  *os.File
	origem               origemMontagensEngineQA
	pid                  int
	interno, externo     tabelaMontagensEngineQA
	nsInterno, nsExterno os.FileInfo
}

var testemunhoEngineCgroupQA testemunhoMontagensEngineQA

// Registra o namespace externo antes de lançar a rodada, mesmo se o filho
// não chegar a apresentar seu tmpfs. Não substitui a prova após tentar A.
func fixarMontagensAntesAdmissaoQA() (func(*testemunhoMontagensEngineQA) bool, error) {
	proc, err := abrirProcMontagensQA(os.Getpid())
	if err != nil {
		return nil, recusaCgroupQA("procfs do guardião antes da admissão")
	}
	ns, err := os.Stat(caminhoProcMontagensQA(proc, "ns/mnt"))
	if err != nil {
		_ = proc.Close()
		return nil, recusaCgroupQA("namespace de montagem do guardião")
	}
	base, err := capturarTabelaMontagensQA(proc, ns)
	_ = proc.Close()
	if err != nil {
		return nil, recusaCgroupQA("montagens do guardião antes da admissão")
	}
	return func(rodada *testemunhoMontagensEngineQA) bool {
		atual, err := abrirProcMontagensQA(os.Getpid())
		if err != nil {
			return false
		}
		defer atual.Close()
		tabela, err := capturarTabelaMontagensQA(atual, ns)
		return err == nil && maps.Equal(base, tabela) && (rodada == nil || rodada.confereExternoQA(ns, tabela))
	}, nil
}

func (v *testemunhoMontagensEngineQA) confereExternoQA(ns os.FileInfo, tabela tabelaMontagensEngineQA) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.interno != nil && !os.SameFile(ns, v.nsInterno) && v.origem.semMontagens(tabela, false)
}

func abrirProcMontagensQA(pid int) (*os.File, error) {
	if pid <= 0 {
		return nil, errCgroupQA
	}
	return os.Open(fmt.Sprintf("/proc/%d", pid))
}

func caminhoProcMontagensQA(proc *os.File, rel string) string {
	return fmt.Sprintf("/proc/self/fd/%d/%s", proc.Fd(), rel)
}

func capturarTabelaMontagensQA(proc *os.File, ns os.FileInfo) (tabelaMontagensEngineQA, error) {
	f, err := os.Open(caminhoProcMontagensQA(proc, "mountinfo"))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	const max = 4 << 20
	b, err := io.ReadAll(io.LimitReader(f, max))
	atual, nsErr := os.Stat(caminhoProcMontagensQA(proc, "ns/mnt"))
	if err != nil || len(b) == max || nsErr != nil || !os.SameFile(ns, atual) {
		return nil, errCgroupQA
	}
	return lerTabelaMontagensEngineQA(string(b))
}

func pinoRunMontagensQA(proc *os.File) (*os.File, origemMontagensEngineQA, error) {
	var o origemMontagensEngineQA
	fd, err := syscall.Open(caminhoProcMontagensQA(proc, "root/run"), syscall.O_NOFOLLOW|syscall.O_CLOEXEC|syscall.O_DIRECTORY|syscall.O_RDONLY, 0)
	if err != nil {
		return nil, o, err
	}
	f := os.NewFile(uintptr(fd), "run-da-rodada")
	falhar := func() (*os.File, origemMontagensEngineQA, error) {
		_ = f.Close()
		return nil, origemMontagensEngineQA{}, errCgroupQA
	}
	var fs syscall.Statfs_t
	var st syscall.Stat_t
	if syscall.Fstatfs(fd, &fs) != nil || fs.Type != 0x01021994 || syscall.Fstat(fd, &st) != nil {
		return falhar()
	}
	// A raiz de dados precisa estar no próprio /run, sem symlink ou overmount.
	filho, err := syscall.Openat(fd, path.Base(raizQA), syscall.O_NOFOLLOW|syscall.O_CLOEXEC|syscall.O_DIRECTORY|syscall.O_RDONLY, 0)
	if err != nil {
		return falhar()
	}
	defer syscall.Close(filho)
	id, err := idMontagemFDQA(fd)
	idFilho, filhoErr := idMontagemFDQA(filho)
	if err != nil || filhoErr != nil || id != idFilho {
		return falhar()
	}
	dev := uint64(st.Dev) // layout de dev_t usado pelo Linux
	o = origemMontagensEngineQA{dispositivoMontagemQA{((dev >> 8) & 0xfff) | ((dev >> 32) & 0xfffff000), (dev & 0xff) | ((dev >> 12) & 0xffffff00)}, id}
	return f, o, nil
}

func idMontagemFDQA(fd int) (uint64, error) {
	b, err := os.ReadFile(fmt.Sprintf("/proc/self/fdinfo/%d", fd))
	if err == nil {
		for l := range strings.SplitSeq(string(b), "\n") {
			if v, ok := strings.CutPrefix(l, "mnt_id:\t"); ok {
				if id, ok := numeroMontagemQA(v, 64); ok && id != 0 {
					return id, nil
				}
				break
			}
		}
	}
	return 0, errCgroupQA
}

func (v *testemunhoMontagensEngineQA) observar(pid int, rodada bool) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	if (!rodada && v.interno == nil) || (rodada && v.interno != nil && pid != v.pid) {
		return false
	}
	proc, err := abrirProcMontagensQA(pid)
	if err != nil {
		return false
	}
	defer proc.Close()
	ns, err := os.Stat(caminhoProcMontagensQA(proc, "ns/mnt"))
	if err != nil {
		return false
	}
	capturada, nsAnterior := v.externo, v.nsExterno
	if rodada {
		capturada, nsAnterior = v.interno, v.nsInterno
	}
	if nsAnterior != nil && !os.SameFile(ns, nsAnterior) || !rodada && os.SameFile(ns, v.nsInterno) {
		return false
	}
	o := v.origem
	var run *os.File
	if rodada {
		run, o, err = pinoRunMontagensQA(proc)
		if err != nil {
			return false
		}
		defer func() {
			if run != v.run {
				_ = run.Close()
			}
		}()
		if v.run != nil && o != v.origem {
			return false
		}
	}
	tabela, err := capturarTabelaMontagensQA(proc, ns)
	if err != nil || !o.semMontagens(tabela, rodada) || (capturada != nil && !maps.Equal(tabela, capturada)) {
		return false
	}
	if capturada == nil {
		if rodada {
			v.pid, v.run, v.origem, v.interno, v.nsInterno = pid, run, o, tabela, ns
		} else {
			v.externo, v.nsExterno = tabela, ns
		}
	}
	return true
}
