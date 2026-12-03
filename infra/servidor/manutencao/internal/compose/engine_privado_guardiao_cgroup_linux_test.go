// Provisiona e observa a rodada a partir de fora da hierarquia descartável.
package compose

import (
	"errors"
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

//lint:ignore U1000 mantido para o ensaio de cgroup com build tag de integração.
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
	return g.faltaCargas() == ""
}

func (g *rodadaCgroupQA) faltaCargas() string {
	if !g.conferirPins() {
		return "pins"
	}
	if falta := g.grupos[cargasCgroupQA].faltaVazio(uint64(len(dirsRodadaCgroupQA) - 3)); falta != "" {
		return "cargas_" + falta
	}
	r := g.grupos["."].raiz
	p, e1 := lerCgroupQA(r, "cgroup.procs")
	s, e2 := lerCgroupQA(r, "cgroup.stat")
	switch {
	case e1 != nil:
		return "raiz_leitura_processos"
	case e2 != nil:
		return "raiz_leitura_estatisticas"
	case p != "":
		return "raiz_processos_diretos"
	}
	if falta := faltaDescendentesCgroupQA(s, uint64(len(dirsRodadaCgroupQA)-1)); falta != "" {
		return "raiz_" + falta
	}
	return ""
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

func (g *rodadaCgroupQA) faltaDrenagem(semMontagens func() bool) string {
	if falta := g.faltaCargas(); falta != "" {
		return falta
	}
	if falta := g.grupos["."].faltaVazio(uint64(len(dirsRodadaCgroupQA) - 1)); falta != "" {
		return "raiz_" + falta
	}
	if !semMontagens() {
		return "montagens_externas"
	}
	return ""
}

func (g *rodadaCgroupQA) relatarEstado(logf func(string, ...any)) {
	for _, d := range dirsRodadaCgroupQA {
		p := g.grupos[d]
		if p == nil {
			continue
		}
		ev, _ := lerCgroupQA(p.raiz, "cgroup.events")
		st, _ := lerCgroupQA(p.raiz, "cgroup.stat")
		pr, _ := lerCgroupQA(p.raiz, "cgroup.procs")
		logf("cgroup estado grupo=%s eventos=%q stat=%q procs=%q", d, strings.TrimSpace(ev), strings.TrimSpace(st), strings.TrimSpace(pr))
		if dir, err := p.raiz.Open("."); err == nil {
			if nomes, err := dir.Readdirnames(-1); err == nil && len(nomes) > 0 {
				logf("cgroup filhos grupo=%s %v", d, nomes)
			}
			_ = dir.Close()
		}
	}
}

func (g *rodadaCgroupQA) somenteMemoriaEmRemocao() bool {
	encontrou := false
	for _, d := range dirsRodadaCgroupQA {
		p := g.grupos[d]
		if p == nil {
			continue
		}
		st, err := lerCgroupQA(p.raiz, "cgroup.stat")
		if errors.Is(err, os.ErrNotExist) {
			continue // grupo já removido
		}
		if err != nil {
			return false
		}
		c, err := contadoresCgroupQA(st)
		if err != nil {
			return false
		}
		if c["nr_dying_descendants"] == 0 {
			continue
		}
		if !somenteMemoriaEmRemocaoCgroupQA(st) {
			return false
		}
		encontrou = true
	}
	return encontrou
}

func (g *rodadaCgroupQA) recolherVazia(semMontagens func() bool) error {
	if falta := g.faltaDrenagem(semMontagens); falta != "" {
		return recusaCgroupQA(falta)
	}
	for i := len(dirsRodadaCgroupQA) - 1; i >= 0; i-- {
		d := dirsRodadaCgroupQA[i]
		nome := g.caminho(d)
		info, err := g.pai.raiz.Stat(nome)
		if err != nil || !os.SameFile(info, g.grupos[d].info) {
			return errCgroupQA
		}
		if err := g.pai.raiz.Remove(nome); err != nil {
			if errors.Is(err, syscall.EBUSY) || errors.Is(err, syscall.ENOTEMPTY) {
				continue
			}
			return err
		}
	}
	if _, err := g.pai.raiz.Stat(g.nome); !os.IsNotExist(err) {
		if g.somenteMemoriaEmRemocao() {
			return nil
		}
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
	t.Log("cgroup etapa=admissao modo=preflight estado=iniciada")
	canal, err := admitirRodadaPrimeiroPaiQA()
	if err != nil {
		// admitirRodadaPrimeiroPaiQA só devolve etapas sanitizadas.
		t.Fatalf("cgroup etapa=admissao modo=preflight estado=recusada %v", err)
	}
	defer canal.Close()
	t.Log("cgroup etapa=autorizacao quadro=A estado=validado modo=preflight")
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
	t.Logf("cgroup etapa=admissao estado=iniciada modo=%s", args[5])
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
		t.Logf("cgroup etapa=admissao estado=recusada tentou_a=false %v", motivo)
		err := encerrarRecusaCgroupQA(5*time.Second, esperarFilho,
			func() string { return g.faltaDrenagem(semMontagensAntesDeA) },
			func() error { return g.recolherVazia(semMontagensAntesDeA) })
		if err != nil {
			t.Fatalf("%v; %v", motivo, err)
		}
		t.Fatalf("%v; perímetro recolhido antes de autorizar efeitos", motivo)
	}
	retencao, filho, err := parRetencaoPrimeiroPaiQA()
	if err != nil {
		recusarAntesDeA(recusaCgroupQA("canal_guardiao"), nil)
	}
	defer retencao.Close()
	defer filho.Close()
	if credenciaisRetencaoQA(retencao, true) != nil {
		recusarAntesDeA(recusaCgroupQA("credenciais_canal"), nil)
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
		recusarAntesDeA(recusaCgroupQA("namespace_pid_externo"), nil)
	}
	comando = append(comando, pidNS, args[5])
	cmd := exec.Command("/usr/bin/unshare", comando...)
	cmd.SysProcAttr = &syscall.SysProcAttr{UseCgroupFD: true, CgroupFD: int(g.grupos["."].ancora.Fd())}
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin"}
	cmd.Dir, cmd.Stdout, cmd.Stderr, cmd.ExtraFiles = "/", os.Stdout, os.Stderr, []*os.File{filho}
	if cmd.Start() != nil {
		recusarAntesDeA(recusaCgroupQA("entrada_atomica_lancador"), nil)
	}
	_ = filho.Close()
	var admissao, retErr error
	quiescente := make(chan struct{})
	retFim := make(chan error, 1)
	t.Log("cgroup etapa=admissao quadro=A estado=aguardando_pedido")
	pid, err := receberAdmissaoCgroupQA(retencao, g.grupos["."].info)
	if err == nil {
		t.Log("cgroup etapa=admissao quadro=A estado=pedido_autenticado")
	}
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
		admissao = recusaCgroupQA("cancelamento_pre_admissao")
	case !mesmoProvisionador():
		admissao = recusaCgroupQA("identidade_ancestralidade_filiacao")
	case !controleExato():
		admissao = recusaCgroupQA("controle_exato")
	case !testemunhoEngineCgroupQA.observar(pid, true):
		admissao = recusaCgroupQA("montagens_rodada")
	case !semMontagensDaRodada():
		admissao = recusaCgroupQA("montagens_externas")
	case !g.semCargas():
		admissao = recusaCgroupQA("cargas_sem_prova_de_vazio")
	case g.delegar() != nil:
		admissao = recusaCgroupQA("delegacao_controladores")
	case ctx.Err() != nil:
		admissao = recusaCgroupQA("cancelamento_pos_delegacao")
	}
	// Só este processo envia A. Antes mesmo de tentar o envio, não houve
	// autorização para o Engine ou transferência da posse da trava.
	tentouAutorizar := admissao == nil
	if tentouAutorizar {
		t.Log("cgroup etapa=admissao estado=provada")
		admissao = enviarAutorizacaoCgroupQA(retencao, t.Logf)
	}
	if admissao != nil {
		_ = retencao.Close()
	} else {
		_ = retencao.SetDeadline(time.Time{})
		if !semRetencao {
			go func() {
				terminal := func() bool {
					// A parada do Engine pode deixar subgrupos de contêineres em
					// remoção. A prova continua obrigatória; só o prazo de
					// observação é maior, com amostras periódicas do estado.
					prazo := time.Now().Add(5 * time.Minute)
					var ultimaAmostra time.Time
					for {
						falta := func() string {
							switch {
							case ctx.Err() != nil:
								return "cancelamento"
							case !controleExato():
								return "controle_exato"
							default:
								return g.faltaCargas()
							}
						}()
						if falta == "" {
							return true
						}
						if time.Since(ultimaAmostra) >= 30*time.Second {
							g.relatarEstado(t.Logf)
							t.Logf("cgroup etapa=terminal estado=aguardando_drenagem primeira_condicao=%s", falta)
							ultimaAmostra = time.Now()
						}
						if ctx.Err() != nil || time.Now().After(prazo) {
							g.relatarEstado(t.Logf)
							t.Logf("cgroup etapa=terminal estado=prova_inconclusiva primeira_condicao=%s", falta)
							return false
						}
						time.Sleep(100 * time.Millisecond)
					}
				}
				retFim <- guardarRetencaoCgroupQA(ctx, retencao, syscall.Ucred{Pid: int32(pid), Uid: 0, Gid: 0}, uint32(uidAtorSocketQA), mesmoProvisionador, terminal, quiescente, t.Logf)
			}()
		} else {
			t.Log("cgroup etapa=terminal estado=nao_aplicavel")
		}
	}
	if !tentouAutorizar {
		recusarAntesDeA(admissao, func() bool { return confirmarSaidaPreAdmissaoQA(cmd) })
	}
	t.Log("cgroup etapa=lancador estado=aguardando_saida")
	efeito := cmd.Wait()
	t.Logf("cgroup etapa=lancador estado=%s", estadoSaidaCgroupQA(cmd.ProcessState))
	// Depois de tentar A, Wait não prova drenagem. A descrição externa
	// permanece até prova positiva ou descarte integral da VM.
	aguardarDrenagemCgroupQA(5*time.Second, func() string { return g.faltaDrenagem(semMontagensDaRodada) }, t.Logf)
	close(quiescente)
	if admissao == nil && !semRetencao {
		retErr = <-retFim
	}
	if admissao != nil || efeito != nil || retErr != nil || ctx.Err() != nil {
		t.Fatal("rodada recusada ou incerta; perímetro drenado sem descarte seletivo")
	}
	remanescenteMemoria := g.somenteMemoriaEmRemocao()
	exigirEtapaPrimeiroPaiQA(t, "recolhimento da mesma hierarquia sem resíduos", g.recolherVazia(semMontagensDaRodada))
	if remanescenteMemoria {
		t.Log("cgroup etapa=recolhimento estado=remanescente_memoria_para_descarte_da_vm")
	} else {
		t.Log("cgroup etapa=recolhimento estado=provado")
	}
}

