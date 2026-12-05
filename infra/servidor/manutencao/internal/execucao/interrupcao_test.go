// Interrompe o executor Linux durante o efeito e verifica a retomada sem replay.
package execucao_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	motor "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestExecutorFixture(t *testing.T) {
	const inicio = "--fixture-execucao"
	if len(os.Args) != 6 || os.Args[2] != "--" || os.Args[3] != inicio {
		return
	}
	cfg := motor.Configuracao{
		Alvo: alvo, RaizTrava: os.Args[4], RaizJournal: os.Args[5],
		ConferirLegado: func(context.Context) (string, error) { return alvo, nil },
	}
	m := abrir(t, cfg)
	_, err := m.Executar(t.Context(), pedido, func(_ context.Context, v motor.Tentativa) error {
		// Este artefato sintético é observado separadamente do journal.
		f, err := os.OpenFile(filepath.Join(filepath.Dir(cfg.RaizJournal), "efeito"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintln(f, v.IntencaoSHA256)
		if err = errors.Join(err, f.Sync(), f.Close()); err != nil {
			return err
		}
		fmt.Println(v.Operacao, v.IntencaoSHA256)
		_, _ = io.Copy(io.Discard, os.Stdin)
		return errors.New("fixture terminou sem SIGKILL")
	}, observar)
	t.Fatalf("executor saiu sem SIGKILL: %v", err)
}

func TestSIGKILLDeixaTentativaBloqueadaAteObservacaoIndependente(t *testing.T) {
	cfg, _ := fixture(t)
	ctx, cancelar := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancelar()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestExecutorFixture$", "--", "--fixture-execucao", cfg.RaizTrava, cfg.RaizJournal)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	saida, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	entrada, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer entrada.Close()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	linha, err := bufio.NewReader(saida).ReadString('\n')
	campos := strings.Fields(linha)
	if err != nil || len(campos) != 2 || len(campos[0]) != 36 || len(campos[1]) != 64 {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		t.Fatalf("ponto de interrupção não alcançado: %q, %v (%s)", linha, err, &stderr)
	}
	m := abrir(t, cfg)
	naoObservar := func(context.Context, motor.Tentativa) (motor.Evidencia, error) {
		t.Fatal("observação concorrente alcançada")
		return motor.Evidencia{}, nil
	}
	if _, err := m.Retomar(ctx, naoObservar); !errors.Is(err, motor.ErrOcupado) {
		t.Fatalf("retomada concorrente não bloqueada: %v", err)
	}
	if err := cmd.Process.Signal(syscall.SIGKILL); err != nil {
		t.Fatal(err)
	}
	var saidaProcesso *exec.ExitError
	if err := cmd.Wait(); !errors.As(err, &saidaProcesso) || saidaProcesso.Sys().(syscall.WaitStatus).Signal() != syscall.SIGKILL || ctx.Err() != nil {
		t.Fatalf("executor esperado não terminou por SIGKILL: %v", err)
	}

	naoAplicar := func(context.Context, motor.Tentativa) error {
		t.Fatal("nova aplicação alcançada após SIGKILL")
		return nil
	}
	if _, err := m.Executar(ctx, pedido, naoAplicar, naoObservar); !errors.Is(err, motor.ErrIncerta) {
		t.Fatalf("operação nova não bloqueada após SIGKILL: %v", err)
	}
	if _, err := m.Retomar(ctx, func(context.Context, motor.Tentativa) (motor.Evidencia, error) {
		return motor.Evidencia{}, errors.New("sonda indisponível")
	}); !errors.Is(err, motor.ErrIncerta) {
		t.Fatalf("falha da sonda desbloqueou o journal: %v", err)
	}
	if _, err := os.Stat(filepath.Join(cfg.RaizJournal, campos[0], "desfecho.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("desfecho fabricado: %v", err)
	}
	if resultado, err := m.Retomar(ctx, func(_ context.Context, v motor.Tentativa) (motor.Evidencia, error) {
		prova, err := os.ReadFile(filepath.Join(filepath.Dir(cfg.RaizJournal), "efeito"))
		if err != nil || string(prova) != campos[1]+"\n" || v.Operacao != campos[0] || v.IntencaoSHA256 != campos[1] {
			return motor.Evidencia{}, errors.New("efeito sintético ou intenção divergente")
		}
		return motor.Evidencia{IntencaoSHA256: v.IntencaoSHA256, Desfecho: motor.Aplicado, ProvaSHA256: fmt.Sprintf("%x", sha256.Sum256(prova))}, nil
	}); err != nil || resultado.Desfecho != motor.Aplicado {
		t.Fatalf("efeito comprovado não reconciliado: %+v, %v", resultado, err)
	}
	if _, err := abrir(t, cfg).Retomar(ctx, naoObservar); !errors.Is(err, motor.ErrSemPendencia) {
		t.Fatalf("conclusão não foi relida: %v", err)
	}
	if entradas, err := os.ReadDir(cfg.RaizJournal); err != nil || len(entradas) != 1 || entradas[0].Name() != campos[0] {
		t.Fatalf("tentativa repetida: %v, %v", entradas, err)
	}
}
