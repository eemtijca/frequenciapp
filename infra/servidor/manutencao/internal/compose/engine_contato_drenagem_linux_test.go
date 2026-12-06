//go:build integration

// Mede a drenagem cgroup v2 com uma única carga sintética após o contato do ator.
package compose

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"
)

const paiDrenagemContatoQA = "cargas/adocao/docker"
const nomeFolhaDrenagemContatoQA = "qa-drenagem"
const folhaDrenagemContatoQA = paiDrenagemContatoQA + "/" + nomeFolhaDrenagemContatoQA

type amostraDrenagemContatoQA struct {
	rotulo  string
	estado  estadoCgroupQA
	falta   string
	afetado bool
}

func emitirDrenagemContatoQA(t *testing.T, inicio time.Time, fase string, amostras []amostraDrenagemContatoQA) {
	t.Helper()
	ms := time.Since(inicio).Milliseconds()
	for _, a := range amostras {
		t.Logf("drenagem-contato fase=%s tempo_ms=%d ramo=%s %s", fase, ms, a.rotulo, diagnosticoDrenagemContatoQA(a.estado, a.falta))
	}
}

func faltaDrenagemContatoQA(amostras []amostraDrenagemContatoQA) string {
	for _, a := range amostras {
		if a.falta != "" {
			return a.falta
		}
	}
	return ""
}

func sondarDrenagemContatoQA(t *testing.T) {
	t.Helper()
	inicio := time.Now()
	visao, err := visaoCgroupPrimeiroPaiQA()
	if err != nil {
		t.Fatal("drenagem-contato: visão privada não confirmada")
	}
	defer visao.fechar()
	ramos := []struct {
		caminho, rotulo string
		visiveis        uint64
	}{
		{"cargas", "cargas", 6},
		{"cargas/adocao", "adocao", 2},
		{"cargas/adocao/daemon", "adocao_daemon", 0},
		{paiDrenagemContatoQA, "adocao_docker", 0},
		{"cargas/referencia", "referencia", 2},
		{"cargas/referencia/daemon", "referencia_daemon", 0},
		{"cargas/referencia/docker", "referencia_docker", 0},
	}
	pins := map[string]*cgroupQA{}
	for _, ramo := range ramos {
		pin, err := fixarCgroupQA(visao.raiz, ramo.caminho)
		if err != nil {
			t.Fatal("drenagem-contato: pin de ramo fixo não confirmado")
		}
		defer pin.fechar()
		pins[ramo.caminho] = pin
	}
	medir := func(extra bool) []amostraDrenagemContatoQA {
		amostras := make([]amostraDrenagemContatoQA, 0, len(ramos))
		for _, ramo := range ramos {
			esperados := ramo.visiveis
			if extra && strings.HasPrefix(folhaDrenagemContatoQA, ramo.caminho+"/") {
				esperados++
			}
			e, falta := amostrarDrenagemContatoQA(visao.raiz, ramo.caminho, pins[ramo.caminho], esperados)
			amostras = append(amostras, amostraDrenagemContatoQA{ramo.rotulo, e, falta, strings.HasPrefix(folhaDrenagemContatoQA, ramo.caminho+"/")})
		}
		return amostras
	}
	base := medir(false)
	emitirDrenagemContatoQA(t, inicio, "base", base)
	if faltaDrenagemContatoQA(base) != "" {
		t.Fatal("drenagem-contato: base das cargas sem prova de vazio")
	}
	pai := pins[paiDrenagemContatoQA]
	info, err := visao.raiz.Lstat(paiDrenagemContatoQA)
	if err != nil || !os.SameFile(info, pai.info) || pai.raiz.Mkdir(nomeFolhaDrenagemContatoQA, 0700) != nil {
		t.Fatal("drenagem-contato: folha nova não confirmada")
	}
	folha, err := fixarCgroupQA(pai.raiz, nomeFolhaDrenagemContatoQA)
	if err != nil {
		// Sem um pin autenticado, nem a limpeza de falha pode remover pelo nome.
		t.Fatal("drenagem-contato: pin da folha sintética")
	}
	executarComFolhaDrenagemContatoQA(visao.raiz, pai, folha, func() error {
		return pai.raiz.Remove(nomeFolhaDrenagemContatoQA)
	}, func() {
		t.Error("drenagem-contato: recolhimento da folha após falha inconclusivo")
	}, func(remover func() bool) {
		sondarFolhaDrenagemContatoQA(t, inicio, visao.raiz, folha, medir, remover)
	})
}

