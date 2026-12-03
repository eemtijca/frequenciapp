//go:build integration

// Exercita os testemunhos de montagem e filiação com registros sintéticos e procfs isolado.
package compose

import (
	"maps"
	"os"
	"strings"
	"testing"
)

func TestDDLPrimeiroPaiTestemunhoMontagens(t *testing.T) {
	const base = "1 9 0:28 / / rw - tmpfs tmpfs rw\n2 1 0:29 / /run rw - tmpfs tmpfs rw\n"
	o := origemMontagensEngineQA{dispositivoMontagemQA{0, 29}, 2}
	for _, caso := range []struct {
		nome, extra string
		valido      bool
	}{
		{"sem_residuo", "", true},
		{"run_empilhado", "3 2 0:41 / /run rw - tmpfs tmpfs rw\n", false},
		{"bind_relativo_em_alias", "3 1 0:29 /fa-go/adocao/dados /alias rw - tmpfs tmpfs rw\n", false},
		{"bind_relativo_referencia", "3 1 0:29 /fa-go/referencia/dados /alias rw - tmpfs tmpfs rw\n", false},
		{"bind_ancestral", "3 1 0:29 /fa-go /alias rw - tmpfs tmpfs rw\n", false},
		{"bind_run_inteiro", "3 1 0:29 / /alias rw - tmpfs tmpfs rw\n", false},
		{"destino_protegido_escapado", "3 2 0:40 / /run/fa-go/adocao/com\\040espaco rw - tmpfs tmpfs rw\n", false},
		{"origem_escapada", "3 1 0:29 /fa-go/adocao/com\\040barra\\134nome /alias rw - tmpfs tmpfs rw\n", false},
		{"caminho_inocente_parecido", "3 1 0:29 /fa-go/adocao-outra /run/fa-go/referencia2 rw - tmpfs tmpfs rw\n", true},
		{"outro_tmpfs_mesmo_caminho_relativo", "3 1 0:41 /fa-go/adocao/dados /alias rw - tmpfs tmpfs rw\n", true},
		{"dispositivo_invalido", "3 1 0:nao / /alias rw - tmpfs tmpfs rw\n", false},
		{"escape_invalido", "3 1 0:29 /fa-go/adocao\\022 /alias rw - tmpfs tmpfs rw\n", false},
		{"id_duplicado", "2 1 0:41 / /alias rw - tmpfs tmpfs rw\n", false},
		{"linha_truncada", "3 1 0:29 /fa-go /alias rw - tmpfs tmpfs rw", false},
		{"sem_separador", "3 1 0:29 /fa-go /alias rw tmpfs tmpfs rw\n", false},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			m, err := lerTabelaMontagensEngineQA(base + caso.extra)
			if (err == nil && o.semMontagens(m, true)) != caso.valido {
				t.Fatal("veredito incorreto sobre as montagens do observacao")
			}
		})
	}
	m, err := lerTabelaMontagensEngineQA(base)
	if err != nil || o.semMontagens(m, false) || (origemMontagensEngineQA{}).semMontagens(m, false) {
		t.Fatal("guardião aceitou a projeção da rodada ou a ausência do pin")
	}
	alterada, err := lerTabelaMontagensEngineQA(base + "3 1 0:42 /referencia/dados /alias rw - tmpfs tmpfs rw\n")
	if err != nil || !o.semMontagens(alterada, true) || maps.Equal(m, alterada) {
		t.Fatal("o tmpfs posterior da referência não foi distinguido da tabela admitida")
	}
	delete(m, 2)
	if o.semMontagens(m, true) {
		t.Fatal("aceitou a perda da montagem canônica")
	}
}

