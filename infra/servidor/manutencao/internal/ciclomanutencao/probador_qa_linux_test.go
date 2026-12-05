// Liga o ensaio PostgreSQL ao probador de ELF em um namespace irmão.
package ciclomanutencao_test

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
)

func TestProbadorIrmaoQA(t *testing.T) {
	raiz := os.Getenv("FREQUENCIAPP_CICLO_ROOTFS_QA")
	if raiz == "" {
		t.Skip("Ensaio opt-in com dois namespaces descartáveis.")
	}
	rodada, err := os.Getwd()
	precisa(t, err)
	if os.Getuid() == 0 || filepath.Dir(filepath.Dir(raiz)) != filepath.Dir(rodada) {
		t.Fatal("Projeção fora do scratch do ensaio.")
	}
	ctx, cancelar := context.WithTimeout(t.Context(), 46*time.Second)
	defer cancelar()
	type motor struct {
		m geracoes.Manifesto
		b []byte
	}
	motores := make(map[string]motor)
	for versao := uint64(1); versao <= 3; versao++ {
		b, err := os.ReadFile(filepath.Join(rodada, fmt.Sprintf("motor-%d", versao)))
		precisa(t, err)
		m := geracoes.Manifesto{Formato: 1, Papel: "motor-manutencao", Alvo: alvoSelecao, Contrato: 1, Versao: versao, SHA256: hash(b)}
		motores[fmt.Sprintf("%d %s", versao, m.SHA256)] = motor{m, b}
	}
	cmd := exec.CommandContext(ctx, "/usr/bin/setpriv", "--no-new-privs", "/usr/bin/bwrap", "--unshare-all", "--unshare-user", "--disable-userns", "--cap-drop", "ALL", "--die-with-parent", "--new-session", "--clearenv",
		"--ro-bind", raiz, "/", "--ro-bind", rodada, "/runtime", "--proc", "/proc", "--dev", "/dev", "--size", "67108864", "--tmpfs", "/dev/shm",
		"--size", "268435456", "--tmpfs", "/tmp", "--size", "1048576", "--tmpfs", "/run", "--setenv", "HOME", "/tmp", "--setenv", "LC_ALL", "C", "--setenv", "TZ", "UTC",
		"--setenv", "PATH", "/usr/bin:/bin", "--setenv", "FREQUENCIAPP_CICLO_PG17_QA", "1", "--chdir", "/", "/runtime/ciclo.test", "-test.run=^TestCicloPostgres17QA$", "-test.v", "-test.timeout=40s")
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
	cmd.Stderr = os.Stderr
	cmd.WaitDelay = 2 * time.Second
	stdin, err := cmd.StdinPipe()
	precisa(t, err)
	stdout, err := cmd.StdoutPipe()
	precisa(t, err)
	precisa(t, cmd.Start())
	defer func() {
		if cmd.ProcessState == nil {
			cancelar()
			_ = cmd.Wait()
		}
	}()
	provador := geracoes.ProvaDiagnosticoLinux(rodada)
	scanner := bufio.NewScanner(stdout)
	aceitas := map[uint64]int{}
	recusadas := 0
	for scanner.Scan() {
		linha := scanner.Text()
		if !strings.HasPrefix(linha, pedidoProva) {
			t.Log(linha)
			continue
		}
		escolhido, ok := motores[strings.TrimPrefix(linha, pedidoProva)]
		if !ok {
			t.Fatal("Pedido de prova fora dos três ELFs do ensaio.")
		}
		m := escolhido.m
		resposta := byte('-')
		if err := provador(ctx, nil, &m, bytes.NewReader(escolhido.b)); err == nil {
			aceitas[m.Versao]++
			resposta = '+'
		} else if m.Versao == 3 {
			recusadas++
		}
		_, err := stdin.Write([]byte{resposta})
		precisa(t, err)
	}
	precisa(t, scanner.Err())
	precisa(t, cmd.Wait())
	// Contar as admissões e também cada disparo que chegou a diagnosticar a ativa.
	if aceitas[1] != 3 || aceitas[2] != 6 || aceitas[3] != 0 || recusadas != 1 {
		t.Fatalf("Cobertura do probador irmão: aceitas=%v recusadas=%d", aceitas, recusadas)
	}
}
