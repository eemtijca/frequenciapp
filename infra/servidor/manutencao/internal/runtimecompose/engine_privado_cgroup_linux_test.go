// Verifica a fronteira cgroup v2 exclusiva dos Engines de primeiro pai.
package runtimecompose

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path"
	"strconv"
	"strings"
	"syscall"
)

const montagemCgroupQA = "/sys/fs/cgroup"
const magicCgroup2QA = 0x63677270
const controleCgroupQA = "controle"
const cargasCgroupQA = "cargas"

var errCgroupQA = errors.New("primeiro pai DDL bloqueado: perímetro cgroup v2 exclusivo não demonstrado")

// Todos os caminhos depois da montagem são relativos ao descritor fixado.
// O kernel não admite symlinks nem arquivos regulares criados em cgroupfs.
type cgroupQA struct {
	raiz   *os.Root
	ancora *os.File
	info   os.FileInfo
}

func abrirCgroupQA(nome string) (*cgroupQA, error) {
	raiz, err := os.OpenRoot(nome)
	if err != nil {
		return nil, err
	}
	p, err := fixarCgroupQA(raiz, ".")
	_ = raiz.Close()
	return p, err
}

func fixarCgroupQA(pai *os.Root, nome string) (*cgroupQA, error) {
	raiz, err := pai.OpenRoot(nome)
	if err != nil {
		return nil, err
	}
	f, err := raiz.Open(".")
	if err != nil {
		_ = raiz.Close()
		return nil, err
	}
	info, err := f.Stat()
	if err != nil || !cgroupRealQA(f) {
		_ = f.Close()
		_ = raiz.Close()
		return nil, errCgroupQA
	}
	return &cgroupQA{raiz: raiz, ancora: f, info: info}, nil
}

func (c *cgroupQA) fechar() {
	_ = c.ancora.Close()
	_ = c.raiz.Close()
}

func cgroupRealQA(f *os.File) bool {
	var st syscall.Stat_t
	var fs syscall.Statfs_t
	fd := int(f.Fd())
	return syscall.Fstat(fd, &st) == nil && st.Mode&syscall.S_IFMT == syscall.S_IFDIR && st.Uid == 0 && st.Mode&0022 == 0 &&
		syscall.Fstatfs(fd, &fs) == nil && fs.Type == magicCgroup2QA
}

func lerCgroupQA(r *os.Root, nome string) (string, error) {
	f, err := r.Open(nome)
	if err != nil {
		return "", err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 64<<10))
	if err != nil || len(b) >= 64<<10 {
		return "", errCgroupQA
	}
	return string(b), nil
}

func membrosCgroupQA(s string) ([]int, error) {
	var ids []int
	vistos := make(map[int]bool)
	for _, campo := range strings.Fields(s) {
		pid, err := strconv.Atoi(campo)
		if err != nil || pid <= 0 || strconv.Itoa(pid) != campo || vistos[pid] {
			return nil, errCgroupQA
		}
		vistos[pid] = true
		ids = append(ids, pid)
	}
	return ids, nil
}

func contadoresCgroupQA(s string) (map[string]uint64, error) {
	m := make(map[string]uint64)
	if s == "" || !strings.HasSuffix(s, "\n") {
		return nil, errCgroupQA
	}
	for l := range strings.SplitSeq(strings.TrimSuffix(s, "\n"), "\n") {
		k, v, ok := strings.Cut(l, " ")
		n, err := strconv.ParseUint(v, 10, 64)
		if _, dup := m[k]; !ok || k == "" || dup || err != nil {
			return nil, errCgroupQA
		}
		m[k] = n
	}
	return m, nil
}

// populated é recursivo; procs e stat detectam inconsistências e resíduos.
// Subgrupos conhecidos são a estrutura fixa, não resíduos de contêineres.
type estadoCgroupQA struct {
	eventos, stat, procs string
}

func (e estadoCgroupQA) vazio(descendentes uint64) bool {
	ev, e1 := contadoresCgroupQA(e.eventos)
	ps, e2 := membrosCgroupQA(e.procs)
	p, pOK := ev["populated"]
	return e1 == nil && e2 == nil && pOK && p == 0 && len(ps) == 0 && semDescendentesExtrasCgroupQA(e.stat, descendentes)
}

func semDescendentesExtrasCgroupQA(stat string, descendentes uint64) bool {
	st, err := contadoresCgroupQA(stat)
	n, nOK := st["nr_descendants"]
	m, mOK := st["nr_dying_descendants"]
	return err == nil && nOK && n == descendentes && mOK && m == 0
}