func TestDDLPrimeiroPaiPinMontagensProc(t *testing.T) {
	if os.Getenv("FA_QA_PIN_MONTAGENS") != "1" {
		t.Skip("exige /run em tmpfs privado com /run/fa-go")
	}
	proc, err := abrirProcMontagensQA(os.Getpid())
	if err != nil {
		t.Fatal("procfs indisponível")
	}
	defer proc.Close()
	run, origem, err := pinoRunMontagensQA(proc)
	if err != nil {
		t.Fatal("pin físico de /run não confirmado")
	}
	defer run.Close()
	ns, err := os.Stat(caminhoProcMontagensQA(proc, "ns/mnt"))
	if err != nil {
		t.Fatal("identidade do namespace de montagem não confirmada")
	}
	tabela, err := capturarTabelaMontagensQA(proc, ns)
	if err != nil {
		t.Fatal("captura procfs não confirmada")
	}
	fixada := tabela[origem.idRun]
	if fixada.dispositivo != origem.dispositivo || fixada.raiz != "/" || fixada.alvo != "/run" || fixada.tipo != "tmpfs" {
		t.Fatal("pin de /run não corresponde à montagem canônica")
	}
	t.Logf("pin de /run confirmado: ID %d", origem.idRun)
	for id, m := range tabela {
		if id != origem.idRun && m.alvo == "/run" {
			t.Logf("outra montagem no alvo /run: ID %d", id)
		}
	}
	if !origem.semMontagens(tabela, true) {
		t.Fatal("semMontagens recusou o retrato da rodada")
	}
	var prova testemunhoMontagensEngineQA
	if !prova.observar(os.Getpid(), true) {
		t.Fatal("observacao não admitiu as montagens da rodada")
	}
	defer prova.run.Close()
	if !prova.observar(os.Getpid(), true) || prova.observar(os.Getpid(), false) || prova.observar(0, true) {
		t.Fatal("identidade do observacao não foi preservada")
	}
}

func TestDDLPrimeiroPaiPapeisEngineCgroup(t *testing.T) {
	for _, c := range []struct {
		papel              papelEngineQA
		adocao, referencia bool
		pai                string
	}{
		{engineTradicionalQA, true, true, ""},
		{engineAdocaoPrimeiroPaiQA, true, false, "--cgroup-parent=/cargas/adocao/docker"},
		{engineReferenciaPrimeiroPaiQA, false, true, "--cgroup-parent=/cargas/referencia/docker"},
		{"", false, false, ""},
	} {
		if c.papel.aceitaRaiz(adocaoQA) != c.adocao || c.papel.aceitaRaiz(referenciaQA) != c.referencia ||
			c.papel.aceitaRaiz("/outra") || c.papel.primeiroPai() != (c.pai != "") || (c.pai != "" && paiDockerCgroupQA(c.papel) != c.pai) {
			t.Fatalf("raiz ou pai incorreto para o papel %q", c.papel)
		}
	}
}

func TestDDLPrimeiroPaiFiliacaoContainer(t *testing.T) {
	id := strings.Repeat("a", 64)
	const inicio = "2026-11-30T00:00:00.123Z"
	m, err := lerContainerCgroupQA([]byte(id+" 21 running "+inicio+"\n"), id)
	if err != nil || m != (containerCgroupQA{21, inicio}) {
		t.Fatal("identidade viva do contêiner não identificada")
	}
	for _, ruim := range []string{strings.Repeat("b", 64) + " 21 running " + inicio, id + " 0 running " + inicio, id + " 21 exited " + inicio, id + " 21 running desconhecido"} {
		if _, err := lerContainerCgroupQA([]byte(ruim), id); err == nil {
			t.Fatal("identidade divergente, incompleta ou inativa aceita")
		}
	}
	if !sobPaiDockerCgroupQA("0::/cargas/adocao/docker/subgrupo-nao-fixado\n", engineAdocaoPrimeiroPaiQA) ||
		!sobPaiDockerCgroupQA("0::/cargas/referencia/docker/outro/subgrupo\n", engineReferenciaPrimeiroPaiQA) {
		t.Fatal("dependência indevida do nome do subgrupo do contêiner")
	}
	for _, caminho := range []string{"/cargas/adocao/daemon", "/cargas/adocao/docker", "/cargas/adocao/docker2/subgrupo", "/cargas/referencia/docker/subgrupo", "/cargas/adocao/docker/../fora"} {
		if sobPaiDockerCgroupQA("0::"+caminho+"\n", engineAdocaoPrimeiroPaiQA) {
			t.Fatal("PID fora do pai esperado aceito")
		}
	}
}
