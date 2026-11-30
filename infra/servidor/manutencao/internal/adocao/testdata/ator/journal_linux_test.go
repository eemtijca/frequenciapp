// Exercita o inventário do broker com journals e canários inteiramente sintéticos.
package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func prepararJournalQA(t *testing.T) (string, identidade) {
	t.Helper()
	if err := isolado(); err != nil {
		t.Fatal(err)
	}
	pasta := t.TempDir()
	if err := os.Chmod(pasta, 0700); err != nil {
		t.Fatal(err)
	}
	id, err := identidadeDe(pasta, os.ModeDir|0700)
	if err != nil {
		t.Fatal(err)
	}
	return pasta, id
}

func TestCapturaJournalRecusaEntradasSemLerCanario(t *testing.T) {
	const operacao = "00000000-0000-4000-8000-000000000001"
	for _, modo := range []string{"link-registro", "link-diretorio", "fifo", "grande", "extra", "raiz-divergente", "tentativa-vazia", "só-desfecho"} {
		t.Run(modo, func(t *testing.T) {
			origem, id := prepararJournalQA(t)
			fora := t.TempDir()
			canario := filepath.Join(fora, "intencao.json")
			if err := os.WriteFile(canario, []byte("testemunha apenas sintética"), 0600); err != nil {
				t.Fatal(err)
			}
			marca := time.Unix(1, 0)
			if err := os.Chtimes(canario, marca, marca); err != nil {
				t.Fatal(err)
			}
			pasta := filepath.Join(origem, operacao)
			if modo == "link-diretorio" {
				if err := os.Symlink(fora, pasta); err != nil {
					t.Fatal(err)
				}
			} else {
				if err := os.Mkdir(pasta, 0700); err != nil {
					t.Fatal(err)
				}
				registro := filepath.Join(pasta, "intencao.json")
				var err error
				switch modo {
				case "link-registro":
					err = os.Symlink(canario, registro)
				case "fifo":
					err = syscall.Mkfifo(registro, 0600)
				case "grande":
					err = os.WriteFile(registro, make([]byte, 4097), 0600)
				case "extra":
					err = os.WriteFile(filepath.Join(pasta, "outro.json"), []byte("{}"), 0600)
				case "raiz-divergente":
					_, id = prepararJournalQA(t)
				case "tentativa-vazia":
					// O diretório existe, mas não tem intenção ou desfecho.
				case "só-desfecho":
					err = os.WriteFile(filepath.Join(pasta, "desfecho.json"), []byte("{}\n"), 0600)
				}
				if err != nil {
					t.Fatal(err)
				}
			}
			if c, err := capturarJournal(t.Context(), origem, id); err == nil || c != nil {
				t.Fatalf("entrada não foi recusada: %v", err)
			}
			var st syscall.Stat_t
			if err := syscall.Stat(canario, &st); err != nil || st.Atim.Sec != 1 || st.Atim.Nsec != 0 {
				t.Fatalf("canário lido ou indisponível: %v", err)
			}
		})
	}
}

func TestRetratoEPisoUsamMesmosBytesCapturados(t *testing.T) {
	origem, id := prepararJournalQA(t)
	ancora := []byte(strings.Repeat("a", 32))
	p := filepath.Join(origem, nomeAncoraJournal)
	if err := os.WriteFile(p, ancora, 0600); err != nil {
		t.Fatal(err)
	}
	c, err := capturarJournal(t.Context(), origem, id)
	if err != nil {
		t.Fatal(err)
	}
	// A troca é posterior à leitura, anterior à classificação e só afeta a origem sintética.
	if err := os.WriteFile(p, []byte(strings.Repeat("b", 32)), 0600); err != nil {
		t.Fatal(err)
	}
	i := instalacao{Alvo: strings.Repeat("1", 64), Ancora: hash(ancora)}
	privado := t.TempDir()
	r, err := i.classificarJournal(t.Context(), privado, c)
	if err != nil || r.Encerradas != 0 || r.Pendente != "" || len(c) != 1 || c.piso()[nomeAncoraJournal] != i.Ancora {
		t.Fatalf("classificação ou piso mudou após a captura: %+v, %v", r, err)
	}
	ctx, cancelar := context.WithCancel(t.Context())
	cancelar()
	if _, err := i.classificarJournal(ctx, privado, c); err == nil {
		t.Fatal("classificação ignorou cancelamento")
	}
	if es, err := os.ReadDir(privado); err != nil || len(es) != 0 {
		t.Fatalf("retrato descartável não foi recolhido: %v, %v", es, err)
	}
}
