//go:build integration

// Exercita o guardião com processos benignos e um flock real, sem Engine nem SQL.
package compose

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

func TestDDLPrimeiroPaiRetencaoExterna(t *testing.T) {
	if os.Geteuid() != uidAtorSocketQA {
		t.Skip("o arquivo de trava sintético pertence ao UID do ator")
	}
	for _, caso := range []string{"ator", "broker", "provisionador"} {
		t.Run(caso, func(t *testing.T) {
			ctx, cancelar := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancelar()
			lock := filepath.Join(t.TempDir(), "trava")
			if err := os.WriteFile(lock, nil, 0600); err != nil {
				t.Fatal(err)
			}
			guardiao, provisionador, err := parRetencaoPrimeiroPaiQA()
			if err != nil {
				t.Fatal(err)
			}
			defer guardiao.Close()
			defer provisionador.Close()
			// Só o recolhimento do processo que representa o recurso fecha
			// a prova externa. O provisionador pode morrer enquanto ele vive.
			recurso := exec.CommandContext(ctx, "/bin/sh", "-c", "read -r fim")
			vida, err := recurso.StdinPipe()
			if err != nil || recurso.Start() != nil {
				t.Fatal("recurso sintético não iniciado")
			}
			defer vida.Close()
			quiescente := make(chan struct{})
			go func() { _ = recurso.Wait(); close(quiescente) }()
			fim := make(chan error, 1)
			go func() { fim <- guardarRetencaoPrimeiroPaiQA(guardiao, quiescente) }()
			cmd := exec.CommandContext(ctx, "/proc/self/exe", "-test.run=^TestAuxiliarRetencaoPrimeiroPai$")
			cmd.Env = []string{"FA_QA_FLOCK_EXTERNO=" + lock, "FA_QA_FALHA_PROVISIONADOR=" + caso}
			cmd.ExtraFiles = []*os.File{provisionador}
			entrada, err := cmd.StdinPipe()
			if err != nil {
				t.Fatal(err)
			}
			saida, err := cmd.StdoutPipe()
			if err != nil || cmd.Start() != nil {
				t.Fatal("provisionador sintético não iniciado")
			}
			defer func() {
				if cmd.ProcessState == nil {
					_ = cmd.Process.Kill()
					_ = cmd.Wait()
				}
			}()
			_ = provisionador.Close()
			if sinal, err := bufio.NewReader(saida).ReadString('\n'); err != nil || sinal != "retenção confirmada\n" {
				t.Fatalf("provisionador não recebeu o ACK: %q", sinal)
			}
			concorrente, err := os.Open(lock)
			if err != nil {
				t.Fatal(err)
			}
			defer concorrente.Close()
			if caso == "provisionador" {
				if err := cmd.Process.Kill(); err != nil {
					t.Fatal(err)
				}
			} else {
				_ = entrada.Close()
			}
			err = cmd.Wait()
			var saidaErro *exec.ExitError
			if !errors.As(err, &saidaErro) || (caso != "provisionador" && saidaErro.ExitCode() != 3) || ctx.Err() != nil {
				t.Fatalf("desfecho inesperado do provisionador: %v", err)
			}
			// Dá ao guardião a oportunidade de ler EOF enquanto a prova
			// externa ainda não existe. Retornar aqui já seria uma falha.
			select {
			case <-fim:
				t.Fatal("guardião aceitou EOF como quiescência")
			case <-time.After(100 * time.Millisecond):
			}
			if err := syscall.Flock(int(concorrente.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
				t.Fatalf("saída do provisionador liberou a trava antes da quiescência externa: %v", err)
			}
			if _, err := fmt.Fprintln(vida, "fim"); err != nil {
				t.Fatal(err)
			}
			select {
			case err := <-fim:
				if err == nil || ctx.Err() != nil || syscall.Flock(int(concorrente.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
					t.Fatalf("trava não devolvida após quiescência ou falha convertida em sucesso: %v", err)
				}
			case <-ctx.Done():
				t.Fatal("guardião não recolhido")
			}
		})
	}
}

func TestDDLPrimeiroPaiDevolveRetencaoAoLeitor(t *testing.T) {
	if os.Geteuid() != uidAtorSocketQA {
		t.Skip("o arquivo de trava sintético pertence ao UID do ator")
	}
	ctx, cancelar := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancelar()
	partida, ocupada := prepararTravaFinalizacaoQA(t, t.TempDir())
	guardiao, f, err := parRetencaoPrimeiroPaiQA()
	if err != nil {
		t.Fatal(err)
	}
	defer guardiao.Close()
	c, err := abrirCanalAtorQA(f)
	_ = f.Close()
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	quiescente := make(chan struct{})
	defer close(quiescente)
	fim := make(chan error, 1)
	go func() { fim <- guardarRetencaoPrimeiroPaiQA(guardiao, quiescente) }()
	if transmitirRetencaoPrimeiroPaiQA(ctx, c, 'P', syscall.UnixRights(partida.descritor)) != nil ||
		transmitirRetencaoPrimeiroPaiQA(ctx, c, 'L', nil) != nil || !ocupada() {
		t.Fatal("o guardião não devolveu só a sua cópia")
	}
	select {
	case err := <-fim:
		if err != nil || partida.fechar() != nil || ocupada() {
			t.Fatal("o leitor não pode adquirir o inode após a devolução")
		}
	case <-ctx.Done():
		t.Fatal("o guardião não concluiu a devolução")
	}
}

func TestAuxiliarRetencaoPrimeiroPai(t *testing.T) {
	nome := os.Getenv("FA_QA_FLOCK_EXTERNO")
	if nome == "" {
		t.Skip("subprocesso sintético da retenção externa")
	}
	f := os.NewFile(3, "canal externo")
	c, err := abrirCanalAtorQA(f)
	_ = f.Close()
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	trava, err := os.Open(nome)
	if err != nil {
		t.Fatal(err)
	}
	defer trava.Close()
	if syscall.Flock(int(trava.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil ||
		transmitirRetencaoPrimeiroPaiQA(t.Context(), c, 'P', syscall.UnixRights(int(trava.Fd()))) != nil {
		t.Fatal("descrição de flock não retida")
	}
	fmt.Println("retenção confirmada")
	_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
	var ator, broker error
	if os.Getenv("FA_QA_FALHA_PROVISIONADOR") == "ator" {
		ator = errAtorPrimeiroPaiQA
	} else {
		broker = errAtorPrimeiroPaiQA
	}
	final := finalizarAdocaoPrimeiroPaiQA{
		conferir: func(context.Context, string) error { t.Fatal("conferência após falha"); return nil },
		limpar:   func(context.Context) error { t.Fatal("limpeza após falha"); return nil },
	}
	if final.recolher(t.Context(), id("a"), ator, broker) == nil {
		t.Fatal("falha foi confirmada como sucesso")
	}
	os.Exit(3) // A saída encerra o provisionador sem defers nem finalizadores Go.
}
