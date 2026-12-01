// Exercita o protocolo e a decisão de drenagem sem montar nem escrever cgroups.
package runtimecompose

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestDDLPrimeiroPaiMotivoAdmissao(t *testing.T) {
	if os.Geteuid() == 0 && os.Getegid() == 0 && os.Getpid() != 1 {
		t.Skip("sonda da recusa de identidade fora da VM")
	}
	canal, err := admitirRodadaPrimeiroPaiQA()
	if canal != nil {
		_ = canal.Close()
		t.Fatal("identidade local admitida")
	}
	if !errors.Is(err, errCgroupQA) || !strings.Contains(err.Error(), "identidade do provisionador") {
		t.Fatalf("recusa sem identificação da etapa: %v", err)
	}
}

func TestDDLPrimeiroPaiMontagensSemAdmissao(t *testing.T) {
	// O processo pode sair antes de apresentar seu tmpfs. Uma nova captura
	// do observador externo não depende do testemunho interno nessa etapa.
	semMontagens, err := fixarMontagensAntesAdmissaoQA()
	if err != nil || !semMontagens(nil) {
		t.Fatalf("não foi possível confirmar o retrato externo anterior à admissão: %v", err)
	}
	var semRodada testemunhoMontagensEngineQA
	if semMontagens(&semRodada) {
		t.Fatal("retrato sem testemunho interno aceito depois da autorização")
	}
}

func TestDDLPrimeiroPaiEncerraRecusaAntesDeA(t *testing.T) {
	for _, caso := range []struct {
		nome                        string
		bloqueado, drenada, recolhe bool
	}{
		{"sem_filho_e_vazia", false, true, true},
		{"sem_prova_de_drenagem", false, false, false},
		{"filho_não_recolhido", true, true, false},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			var esperarFilho func() bool
			if caso.bloqueado {
				liberar := make(chan struct{})
				defer close(liberar)
				esperarFilho = func() bool { <-liberar; return true }
			}
			fim := make(chan error, 1)
			recolheu := make(chan struct{}, 1)
			go func() {
				fim <- encerrarRecusaCgroupQA(25*time.Millisecond, esperarFilho,
					func() bool { return caso.drenada }, func() error { recolheu <- struct{}{}; return nil })
			}()
			select {
			case err := <-fim:
				if (err == nil) != caso.recolhe || (len(recolheu) == 1) != caso.recolhe {
					t.Fatalf("decisão de recolhimento incorreta: %v", err)
				}
			case <-time.After(time.Second):
				t.Fatal("recusa ficou esperando o filho após esgotar o prazo")
			}
		})
	}
}

func TestDDLPrimeiroPaiComprovaSaidaAntesDeRecolher(t *testing.T) {
	for _, caso := range []struct {
		nome, comando string
		iniciar       bool
	}{
		{"saída_não_zero", "exit 17", true},
		{"saída_por_sinal", "kill -TERM $$", true},
		{"espera_sem_estado", "exit 0", false},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			cmd := exec.Command("/bin/sh", "-c", caso.comando)
			if caso.iniciar {
				if err := cmd.Start(); err != nil {
					t.Fatal(err)
				}
			}
			recolheu := false
			err := encerrarRecusaCgroupQA(time.Second, func() bool { return confirmarSaidaPreAdmissaoQA(cmd) },
				func() bool { return true }, func() error { recolheu = true; return nil })
			if recolheu != caso.iniciar || (err == nil) != caso.iniciar {
				t.Fatalf("recolhimento sem confirmação de saída ou recusa indevida: recolheu=%t, %v", recolheu, err)
			}
		})
	}
}

func TestDDLPrimeiroPaiTestemunhoCgroup(t *testing.T) {
	const base = "42 30 0:31 / /sys/fs/cgroup rw,nosuid,nodev,noexec - cgroup2 cgroup2 rw\n"
	const clone = "43 30 0:31 / /outro rw - cgroup2 cgroup2 rw\n"
	if !montagemUnicaCgroupQA(base) || montagemUnicaCgroupQA(base+clone) {
		t.Fatal("montagem canônica ou alias não distinguidos")
	}
	g := estadoCgroupQA{"populated 0\nfrozen 0\n", "nr_descendants 6\nnr_dying_descendants 0\n", ""}
	if !g.vazio(6) {
		t.Fatal("estrutura fixa vazia recusada")
	}
	for _, caso := range []struct {
		nome string
		e    estadoCgroupQA
	}{
		{"descendente_vivo", estadoCgroupQA{"populated 1\n", g.stat, ""}},
		{"processo_direto", estadoCgroupQA{g.eventos, g.stat, "42\n"}},
		{"descendente_extra", estadoCgroupQA{g.eventos, "nr_descendants 7\nnr_dying_descendants 0\n", ""}},
		{"descendente_em_recolhimento", estadoCgroupQA{g.eventos, "nr_descendants 6\nnr_dying_descendants 1\n", ""}},
		{"evento_ambiguo", estadoCgroupQA{"populated 1\npopulated 0\n", g.stat, ""}},
		{"contador_ausente", estadoCgroupQA{g.eventos, "nr_descendants 6\n", ""}},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			if caso.e.vazio(6) {
				t.Fatal("testemunho inseguro aceito")
			}
		})
	}
}

