// Regressões do timeout de comandos Git remotos e do encerramento do grupo de processos.
package main

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func prepararGitLento(t *testing.T) string {
	t.Helper()
	binario := t.TempDir()
	pidArquivo := filepath.Join(t.TempDir(), "filho.pid")
	script := "#!/bin/sh\nsleep 60 &\necho $! > \"" + pidArquivo + "\"\nwait\n"
	if err := os.WriteFile(filepath.Join(binario, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(binario, "git"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", binario+":"+os.Getenv("PATH"))
	return pidArquivo
}

func aguardarFilhoMorto(t *testing.T, caminho string) {
	t.Helper()
	dados, err := os.ReadFile(caminho)
	if err != nil {
		t.Fatalf("filho não registrou pid: %v", err)
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(dados)))
	if err != nil || pid <= 0 {
		t.Fatalf("pid inválido: %q", dados)
	}
	prazo := time.Now().Add(2 * time.Second)
	for time.Now().Before(prazo) {
		if err := syscall.Kill(pid, 0); err == syscall.ESRCH {
			return
		}
		if dados, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat"); err == nil {
			campos := strings.Fields(string(dados))
			if len(campos) > 2 && campos[2] == "Z" {
				return
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("processo auxiliar %d continuou vivo após o timeout", pid)
}

func TestExecutarGitTimeoutEncerraGrupoDeProcessos(t *testing.T) {
	pidArquivo := prepararGitLento(t)
	ctx, cancelar := context.WithTimeout(context.Background(), 250*time.Millisecond)
	defer cancelar()
	inicio := time.Now()
	resultado := executarGit(ctx, t.TempDir(), nil, "fetch")
	if resultado.err == nil {
		t.Fatal("execução lenta deveria falhar")
	}
	if time.Since(inicio) > 3*time.Second {
		t.Fatalf("timeout demorou %s e manteve a trava ocupada", time.Since(inicio))
	}
	aguardarFilhoMorto(t, pidArquivo)
}

func TestLerRemotasAplicaPrazoAoComando(t *testing.T) {
	anterior := tempoLimiteOperacaoGitRemota
	tempoLimiteOperacaoGitRemota = 250 * time.Millisecond
	t.Cleanup(func() { tempoLimiteOperacaoGitRemota = anterior })
	pidArquivo := prepararGitLento(t)
	diretorio := t.TempDir()
	if err := os.Mkdir(filepath.Join(diretorio, ".git"), 0o700); err != nil {
		t.Fatal(err)
	}
	inicio := time.Now()
	_, err := lerRemotas(context.Background(), diretorio, "origin")
	if err == nil {
		t.Fatal("ls-remote lento deveria falhar")
	}
	if time.Since(inicio) > 3*time.Second {
		t.Fatalf("timeout do ls-remote demorou %s", time.Since(inicio))
	}
	aguardarFilhoMorto(t, pidArquivo)
}