func executarComFolhaDrenagemContatoQA(raiz *os.Root, pai, folha *cgroupQA, remover func() error, recusar func(), executar func(func() bool)) {
	removida := false
	recolher := func() bool {
		// O pai deve conter apenas a folha própria; as duas leituras usam os pins.
		if removida {
			return false
		}
		if _, falta := amostrarDrenagemContatoQA(raiz, paiDrenagemContatoQA, pai, 1); falta != "" {
			return false
		}
		if _, falta := amostrarDrenagemContatoQA(pai.raiz, nomeFolhaDrenagemContatoQA, folha, 0); falta != "" {
			return false
		}
		if remover() != nil {
			return false
		}
		removida = true
		folha.fechar()
		_, err := pai.raiz.Lstat(nomeFolhaDrenagemContatoQA)
		return os.IsNotExist(err)
	}
	defer func() {
		// Os defers da carga cancelam/esperam o filho antes desta nova prova.
		if !removida && !recolher() {
			if !removida {
				folha.fechar()
			}
			recusar()
		}
	}()
	executar(recolher)
}

func sondarFolhaDrenagemContatoQA(t *testing.T, inicio time.Time, raiz *os.Root, folha *cgroupQA, medir func(bool) []amostraDrenagemContatoQA, remover func() bool) {
	t.Helper()
	medirFolha := func(fase string) (estadoCgroupQA, string) {
		e, falta := amostrarDrenagemContatoQA(raiz, folhaDrenagemContatoQA, folha, 0)
		emitirDrenagemContatoQA(t, inicio, fase, []amostraDrenagemContatoQA{{rotulo: "folha_sintetica", estado: e, falta: falta}})
		return e, falta
	}
	if _, falta := medirFolha("folha-nova"); falta != "" {
		t.Fatal("drenagem-contato: folha não está vazia antes da carga")
	}
	ref := executarCargaContatoQA(t, folha, func(pid int) {
		e, falta := medirFolha("carga-viva")
		ev, errEv := contadoresCgroupQA(e.eventos)
		ps, errPs := membrosCgroupQA(e.procs)
		if falta != "populacao" || errEv != nil || ev["populated"] != 1 || errPs != nil || len(ps) != 1 || ps[0] != pid {
			t.Fatal("drenagem-contato: carga sintética não confirmada na folha")
		}
	})
	defer ref.Close()
	if _, falta := medirFolha("saida-confirmada"); falta != "" {
		t.Fatal("drenagem-contato: saída não demonstrou vazio na folha")
	}
	antes := medir(true)
	emitirDrenagemContatoQA(t, inicio, "antes-remocao", antes)
	if faltaDrenagemContatoQA(antes) != "" {
		t.Fatal("drenagem-contato: cargas sem prova de vazio antes da remoção")
	}
	// Remove a folha ainda fixada e fecha seus pins antes de medir a referência.
	if !remover() {
		t.Fatal("drenagem-contato: remoção da folha não confirmada")
	}
	primeiraRetida := medir(false)
	emitirDrenagemContatoQA(t, inicio, "apos-remocao", primeiraRetida)
	// Diferencia o instante do rmdir de uma amostra com a referência ainda aberta.
	time.Sleep(100 * time.Millisecond)
	segundaRetida := medir(false)
	emitirDrenagemContatoQA(t, inicio, "referencia-retida", segundaRetida)
	compativel, positivo := resumirDrenagemRetidaContatoQA(primeiraRetida, segundaRetida)
	if positivo {
		t.Log("drenagem-contato referencia_retida=positivo_observado")
	} else {
		t.Log("drenagem-contato referencia_retida=positivo_nao_observado")
	}
	if ref.Close() != nil {
		t.Fatal("drenagem-contato: referência não foi fechada")
	}
	var ultima []amostraDrenagemContatoQA
	primeira := true
	falta := esperarProvaCgroupQA(3*time.Second, func() string {
		ultima = medir(false)
		if primeira {
			emitirDrenagemContatoQA(t, inicio, "referencia-fechada", ultima)
			primeira = false
		}
		return faltaDrenagemContatoQA(ultima)
	})
	emitirDrenagemContatoQA(t, inicio, "final", ultima)
	if falta != "" || !compativel {
		t.Fatal("drenagem-contato: comparação ou prova final inconclusiva")
	}
}

func resumirDrenagemRetidaContatoQA(primeira, segunda []amostraDrenagemContatoQA) (compativel, positivo bool) {
	// A segunda amostra continua sendo o critério de compatibilidade da comparação.
	// O resumo não perde um positivo transitório observado na primeira.
	_, positivoPrimeira := avaliarDrenagemRetidaContatoQA(primeira)
	compativel, positivoSegunda := avaliarDrenagemRetidaContatoQA(segunda)
	return compativel, positivoPrimeira || positivoSegunda
}

func avaliarDrenagemRetidaContatoQA(amostras []amostraDrenagemContatoQA) (compativel, positivo bool) {
	compativel = true
	for _, a := range amostras {
		if a.falta == "" {
			continue
		}
		st, err := contadoresCgroupQA(a.estado.stat)
		if a.afetado && a.falta == "descendentes_em_remocao" && err == nil && st["nr_dying_descendants"] > 0 {
			positivo = true
		} else {
			compativel = false
		}
	}
	return compativel, positivo
}