func TestDDLPrimeiroPaiAdmissaoCgroup(t *testing.T) {
	for _, caso := range []string{"correspondente", "substituido", "sem_descritor", "tipo_de_fs"} {
		t.Run(caso, func(t *testing.T) {
			c, filho, err := parRetencaoPrimeiroPaiQA()
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			defer filho.Close()
			if err := credenciaisRetencaoQA(c, true); err != nil {
				t.Fatal(err)
			}
			raiz := t.TempDir()
			pin, err := os.Stat(raiz)
			if err != nil {
				t.Fatal(err)
			}
			outro := raiz
			if caso == "substituido" {
				outro = t.TempDir()
			}
			cmd := exec.Command(os.Args[0], "-test.run=^TestAuxiliarCgroupPrimeiroPai$")
			cmd.Env = []string{"FA_QA_SONDA_CGROUP=" + outro, "FA_QA_CASO_CGROUP=" + caso}
			cmd.ExtraFiles = []*os.File{filho}
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() {
				if cmd.ProcessState == nil {
					_ = cmd.Process.Kill()
					_ = cmd.Wait()
				}
			}()
			_ = filho.Close()
			conferir := func(fd int) bool {
				i, err := os.Stat("/proc/self/fd/" + strconv.Itoa(fd))
				return err == nil && os.SameFile(i, pin)
			}
			if caso == "tipo_de_fs" {
				conferir = func(fd int) bool { return confereDescritorCgroupQA(fd, pin) }
			}
			pid, err := receberProvaCgroupQA(c, uint32(os.Geteuid()), uint32(os.Getegid()), conferir)
			if caso == "correspondente" {
				if err != nil || pid != cmd.Process.Pid {
					t.Fatalf("processo ou pin divergente: %d %v", pid, err)
				}
				if _, err := c.Write([]byte{'A'}); err != nil {
					t.Fatal(err)
				}
				if err := cmd.Wait(); err != nil {
					t.Fatal(err)
				}
			} else if !errors.Is(err, errCgroupQA) || pid != 0 {
				t.Fatal("prova inválida admitida")
			}
		})
	}
}

func TestAuxiliarCgroupPrimeiroPai(t *testing.T) {
	nome := os.Getenv("FA_QA_SONDA_CGROUP")
	if nome == "" {
		t.Skip("processo benigno da sonda cgroup offline")
	}
	f := os.NewFile(3, "canal da sonda")
	c, err := abrirCanalAtorQA(f)
	_ = f.Close()
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	arq, err := os.Open(nome)
	if err != nil {
		t.Fatal(err)
	}
	defer arq.Close()
	var direitos []byte
	if os.Getenv("FA_QA_CASO_CGROUP") != "sem_descritor" {
		direitos = syscall.UnixRights(int(arq.Fd()))
	}
	err = transmitirRetencaoPrimeiroPaiQA(context.Background(), c, 'A', direitos)
	if os.Getenv("FA_QA_CASO_CGROUP") == "correspondente" && err != nil {
		t.Fatal(err)
	}
}

func TestDDLPrimeiroPaiLiberacaoCgroup(t *testing.T) {
	for _, caso := range []string{"vazio", "descendente_vivo", "residuo", "canal_perdido"} {
		t.Run(caso, func(t *testing.T) {
			nome := filepath.Join(t.TempDir(), "trava")
			f, err := os.OpenFile(nome, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			outra, err := os.Open(nome)
			if err != nil {
				t.Fatal(err)
			}
			defer outra.Close()
			if syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
				t.Fatal("flock não obtido")
			}
			guardiao, filho, err := parRetencaoPrimeiroPaiQA()
			if err != nil {
				t.Fatal(err)
			}
			defer guardiao.Close()
			c, err := abrirCanalAtorQA(filho)
			_ = filho.Close()
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			e := estadoCgroupQA{"populated 0\n", "nr_descendants 0\nnr_dying_descendants 0\n", ""}
			if caso == "descendente_vivo" {
				e.eventos = "populated 1\n"
			}
			if caso == "residuo" {
				e.stat = "nr_descendants 1\nnr_dying_descendants 0\n"
			}
			quiescente := make(chan struct{})
			fim := make(chan error, 1)
			go func() {
				fim <- guardarRetencaoComProvaQA(guardiao, quiescente, func() error {
					if e.vazio(0) {
						return nil
					}
					return errCgroupQA
				})
			}()
			ctx := t.Context()
			if err := transmitirRetencaoPrimeiroPaiQA(ctx, c, 'P', syscall.UnixRights(int(f.Fd()))); err != nil {
				t.Fatal(err)
			}
			if err := f.Close(); err != nil {
				t.Fatal(err)
			}
			if caso == "canal_perdido" {
				_ = c.Close()
				err = errCgroupQA
			} else {
				err = transmitirRetencaoPrimeiroPaiQA(ctx, c, 'L', nil)
			}
			if (err == nil) != (caso == "vazio") {
				t.Fatal("decisão de liberação não corresponde à prova")
			}
			lock := func() error { return syscall.Flock(int(outra.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) }
			if caso != "vazio" && !errors.Is(lock(), syscall.EWOULDBLOCK) {
				t.Fatal("guardião soltou a descrição sem prova")
			}
			close(quiescente)
			select {
			case e := <-fim:
				if (e == nil) != (caso == "vazio") {
					t.Fatalf("resultado do guardião: %v", e)
				}
			case <-time.After(time.Second):
				t.Fatal("guardião não recolhido após testemunho")
			}
			if lock() != nil {
				t.Fatal("trava não devolvida após testemunho")
			}
		})
	}
}