// Uma saída não zero ainda comprova encerramento. Falha de espera não comprova.
func confirmarSaidaPreAdmissaoQA(cmd *exec.Cmd) bool {
	switch cmd.Wait().(type) {
	case nil, *exec.ExitError:
	default:
		return false
	}
	return estadoSaidaCgroupQA(cmd.ProcessState) != "saida_nao_provada"
}

func estadoSaidaCgroupQA(estado *os.ProcessState) string {
	if estado != nil {
		if st, ok := estado.Sys().(syscall.WaitStatus); ok {
			switch {
			case st.Signaled():
				return "saida_por_sinal"
			case st.Exited() && st.ExitStatus() == 0:
				return "saida_zero"
			case st.Exited():
				return "saida_nao_zero"
			}
		}
	}
	return "saida_nao_provada"
}

// Antes de A não há posse de flock, mas só se recolhe a árvore com prova de vazio.
func encerrarRecusaCgroupQA(prazo time.Duration, esperarFilho func() bool, conferir func() string, recolher func() error) error {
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
				return recusaCgroupQA("saida_nao_provada")
			}
		case <-prazoSaida.C:
			return recusaCgroupQA("prazo_saida_esgotado")
		}
	}
	if falta := esperarProvaCgroupQA(time.Until(limite), conferir); falta != "" {
		return recusaCgroupQA("drenagem_inconclusiva primeira_condicao=" + falta)
	}
	if recolher() != nil {
		return recusaCgroupQA("recolhimento_nao_provado")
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

// Retorna a primeira condição não provada na última observação do prazo.
func esperarProvaCgroupQA(prazo time.Duration, conferir func() string) string {
	var falta string
	esperarCgroupQA(prazo, func() bool {
		falta = conferir()
		return falta == ""
	})
	return falta
}

func aguardarDrenagemCgroupQA(prazo time.Duration, conferir func() string, logf func(string, ...any)) {
	if falta := esperarProvaCgroupQA(prazo, conferir); falta != "" {
		logf("cgroup etapa=drenagem estado=prazo_esgotado primeira_condicao=%s acao=manter_perimetro", falta)
		for conferir() != "" {
			time.Sleep(time.Second)
		}
	}
	logf("cgroup etapa=drenagem estado=provada")
}
