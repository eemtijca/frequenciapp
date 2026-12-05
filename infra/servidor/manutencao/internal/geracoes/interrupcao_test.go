// Interrompe um processo real antes e depois da publicação em raiz sintética.
package geracoes_test

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
)

func TestProcessoFixture(t *testing.T) {
	if len(os.Args) < 4 || os.Args[len(os.Args)-3] != "--" {
		return // Entrada auxiliar, usada apenas pelo teste que lança o subprocesso.
	}
	raiz, ponto := os.Args[len(os.Args)-2], os.Args[len(os.Args)-1]
	parar := func() {
		fmt.Fprintln(os.Stdout, ponto)
		_, _ = io.Copy(io.Discard, os.Stdin) // O pai mantém o pipe aberto até o SIGKILL.
		t.Fatal("o processo deveria ter sido interrompido")
	}
	s := abrirFixture(t, raiz, func(ctx context.Context, ativa, candidata *geracoes.Manifesto, b io.Reader) error {
		if err := aprovar(ctx, ativa, candidata, b); err != nil {
			return err
		}
		if ponto == "prova" {
			parar() // A intenção já está persistida, mas a prova não terminou.
		}
		return nil
	})
	if err := s.Promover(context.Background(), pacoteFixture(t, 2, "motor seguinte", nil)); err != nil {
		t.Fatal(err)
	}
	if ponto != "publicada" {
		t.Fatalf("ponto desconhecido: %s", ponto)
	}
	parar()
}

func interromperFixture(t *testing.T, raiz, ponto string, verificar func()) {
	t.Helper()
	ctx, cancelar := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelar()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestProcessoFixture$", "--", raiz, ponto)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer stdin.Close()
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	esperou := false
	defer func() {
		if !esperou {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	}()
	linha, err := bufio.NewReader(stdout).ReadString('\n')
	if err != nil || linha != ponto+"\n" {
		t.Fatalf("processo não alcançou %s: %q, %v", ponto, linha, err)
	}
	verificar()
	if err := cmd.Process.Signal(syscall.SIGKILL); err != nil {
		t.Fatal(err)
	}
	err = cmd.Wait()
	esperou = true
	var saida *exec.ExitError
	if !errors.As(err, &saida) || saida.Sys().(syscall.WaitStatus).Signal() != syscall.SIGKILL || ctx.Err() != nil {
		t.Fatalf("esperava SIGKILL no processo de promoção, recebeu %v (%s)", err, &stderr)
	}
}

func TestRecuperaSelecaoAposInterrupcao(t *testing.T) {
	for _, caso := range []struct {
		ponto           string
		versao          uint64
		binarioEsperado string
	}{
		{"prova", 1, "motor inicial"},
		{"publicada", 2, "motor seguinte"},
	} {
		t.Run(caso.ponto, func(t *testing.T) {
			ctx := context.Background()
			raiz := raizFixture(t)
			marcadores := map[string]string{"journal": "operação registrada", "pin": "backup protegido", "evidencia": "ensaio anterior"}
			for nome, valor := range marcadores {
				if err := os.WriteFile(filepath.Join(raiz, nome), []byte(valor), 0600); err != nil {
					t.Fatal(err)
				}
			}
			trava := filepath.Join(raiz, "trava")
			inode, err := os.Stat(trava)
			if err != nil {
				t.Fatal(err)
			}
			s := abrirFixture(t, raiz, aprovar)
			if err := s.Inicializar(ctx, pacoteFixture(t, 1, "motor inicial", nil)); err != nil {
				t.Fatal(err)
			}
			interromperFixture(t, raiz, caso.ponto, func() {
				e, err := s.Estado()
				if err != nil || e.Piso != 2 || e.Ativa == nil || e.Ativa.Versao != caso.versao {
					t.Fatalf("estado no ponto de corte: %+v, %v", e, err)
				}
				if caso.ponto == "prova" {
					if e.Pendente == nil || e.Pendente.Versao != 2 || e.Anterior != nil {
						t.Fatalf("intenção não registrada: %+v", e)
					}
					for _, operacao := range []func() error{
						func() error { return s.Promover(ctx, pacoteFixture(t, 3, "terceiro motor", nil)) },
						s.Recuperar, s.Reverter,
					} {
						if err := operacao(); !errors.Is(err, geracoes.ErrOcupado) {
							t.Fatalf("mutação concorrente não foi recusada pela trava: %v", err)
						}
					}
				} else if e.Pendente != nil || e.Anterior == nil || e.Anterior.Versao != 1 {
					t.Fatalf("publicação sem anterior: %+v", e)
				}
			})
			s = abrirFixture(t, raiz, func(context.Context, *geracoes.Manifesto, *geracoes.Manifesto, io.Reader) error {
				t.Fatal("recuperação ou replay chamou a prova")
				return nil
			})
			if caso.ponto == "prova" {
				if _, _, err := s.Selecionada(); !errors.Is(err, geracoes.ErrPendente) {
					t.Fatalf("seleção não bloqueou intenção incerta: %v", err)
				}
			}
			for range 2 {
				if err := s.Recuperar(); err != nil {
					t.Fatal(err)
				}
				exigirSelecao(t, s, caso.versao, caso.binarioEsperado)
			}
			if caso.ponto == "publicada" {
				if err := s.Reverter(); err != nil {
					t.Fatal(err)
				}
				exigirSelecao(t, s, 1, "motor inicial")
			}
			if err := s.Promover(ctx, pacoteFixture(t, 2, "motor seguinte", nil)); !errors.Is(err, geracoes.ErrRepeticao) {
				t.Fatalf("versão reaplicada depois da interrupção: %v", err)
			}
			for nome, valor := range marcadores {
				b, err := os.ReadFile(filepath.Join(raiz, nome))
				if err != nil || string(b) != valor {
					t.Fatalf("%s não preservado: %q, %v", nome, b, err)
				}
			}
			atual, err := os.Stat(trava)
			if err != nil || !os.SameFile(inode, atual) {
				t.Fatalf("trava não preservada: %v", err)
			}
		})
	}
}