func (c *cgroupQA) vazio(descendentes uint64) bool {
	a, e1 := lerCgroupQA(c.raiz, "cgroup.events")
	b, e2 := lerCgroupQA(c.raiz, "cgroup.stat")
	d, e3 := lerCgroupQA(c.raiz, "cgroup.procs")
	return e1 == nil && e2 == nil && e3 == nil && (estadoCgroupQA{a, b, d}).vazio(descendentes)
}

func lerProcCgroupQA(pid int) (string, error) {
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/cgroup", pid))
	if err != nil {
		return "", errCgroupQA
	}
	return caminhoProcCgroupQA(string(b))
}

func caminhoProcCgroupQA(b string) (string, error) {
	s, ok := strings.CutPrefix(b, "0::")
	s, fim := strings.CutSuffix(s, "\n")
	if !ok || !fim || strings.ContainsAny(s, "\r\n\x00") || !strings.HasPrefix(s, "/") || path.Clean(s) != s {
		return "", errCgroupQA
	}
	return s, nil
}

// A montagem única é obrigatória: um bind adicional da hierarquia externa
// invalida a contenção mesmo que a montagem canônica aponte para o inode certo.
func montagemUnicaCgroupQA(info string) bool {
	n := 0
	for l := range strings.SplitSeq(strings.TrimSuffix(info, "\n"), "\n") {
		a, b, ok := strings.Cut(l, " - ")
		pre, pos := strings.Fields(a), strings.Fields(b)
		if !ok || len(pre) < 6 || len(pos) < 3 {
			return false
		}
		if pre[4] == montagemCgroupQA || pos[0] == "cgroup" || pos[0] == "cgroup2" {
			if pre[3] != "/" || pre[4] != montagemCgroupQA || pos[0] != "cgroup2" || !strings.HasPrefix(pre[5], "rw,") {
				return false
			}
			n++
		}
	}
	return n == 1
}

func visaoCgroupPrimeiroPaiQA() (*cgroupQA, error) {
	b, err := os.ReadFile("/proc/self/mountinfo")
	p, perr := lerProcCgroupQA(os.Getpid())
	if perr != nil || p != "/"+controleCgroupQA {
		return nil, recusaCgroupQA("filiação do provisionador em /controle")
	}
	if err != nil || !montagemUnicaCgroupQA(string(b)) {
		return nil, recusaCgroupQA("montagem privada e única de cgroup v2")
	}
	c, err := abrirCgroupQA(montagemCgroupQA)
	if err != nil {
		return nil, recusaCgroupQA("abertura da raiz de cgroup v2")
	}
	tipo, err := lerCgroupQA(c.raiz, "cgroup.type")
	if err != nil || tipo != "domain\n" {
		c.fechar()
		return nil, recusaCgroupQA("tipo domain da raiz de cgroup v2")
	}
	return c, nil
}

// O Engine nasce no leaf previsto via clone3, sem corrida fork/escrita de PID.
// Seus contêineres usam irmão próprio; o cgroupfs visível só contém a rodada.
func colocarEngineCgroupQA(cmd *exec.Cmd, papel papelEngineQA) (*cgroupQA, error) {
	if !papel.primeiroPai() {
		return nil, errCgroupQA
	}
	visao, err := visaoCgroupPrimeiroPaiQA()
	if err != nil {
		return nil, err
	}
	defer visao.fechar()
	base := caminhoEngineCgroupQA(papel)
	docker, err := fixarCgroupQA(visao.raiz, base+"/docker")
	if err != nil {
		return nil, err
	}
	defer docker.fechar()
	if !docker.vazio(0) {
		return nil, errCgroupQA
	}
	leaf, err := fixarCgroupQA(visao.raiz, base+"/daemon")
	if err != nil {
		return nil, err
	}
	if !leaf.vazio(0) {
		leaf.fechar()
		return nil, errCgroupQA
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.UseCgroupFD = true
	cmd.SysProcAttr.CgroupFD = int(leaf.ancora.Fd())
	return leaf, nil
}

func conferirMembroEngineCgroupQA(pid int, papel papelEngineQA) bool {
	p, err := lerProcCgroupQA(pid)
	return err == nil && p == "/"+caminhoEngineCgroupQA(papel)+"/daemon"
}

func caminhoEngineCgroupQA(papel papelEngineQA) string { return cargasCgroupQA + "/" + string(papel) }

func paiDockerCgroupQA(papel papelEngineQA) string {
	return "--cgroup-parent=/" + caminhoEngineCgroupQA(papel) + "/docker"
}