// O helper nasce no cgroup fixado. Só então cria o namespace, sem montar
// nada, para que sua raiz retenha a folha e não o cgroup do provisionador.
func executarCargaContatoQA(t *testing.T, folha *cgroupQA, observar func(int)) *os.File {
	t.Helper()
	ctx, cancelar := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancelar()
	cmd := exec.CommandContext(ctx, "/usr/bin/unshare", "--cgroup", "/usr/bin/bash", "-euc", `
		test "$(</proc/self/cgroup)" = '0::/'
		printf R
		IFS= read -r fim
		test "$fim" = S
	`)
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
	cmd.SysProcAttr = &syscall.SysProcAttr{UseCgroupFD: true, CgroupFD: int(folha.ancora.Fd())}
	entrada, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal("drenagem-contato: barreira de saída indisponível")
	}
	defer entrada.Close()
	saida, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal("drenagem-contato: barreira de prontidão indisponível")
	}
	defer saida.Close()
	if cmd.Start() != nil {
		t.Fatal("drenagem-contato: entrada atômica da carga não confirmada")
	}
	esperou := false
	defer func() {
		if !esperou {
			cancelar()
			_ = cmd.Wait()
		}
	}()
	var pronto [1]byte
	if _, err := io.ReadFull(saida, pronto[:]); err != nil || pronto[0] != 'R' {
		t.Fatal("drenagem-contato: criação do namespace sintético não confirmada")
	}
	pid := cmd.Process.Pid
	caminho, err := lerProcCgroupQA(pid)
	if err != nil || caminho != "/"+folhaDrenagemContatoQA {
		t.Fatal("drenagem-contato: filiação da carga não confirmada")
	}
	ref, err := os.Open(fmt.Sprintf("/proc/%d/ns/cgroup", pid))
	if err != nil {
		t.Fatal("drenagem-contato: descritor de namespace indisponível")
	}
	entregou := false
	defer func() {
		if !entregou {
			_ = ref.Close()
		}
	}()
	interno, e1 := ref.Stat()
	externo, e2 := os.Stat("/proc/self/ns/cgroup")
	if e1 != nil || e2 != nil || os.SameFile(interno, externo) {
		t.Fatal("drenagem-contato: namespace da carga não é distinto")
	}
	observar(pid)
	if _, err := io.WriteString(entrada, "S\n"); err != nil {
		t.Fatal("drenagem-contato: entrega da saída não confirmada")
	}
	err = cmd.Wait()
	esperou = true
	if err != nil || estadoSaidaCgroupQA(cmd.ProcessState) != "saida_zero" {
		t.Fatal("drenagem-contato: saída zero da carga não confirmada")
	}
	entregou = true
	return ref
}

func amostrarDrenagemContatoQA(raiz *os.Root, ramo string, pin *cgroupQA, esperados uint64) (estadoCgroupQA, string) {
	info, err := raiz.Lstat(ramo)
	if err != nil || !os.SameFile(info, pin.info) {
		return estadoCgroupQA{}, "pins"
	}
	a, e1 := lerCgroupQA(pin.raiz, "cgroup.events")
	b, e2 := lerCgroupQA(pin.raiz, "cgroup.stat")
	d, e3 := lerCgroupQA(pin.raiz, "cgroup.procs")
	e := estadoCgroupQA{eventos: a, stat: b, procs: d}
	switch {
	case e1 != nil:
		return e, "leitura_eventos"
	case e2 != nil:
		return e, "leitura_estatisticas"
	case e3 != nil:
		return e, "leitura_processos"
	default:
		return e, e.faltaVazio(esperados)
	}
}

// Projeta somente contagens e a primeira condição da mesma leitura.
func diagnosticoDrenagemContatoQA(e estadoCgroupQA, falta string) string {
	ev, erroEv := contadoresCgroupQA(e.eventos)
	st, erroSt := contadoresCgroupQA(e.stat)
	contador := func(m map[string]uint64, err error, chave string) string {
		if err != nil {
			return "invalido"
		}
		if n, ok := m[chave]; ok {
			return fmt.Sprint(n)
		}
		return "ausente"
	}
	ps, erroPs := membrosCgroupQA(e.procs)
	processos := "invalido"
	if erroPs == nil && falta != "leitura_processos" && falta != "pins" {
		processos = fmt.Sprint(len(ps))
	}
	if falta == "" {
		falta = "nenhuma"
	}
	valor := fmt.Sprintf("populated=%s processos_diretos=%s nr_descendants=%s nr_dying_descendants=%s primeira_condicao=%s",
		contador(ev, erroEv, "populated"), processos, contador(st, erroSt, "nr_descendants"), contador(st, erroSt, "nr_dying_descendants"), falta)
	if falta != "nenhuma" && erroSt == nil {
		for _, chave := range []string{"nr_dying_subsys_cpu", "nr_dying_subsys_memory", "nr_dying_subsys_pids"} {
			if n, ok := st[chave]; ok {
				valor += fmt.Sprintf(" %s=%d", chave, n)
			}
		}
	}
	return valor
}
