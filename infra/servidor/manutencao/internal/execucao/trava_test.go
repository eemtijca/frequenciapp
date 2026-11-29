// Exercita a mesma trava operacional com outro processo e com dois motores Go.
package execucao_test

import (
	"bufio"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	motor "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

var alvo = strings.Repeat("a", 64)
var pedido = motor.Pedido{Acao: motor.Atualizar, PlanoSHA256: strings.Repeat("b", 64)}

func fixture(t *testing.T) (motor.Configuracao, string) {
	t.Helper()
	base := t.TempDir()
	if err := os.Chmod(base, 0700); err != nil {
		t.Fatal(err)
	}
	cfg := motor.Configuracao{
		Alvo:           alvo,
		RaizTrava:      filepath.Join(base, "locks"),
		RaizJournal:    filepath.Join(base, "journal-motor"),
		ConferirLegado: func(context.Context) (string, error) { return alvo, nil },
	}
	for _, dir := range []string{cfg.RaizTrava, cfg.RaizJournal} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	lock := filepath.Join(cfg.RaizTrava, "operacoes-"+alvo+".lock")
	if err := os.WriteFile(lock, []byte("trava preexistente\n"), 0600); err != nil {
		t.Fatal(err)
	}
	return cfg, lock
}

func abrir(t *testing.T, cfg motor.Configuracao) *motor.Motor {
	t.Helper()
	m, err := motor.Abrir(cfg)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func observar(_ context.Context, tentativa motor.Tentativa) (motor.Evidencia, error) {
	return motor.Evidencia{IntencaoSHA256: tentativa.IntencaoSHA256, Desfecho: motor.Aplicado, ProvaSHA256: strings.Repeat("c", 64)}, nil
}

func semEfeitos(context.Context, motor.Tentativa) error { return nil }

func TestTravaFisicaCompartilhadaComDescritorLegado(t *testing.T) {
	cfg, lock := fixture(t)
	antes, err := os.Stat(lock)
	if err != nil {
		t.Fatal(err)
	}
	m, outro := abrir(t, cfg), abrir(t, cfg)
	ctx, cancelar := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancelar()
	cmd := exec.CommandContext(ctx, "/bin/bash", "-ec", `exec 9>>"$1"; /usr/bin/flock -n 9; printf 'ocupada\n'; read -r liberar`, "teste", lock)
	entrada, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	saida, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	if linha, err := bufio.NewReader(saida).ReadString('\n'); err != nil || linha != "ocupada\n" {
		t.Fatalf("trava externa não confirmada: %q: %v", linha, err)
	}

	naoChamar := func(context.Context, motor.Tentativa) error { t.Fatal("efeito concorrente alcançado"); return nil }
	if _, err := m.Executar(ctx, pedido, naoChamar, observar); !errors.Is(err, motor.ErrOcupado) {
		t.Fatalf("trava externa não impediu Go: %v", err)
	}
	vazio(t, cfg.RaizJournal)
	if _, err := entrada.Write([]byte("liberar\n")); err != nil {
		t.Fatal(err)
	}
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}

	ocupada, liberar := make(chan struct{}), make(chan struct{})
	feito := make(chan error, 1)
	liberado := false
	defer func() {
		if !liberado {
			close(liberar)
		}
	}()
	go func() {
		_, err := m.Executar(ctx, pedido, func(context.Context, motor.Tentativa) error {
			close(ocupada)
			<-liberar
			return nil
		}, observar)
		feito <- err
	}()
	select {
	case <-ocupada:
	case err := <-feito:
		t.Fatalf("efeito não alcançado: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if _, err := outro.Executar(ctx, pedido, naoChamar, observar); !errors.Is(err, motor.ErrOcupado) {
		t.Fatalf("segundo Go alcançou a operação: %v", err)
	}
	probe := func() error {
		return exec.CommandContext(ctx, "/bin/bash", "-ec", `exec 9>>"$1"; /usr/bin/flock -n -E 78 9`, "teste", lock).Run()
	}
	var saidaProbe *exec.ExitError
	if err := probe(); !errors.As(err, &saidaProbe) || saidaProbe.ExitCode() != 78 {
		t.Fatalf("Go não reteve a trava legada: %v", err)
	}
	close(liberar)
	liberado = true
	if err := <-feito; err != nil {
		t.Fatal(err)
	}
	if err := probe(); err != nil {
		t.Fatalf("Go não liberou a trava: %v", err)
	}
	depois, err := os.Stat(lock)
	if err != nil || !os.SameFile(antes, depois) {
		t.Fatalf("inode da trava mudou: %v", err)
	}
	b, err := os.ReadFile(lock)
	if err != nil || string(b) != "trava preexistente\n" {
		t.Fatalf("trava não preservada: %q: %v", b, err)
	}
}

func vazio(t *testing.T, caminho string) {
	t.Helper()
	entradas, err := os.ReadDir(caminho)
	if err != nil || len(entradas) != 0 {
		t.Fatalf("journal não está vazio: %v: %v", entradas, err)
	}
}
