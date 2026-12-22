// Regressões do recibo de subida no limite do executor real de processos.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestExecutorPreservaReciboQuandoCancelaAtualizador(t *testing.T) {
	for _, caso := range []string{"antes_do_despacho", "apos_o_despacho"} {
		t.Run(caso, func(t *testing.T) {
			dir := t.TempDir()
			pronto := filepath.Join(dir, "pronto")
			liberar := filepath.Join(dir, "liberar")
			terminou := filepath.Join(dir, "terminou")
			recibo := &reciboSubida{
				Caminho: filepath.Join(dir, "recibo.json"), Transacao: strings.Repeat("a", 32),
				Fase: faseRollbackAppIniciada, Tentativa: strings.Repeat("b", 32), Servico: "app",
			}
			cmd := Comando{
				Nome: "/bin/sh", Dir: dir, SemTerminal: true, Recibo: recibo,
				Args: []string{"-c", `: > "$1" || exit 2
for i in $(seq 1 350); do
  if [ -f "$2" ]; then : > "$3"; exit; fi
  sleep 0.02
done
exit 5`, "sh", pronto, liberar, terminou},
			}
			ctx, cancelar := signal.NotifyContext(t.Context(), syscall.SIGTERM)
			defer cancelar()
			if caso == "antes_do_despacho" {
				if err := os.WriteFile(liberar, nil, 0o600); err != nil {
					t.Fatal(err)
				}
				cancelar()
				err := (executorReal{}).Executar(ctx, cmd)
				if !errors.Is(err, context.Canceled) || !comandoNaoIniciado(err) {
					t.Fatalf("o cancelamento anterior não comprovou a ausência de despacho: %v", err)
				}
				for _, caminho := range []string{pronto, recibo.Caminho} {
					if _, err := os.Stat(caminho); !os.IsNotExist(err) {
						t.Fatalf("o cancelamento anterior ao despacho alterou %s", filepath.Base(caminho))
					}
				}
				return
			}

			fim := make(chan error, 1)
			go func() { fim <- (executorReal{}).Executar(ctx, cmd) }()
			// Em caso de falha, não deixe a carga inerte aguardando a autorização do teste.
			t.Cleanup(func() { _ = os.WriteFile(liberar, nil, 0o600) })
			prazo := time.After(5 * time.Second)
			ticker := time.NewTicker(5 * time.Millisecond)
			defer ticker.Stop()
			for esperando := true; esperando; {
				select {
				case err := <-fim:
					t.Fatalf("o comando terminou antes de iniciar a carga de teste: %v", err)
				case <-prazo:
					t.Fatal("a carga não iniciou")
				case <-ticker.C:
					_, err := os.Stat(pronto)
					esperando = os.IsNotExist(err)
					if err != nil && !esperando {
						t.Fatal(err)
					}
				}
			}
			if err := syscall.Kill(os.Getpid(), syscall.SIGTERM); err != nil {
				t.Fatal(err)
			}
			select {
			case <-ctx.Done():
			case <-prazo:
				t.Fatal("o atualizador não recebeu o SIGTERM")
			}
			select {
			case err := <-fim:
				t.Fatalf("o cancelamento encerrou o invólucro antes de o comando terminar: %v", err)
			case <-time.After(150 * time.Millisecond):
			}
			if err := os.WriteFile(liberar, nil, 0o600); err != nil {
				t.Fatal(err)
			}
			select {
			case err := <-fim:
				if !errors.Is(err, context.Canceled) || comandoNaoIniciado(err) {
					t.Fatalf("a execução interrompida não preservou o estado do despacho: %v", err)
				}
			case <-prazo:
				t.Fatal("o executor não terminou depois da saída da carga")
			}
			if _, err := os.Stat(terminou); err != nil {
				t.Fatal(err)
			}
			dados, err := os.ReadFile(recibo.Caminho)
			if err != nil {
				t.Fatal(err)
			}
			var obtido reciboSubidaArquivo
			if err := json.Unmarshal(dados, &obtido); err != nil {
				t.Fatal(err)
			}
			if obtido.Esquema != 1 || obtido.Transacao != recibo.Transacao || obtido.Fase != recibo.Fase ||
				obtido.Tentativa != recibo.Tentativa || obtido.Servico != recibo.Servico || obtido.Status == nil || *obtido.Status != 0 {
				t.Fatal("o comando concluído não deixou a prova vinculada à tentativa")
			}
		})
	}
}
