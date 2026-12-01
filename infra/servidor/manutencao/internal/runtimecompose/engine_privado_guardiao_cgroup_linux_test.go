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
const testeRodadaCgroupQA = "TestRodadaDDLPrimeiroPaiEngineDescartavel"
const testePreflightCgroupQA = "TestPreflightCgroupPrimeiroPai"
const testeContatoCgroupQA = "TestContatoCgroupPrimeiroPai"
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

func (g *rodadaCgroupQA) drenada(semMontagens func() bool) bool {
	return g.semCargas() && g.grupos["."].vazio(uint64(len(dirsRodadaCgroupQA)-1)) && semMontagens()
}

func (g *rodadaCgroupQA) recolherVazia(semMontagens func() bool) error {
	if !g.drenada(semMontagens) {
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

// O preflight usa a admissão real, mas não tem caminho para iniciar um Engine.
func TestPreflightCgroupPrimeiroPai(t *testing.T) {
	if os.Getenv("FA_QA_ENGINE") == "" {
		t.Skip("exige o lançador do runner hospedado")
	}
	canal, err := admitirRodadaPrimeiroPaiQA()
	if err != nil {
		// admitirRodadaPrimeiroPaiQA só devolve etapas sanitizadas.
		t.Fatalf("admissão no preflight: %v", err)
	}
	defer canal.Close()
	t.Log("admissão cgroup v2 confirmada sem Engine")
}

func TestGuardiaoCgroupPrimeiroPai(t *testing.T) {
	// O papel é selecionado pelo lançador opt-in, não é prova de admissão.
	args := os.Args
	indice := slices.Index(args, "--")
	if indice < 0 {
		t.Skip("guardião exclusivo do lançador hospedado")
	}
	args = args[indice+1:]
	if len(args) != 6 || args[0] != "primeiro-pai-ddl" || os.Geteuid() != 0 || os.Getegid() != 0 || os.Getpid() == 1 {
		t.Fatal(errCgroupQA)
	}
	semRetencao := args[5] == testePreflightCgroupQA || args[5] == testeContatoCgroupQA
	if !semRetencao && args[5] != testeRodadaCgroupQA {
		t.Fatal(errCgroupQA)
	}
	_, err := vmHospedadaCgroupQA()
	exigirEtapaPrimeiroPaiQA(t, "admissão da VM hospedada", err)

	if _, temPrazo := t.Deadline(); temPrazo {
		t.Fatal("o prazo do binário de teste encerraria a posse da trava")
	}
	ctx, pararVigia := vigiarSinaisRetencaoCgroupQA()
	defer pararVigia()
	semMontagensAntes, err := fixarMontagensAntesAdmissaoQA()
	exigirEtapaPrimeiroPaiQA(t, "retrato externo anterior ao lançamento", err)
	g, err := provisionarRodadaCgroupQA()
	exigirEtapaPrimeiroPaiQA(t, "hierarquia cgroup v2 exclusiva", err)
	defer g.fechar()
	semMontagensAntesDeA := func() bool { return semMontagensAntes(nil) }
	semMontagensDaRodada := func() bool { return semMontagensAntes(&testemunhoEngineCgroupQA) }
	recusarAntesDeA := func(motivo error, esperarFilho func() bool) {
		t.Helper()
		err := encerrarRecusaCgroupQA(5*time.Second, esperarFilho,
			func() bool { return g.drenada(semMontagensAntesDeA) },
			func() error { return g.recolherVazia(semMontagensAntesDeA) })
		if err != nil {
			t.Fatalf("%v; %v", motivo, err)
		}
		t.Fatalf("%v; perímetro recolhido antes de autorizar efeitos", motivo)
	}
	retencao, filho, err := parRetencaoPrimeiroPaiQA()
	if err != nil {
		recusarAntesDeA(recusaCgroupQA("canal para guardião externo"), nil)
	}
	defer retencao.Close()
	defer filho.Close()
	if credenciaisRetencaoQA(retencao, true) != nil {
		recusarAntesDeA(recusaCgroupQA("credenciais do canal externo"), nil)
	}
	f := func(d string) string {
		st := g.grupos[d].info.Sys().(*syscall.Stat_t)
		return fmt.Sprintf("%d:%d", st.Dev, st.Ino)
	}
	comando := []string{"--mount", "--cgroup", "--propagation", "private", "/usr/bin/bash", "-euc", bootstrapCgroupQA, "bash", f("."), f(controleCgroupQA),
		"/usr/bin/unshare", "--mount", "--net", "--pid", "--fork", "--kill-child", "--mount-proc", "--propagation", "private", "/usr/bin/bash", "-euc", args[1], "bash"}
	// args[2] é a raiz montada; os namespaces externos vêm do próprio guardião.
	comando = append(comando, args[2:5]...)
	pidNS, err := os.Readlink("/proc/self/ns/pid")
	if err != nil {
		recusarAntesDeA(recusaCgroupQA("namespace externo de PID"), nil)
	}
	comando = append(comando, pidNS, args[5])
	cmd := exec.Command("/usr/bin/unshare", comando...)
	cmd.SysProcAttr = &syscall.SysProcAttr{UseCgroupFD: true, CgroupFD: int(g.grupos["."].ancora.Fd())}
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin"}
	cmd.Dir, cmd.Stdout, cmd.Stderr, cmd.ExtraFiles = "/", os.Stdout, os.Stderr, []*os.File{filho}
	if cmd.Start() != nil {
		recusarAntesDeA(recusaCgroupQA("entrada atômica do lançador"), nil)
	}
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
	switch {
	case err != nil:
		admissao = err
	case ctx.Err() != nil:
		admissao = recusaCgroupQA("cancelamento anterior à admissão")
	case !mesmoProvisionador():
		admissao = recusaCgroupQA("ancestralidade, namespace e filiação do provisionador")
	case !controleExato():
		admissao = recusaCgroupQA("composição exata do cgroup de controle")
	case !testemunhoEngineCgroupQA.observar(pid, true):
		admissao = recusaCgroupQA("montagens da rodada antes da admissão")
	case !semMontagensDaRodada():
		admissao = recusaCgroupQA("montagens externas antes da admissão")
	case !g.semCargas():
		admissao = recusaCgroupQA("hierarquia sem cargas antes da admissão")
	case g.delegar() != nil:
		admissao = recusaCgroupQA("delegação dos controladores cpu, memory e pids")
	case ctx.Err() != nil:
		admissao = recusaCgroupQA("cancelamento após a delegação")
	}
	// Só este processo envia A. Antes mesmo de tentar o envio, não houve
	// autorização para o Engine ou transferência da posse da trava.
	tentouAutorizar := admissao == nil
	if tentouAutorizar {
		if n, err := retencao.Write([]byte{'A'}); err != nil || n != 1 {
			admissao = recusaCgroupQA("envio da confirmação A")
		}
	}
	if admissao != nil {
		t.Logf("Admissão recusada: %v", admissao)
		_ = retencao.Close()
	} else {
		_ = retencao.SetDeadline(time.Time{})
		t.Log("cgroup v2 fixado: dispositivo:inode " + f("."))
		if !semRetencao {
			go func() {
				terminal := func() bool {
					return esperarCgroupQA(3*time.Second, func() bool { return ctx.Err() == nil && controleExato() && g.semCargas() })
				}
				retFim <- guardarRetencaoCgroupQA(ctx, retencao, syscall.Ucred{Pid: int32(pid), Uid: 0, Gid: 0}, mesmoProvisionador, terminal, quiescente)
			}()
		}
	}
	if !tentouAutorizar {
		recusarAntesDeA(admissao, func() bool { return confirmarSaidaPreAdmissaoQA(cmd) })
	}
	efeito := cmd.Wait()
	drenada := func() bool { return g.drenada(semMontagensDaRodada) }
	// Depois de tentar A, Wait não prova drenagem. A descrição externa
	// permanece até prova positiva ou descarte integral da VM.
	if !esperarCgroupQA(5*time.Second, drenada) {
		t.Log("drenagem cgroup inconclusiva; aguardando sem descartar nem liberar pela saída do lançador")
		for !drenada() {
			time.Sleep(time.Second)
		}
	}
	close(quiescente)
	if admissao == nil && !semRetencao {
		retErr = <-retFim
	}
	if admissao != nil || efeito != nil || retErr != nil || ctx.Err() != nil {
		t.Fatal("rodada recusada ou incerta; perímetro drenado sem descarte seletivo")
	}
	exigirEtapaPrimeiroPaiQA(t, "recolhimento da mesma hierarquia sem resíduos", g.recolherVazia(semMontagensDaRodada))
	t.Log("cgroup v2 recolhido: dispositivo:inode " + f("."))
}

// Uma saída não zero ainda comprova encerramento. Falha de espera não comprova.
func confirmarSaidaPreAdmissaoQA(cmd *exec.Cmd) bool {
	switch cmd.Wait().(type) {
	case nil, *exec.ExitError:
	default:
		return false
	}
	if cmd.ProcessState == nil {
		return false
	}
	st, ok := cmd.ProcessState.Sys().(syscall.WaitStatus)
	return ok && (st.Exited() || st.Signaled())
}

// Antes de A não há posse de flock, mas só se recolhe a árvore com prova de vazio.
func encerrarRecusaCgroupQA(prazo time.Duration, esperarFilho func() bool, drenada func() bool, recolher func() error) error {
	limite := time.Now().Add(prazo)
	if esperarFilho != nil {
		// Um Wait que retorna sem estado terminal não autoriza recolhimento.
		saiu := make(chan bool, 1)
		go func() { saiu <- esperarFilho() }()
		prazoSaida := time.NewTimer(time.Until(limite))
		defer prazoSaida.Stop()
		select {
		case confirmado := <-saiu:
			if !confirmado {
				return recusaCgroupQA("saída do lançador não confirmada, sem recolhimento da subárvore")
			}
		case <-prazoSaida.C:
			return recusaCgroupQA("lançador não recolhido antes de A, sem recolhimento da subárvore")
		}
	}
	if !esperarCgroupQA(time.Until(limite), drenada) {
		return recusaCgroupQA("drenagem pré-admissão inconclusiva, sem recolhimento")
	}
	if recolher() != nil {
		return recusaCgroupQA("recolhimento da subárvore pinada pré-admissão inconclusivo")
	}
	return nil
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
