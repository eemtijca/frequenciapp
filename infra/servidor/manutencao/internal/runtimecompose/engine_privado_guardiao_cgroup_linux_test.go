// Provisiona e observa a rodada a partir de fora da hierarquia descartável.
package runtimecompose

import (
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

const testeGuardiaoCgroupQA = "TestGuardiaoCgroupPrimeiroPai"
const prefixoCgroupQA = "fa-ddl-qa."

// A única hierarquia existente que se abre é a montagem global canônica.
// Nunca se muda a delegação dela nem se opera em um filho preexistente.
type rodadaCgroupQA struct {
	pai    *cgroupQA
	nome   string
	grupos map[string]*cgroupQA
}

var dirsRodadaCgroupQA = []string{".", controleCgroupQA, cargasCgroupQA,
	"cargas/adocao", "cargas/adocao/daemon", "cargas/adocao/docker",
	"cargas/referencia", "cargas/referencia/daemon", "cargas/referencia/docker"}

func provisionarRodadaCgroupQA() (*rodadaCgroupQA, error) {
	b, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil || !montagemUnicaCgroupQA(string(b)) {
		return nil, errCgroupQA
	}
	pai, err := abrirCgroupQA(montagemCgroupQA)
	if err != nil {
		return nil, err
	}
	// cgroup.type não existe na raiz global. Isso distingue um bind de subárvore.
	if _, err := pai.raiz.Stat("cgroup.type"); !os.IsNotExist(err) {
		pai.fechar()
		return nil, errCgroupQA
	}
	dir, err := os.MkdirTemp(montagemCgroupQA, prefixoCgroupQA)
	if err != nil {
		pai.fechar()
		return nil, err
	}
	nome := strings.TrimPrefix(dir, montagemCgroupQA+"/")
	g := &rodadaCgroupQA{pai, nome, make(map[string]*cgroupQA)}
	for _, d := range dirsRodadaCgroupQA {
		caminho := g.caminho(d)
		if d != "." {
			if err := pai.raiz.Mkdir(caminho, 0700); err != nil {
				g.fechar()
				return nil, err
			}
		}
		pin, err := fixarCgroupQA(pai.raiz, caminho)
		if err != nil {
			g.fechar()
			return nil, err
		}
		g.grupos[d] = pin
	}
	if !g.conferirPins() || !g.grupos["."].vazio(uint64(len(dirsRodadaCgroupQA)-1)) {
		g.fechar()
		return nil, errCgroupQA
	}
	return g, nil
}

func (g *rodadaCgroupQA) caminho(d string) string {
	if d == "." {
		return g.nome
	}
	return g.nome + "/" + d
}

func (g *rodadaCgroupQA) fechar() {
	for _, p := range g.grupos {
		p.fechar()
	}
	g.pai.fechar()
}

func (g *rodadaCgroupQA) conferirPins() bool {
	m, err := os.Stat(montagemCgroupQA)
	if err != nil || !os.SameFile(m, g.pai.info) {
		return false
	}
	for _, d := range dirsRodadaCgroupQA {
		pin := g.grupos[d]
		atual, err := g.pai.raiz.Stat(g.caminho(d))
		if pin == nil || err != nil || !os.SameFile(atual, pin.info) {
			return false
		}
	}
	return true
}

func (g *rodadaCgroupQA) delegar() error {
	for _, nome := range []string{".", cargasCgroupQA, "cargas/adocao", "cargas/referencia", "cargas/adocao/docker", "cargas/referencia/docker"} {
		c := g.grupos[nome]
		cs, err := lerCgroupQA(c.raiz, "cgroup.controllers")
		if err != nil {
			return err
		}
		for _, ctrl := range []string{"cpu", "memory", "pids"} {
			if !slices.Contains(strings.Fields(cs), ctrl) {
				return errCgroupQA
			}
		}
		// Cada pai precisa estar sem tarefas diretas para habilitar controladores.
		if err := c.raiz.WriteFile("cgroup.subtree_control", []byte("+cpu +memory +pids"), 0); err != nil {
			return err
		}
		ativos, err := lerCgroupQA(c.raiz, "cgroup.subtree_control")
		if err != nil || ativos != "cpu memory pids\n" {
			return errCgroupQA
		}
	}
	return nil
}

func (g *rodadaCgroupQA) semCargas() bool {
	if !g.conferirPins() || !g.grupos[cargasCgroupQA].vazio(uint64(len(dirsRodadaCgroupQA)-3)) {
		return false
	}
	r := g.grupos["."].raiz
	p, e1 := lerCgroupQA(r, "cgroup.procs")
	s, e2 := lerCgroupQA(r, "cgroup.stat")
	return e1 == nil && e2 == nil && p == "" && semDescendentesExtrasCgroupQA(s, uint64(len(dirsRodadaCgroupQA)-1))
}

func processoControleCgroupQA(g *rodadaCgroupQA, pid int) bool {
	p, err := lerProcCgroupQA(pid)
	return err == nil && p == "/"+g.caminho(controleCgroupQA)
}

func ppidCgroupQA(pid int) int {
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
	if err != nil {
		return 0
	}
	for l := range strings.SplitSeq(string(b), "\n") {
		if v, ok := strings.CutPrefix(l, "PPid:	"); ok {
			n, _ := strconv.Atoi(v)
			return n
		}
	}
	return 0
}

func (g *rodadaCgroupQA) controleExato(pids ...int) bool {
	b, err := lerCgroupQA(g.grupos[controleCgroupQA].raiz, "cgroup.procs")
	ps, perr := membrosCgroupQA(b)
	if err != nil || perr != nil || len(ps) != len(pids) {
		return false
	}
	for _, p := range pids {
		if !slices.Contains(ps, p) || !processoControleCgroupQA(g, p) {
			return false
		}
	}
	// Nenhum subgrupo extra de controle pode esconder um processo migrado.
	b, err = lerCgroupQA(g.grupos[controleCgroupQA].raiz, "cgroup.stat")
	return err == nil && semDescendentesExtrasCgroupQA(b, 0)
}

func semMontagensEngineCgroupQA(pid int) bool {
	return testemunhoEngineCgroupQA.observar(pid, pid != os.Getpid())
}

func (g *rodadaCgroupQA) drenada() bool {
	return g.semCargas() && g.grupos["."].vazio(uint64(len(dirsRodadaCgroupQA)-1)) && semMontagensEngineCgroupQA(os.Getpid())
}

func (g *rodadaCgroupQA) recolherVazia() error {
	if !g.drenada() {
		return errCgroupQA
	}
	for i := len(dirsRodadaCgroupQA) - 1; i >= 0; i-- {
		d := dirsRodadaCgroupQA[i]
		nome := g.caminho(d)
		info, err := g.pai.raiz.Stat(nome)
		if err != nil || !os.SameFile(info, g.grupos[d].info) {
			return errCgroupQA
		}
		if err := g.pai.raiz.Remove(nome); err != nil {
			return err
		}
	}
	if _, err := g.pai.raiz.Stat(g.nome); !os.IsNotExist(err) {
		return errCgroupQA
	}
	return nil
}

// O bootstrap entra pela descrição do cgroup, cria um namespace cgroup com
// raiz nele, monta a visão nova e só então migra o próprio shell para controle.
// Ele nunca escreve cgroup.procs de um caminho não conferido pelo inode.
const bootstrapCgroupQA = `
  umask 077
  umount /sys/fs/cgroup
  mount -t cgroup2 -o nosuid,nodev,noexec cgroup2 /sys/fs/cgroup
  test "$(stat -fc %t /sys/fs/cgroup)" = 63677270
  test "$(stat -Lc %d:%i /sys/fs/cgroup)" = "$1"
  test "$(</proc/self/cgroup)" = '0::/'
  test "$(stat -Lc %d:%i /sys/fs/cgroup/controle)" = "$2"
  printf '%s\n' "$$" >/sys/fs/cgroup/controle/cgroup.procs
  test "$(</proc/self/cgroup)" = '0::/controle'
  shift 2
  exec "$@"
`

func TestGuardiaoCgroupPrimeiroPai(t *testing.T) {
	// O papel é selecionado pelo lançador opt-in, não é prova de admissão.
	args := os.Args
	indice := slices.Index(args, "--")
	if indice < 0 {
		t.Skip("guardião exclusivo do lançador hospedado")
	}
	args = args[indice+1:]
	if len(args) != 6 || args[0] != "primeiro-pai-ddl" || os.Geteuid() != 0 || os.Getegid() != 0 || os.Getpid() == 1 || args[5] != "TestRodadaDDLPrimeiroPaiEngineDescartavel" {
		t.Fatal(errCgroupQA)
	}
	_, err := vmHospedadaCgroupQA()
	exigirEtapaPrimeiroPaiQA(t, "admissão da VM hospedada", err)

	if _, temPrazo := t.Deadline(); temPrazo {
		t.Fatal("o prazo do binário de teste encerraria a posse da trava")
	}
	ctx, pararVigia := vigiarSinaisRetencaoCgroupQA()
	defer pararVigia()
	g, err := provisionarRodadaCgroupQA()
	exigirEtapaPrimeiroPaiQA(t, "hierarquia cgroup v2 exclusiva", err)
	defer g.fechar()
	retencao, filho, err := parRetencaoPrimeiroPaiQA()
	exigirEtapaPrimeiroPaiQA(t, "canal para guardião externo", err)
	defer retencao.Close()
	defer filho.Close()
	exigirEtapaPrimeiroPaiQA(t, "credenciais do canal externo", credenciaisRetencaoQA(retencao, true))
	f := func(d string) string {
		st := g.grupos[d].info.Sys().(*syscall.Stat_t)
		return fmt.Sprintf("%d:%d", st.Dev, st.Ino)
	}
	comando := []string{"--mount", "--cgroup", "--propagation", "private", "/usr/bin/bash", "-euc", bootstrapCgroupQA, "bash", f("."), f(controleCgroupQA),
		"/usr/bin/unshare", "--mount", "--net", "--pid", "--fork", "--kill-child", "--mount-proc", "--propagation", "private", "/usr/bin/bash", "-euc", args[1], "bash"}
	// args[2] é a raiz montada; os namespaces externos vêm do próprio guardião.
	comando = append(comando, args[2:5]...)
	pidNS, err := os.Readlink("/proc/self/ns/pid")
	exigirEtapaPrimeiroPaiQA(t, "namespace externo de PID", err)
	comando = append(comando, pidNS, args[5])
	cmd := exec.Command("/usr/bin/unshare", comando...)
	cmd.SysProcAttr = &syscall.SysProcAttr{UseCgroupFD: true, CgroupFD: int(g.grupos["."].ancora.Fd())}
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin"}
	cmd.Dir, cmd.Stdout, cmd.Stderr, cmd.ExtraFiles = "/", os.Stdout, os.Stderr, []*os.File{filho}
	exigirEtapaPrimeiroPaiQA(t, "entrada atômica do lançador", cmd.Start())
	_ = filho.Close()
	var admissao, retErr error
	quiescente := make(chan struct{})
	retFim := make(chan error, 1)
	pid, err := receberAdmissaoCgroupQA(retencao, g.grupos["."].info)
	shell := ppidCgroupQA(pid)
	nsExterno, e1 := os.Stat("/proc/self/ns/cgroup")
	nsRodada := fmt.Sprintf("/proc/%d/ns/cgroup", pid)
	nsInterno, e2 := os.Stat(nsRodada)
	mesmoProvisionador := func() bool {
		atual, err := os.Stat(nsRodada)
		return e1 == nil && e2 == nil && err == nil && !os.SameFile(nsExterno, nsInterno) && os.SameFile(atual, nsInterno) &&
			pid > 1 && shell > 1 && ppidCgroupQA(pid) == shell && ppidCgroupQA(shell) == cmd.Process.Pid &&
			processoControleCgroupQA(g, pid) && processoControleCgroupQA(g, shell) && processoControleCgroupQA(g, cmd.Process.Pid)
	}
	controleExato := func() bool { return g.controleExato(pid, shell, cmd.Process.Pid) }
	if err != nil || ctx.Err() != nil || !mesmoProvisionador() || !controleExato() || !semMontagensEngineCgroupQA(pid) || !semMontagensEngineCgroupQA(os.Getpid()) ||
		!g.semCargas() || g.delegar() != nil || ctx.Err() != nil {
		admissao = errCgroupQA
		_ = retencao.Close()
	} else if _, err = retencao.Write([]byte{'A'}); err != nil {
		admissao = err
		_ = retencao.Close()
	} else {
		_ = retencao.SetDeadline(time.Time{})
		t.Log("cgroup v2 fixado: dispositivo:inode " + f("."))
		go func() {
			terminal := func() bool {
				return esperarCgroupQA(3*time.Second, func() bool { return ctx.Err() == nil && controleExato() && g.semCargas() })
			}
			retFim <- guardarRetencaoCgroupQA(ctx, retencao, syscall.Ucred{Pid: int32(pid), Uid: 0, Gid: 0}, mesmoProvisionador, terminal, quiescente)
		}()
	}
	efeito := cmd.Wait()
	// Wait não prova drenagem. Em caso incerto, mantém a descrição externa até
	// observação positiva ou o descarte integral da VM. Não usa cgroup.kill.
	if !esperarCgroupQA(5*time.Second, g.drenada) {
		t.Log("drenagem cgroup inconclusiva; aguardando sem descartar nem liberar pela saída do lançador")
		for !g.drenada() {
			time.Sleep(time.Second)
		}
	}
	close(quiescente)
	if admissao == nil {
		retErr = <-retFim
	}
	if admissao != nil || efeito != nil || retErr != nil || ctx.Err() != nil {
		t.Fatal("rodada recusada ou incerta; perímetro drenado sem descarte seletivo")
	}
	exigirEtapaPrimeiroPaiQA(t, "recolhimento da mesma hierarquia sem resíduos", g.recolherVazia())
	t.Log("cgroup v2 recolhido: dispositivo:inode " + f("."))
}

func esperarCgroupQA(prazo time.Duration, conferir func() bool) bool {
	ate := time.Now().Add(prazo)
	for !conferir() {
		if time.Now().After(ate) {
			return false
		}
		time.Sleep(50 * time.Millisecond)
	}
	return true
}
