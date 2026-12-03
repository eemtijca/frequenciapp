// Verifica recusas antes que o aplicador ou o observador sejam chamados.
package execucao_test

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	motor "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestEntradaGenericaNaoIniciaMigracao(t *testing.T) {
	cfg, _ := fixture(t)
	m, err := motor.Abrir(cfg)
	if err != nil {
		t.Fatal(err)
	}
	pedido := motor.Pedido{Acao: motor.Migrar, PlanoSHA256: strings.Repeat("b", 64)}
	_, err = m.Executar(context.Background(), pedido, func(context.Context, motor.Tentativa) error {
		t.Fatal("Entrada genérica chamou o aplicador de migração.")
		return nil
	}, func(context.Context, motor.Tentativa) (motor.Evidencia, error) {
		t.Fatal("Entrada genérica chamou o observador de migração.")
		return motor.Evidencia{}, nil
	})
	if !errors.Is(err, motor.ErrQualificacao) {
		t.Fatalf("Esperada recusa de qualificação: %v", err)
	}
	if entradas, err := os.ReadDir(cfg.RaizJournal); err != nil || len(entradas) != 0 {
		t.Fatalf("Recusa escreveu no journal: %v, %v", entradas, err)
	}
}

func TestRecusaTravaInvalidaSemCriarSubstituta(t *testing.T) {
	for _, caso := range []struct {
		nome     string
		preparar func(string) error
	}{
		{"ausente", os.Remove},
		{"modo", func(lock string) error { return os.Chmod(lock, 0640) }},
		{"link físico", func(lock string) error { return os.Link(lock, lock+".alias") }},
		{"link simbólico", func(lock string) error {
			if err := os.Rename(lock, lock+".original"); err != nil {
				return err
			}
			return os.Symlink(lock+".original", lock)
		}},
		{"fifo", func(lock string) error {
			if err := os.Remove(lock); err != nil {
				return err
			}
			return syscall.Mkfifo(lock, 0600)
		}},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			cfg, lock := fixture(t)
			if err := caso.preparar(lock); err != nil {
				t.Fatal(err)
			}
			antes, errAntes := os.Lstat(lock)
			if _, err := motor.Abrir(cfg); !errors.Is(err, motor.ErrTrava) {
				t.Fatalf("trava inválida aceita: %v", err)
			}
			depois, errDepois := os.Lstat(lock)
			switch {
			case errAntes == nil && (errDepois != nil || antes.Mode() != depois.Mode() || !os.SameFile(antes, depois)):
				t.Fatalf("arquivo modificado: %v", errDepois)
			case errors.Is(errAntes, os.ErrNotExist) && !errors.Is(errDepois, os.ErrNotExist):
				t.Fatalf("motor criou trava ausente: %v", errDepois)
			}
			vazio(t, cfg.RaizJournal)
		})
	}
}

func TestExecutarPreparadoReconfereAntesDaIntencaoSemQualificacao(t *testing.T) {
	cfg, _ := fixture(t)
	revogada := false
	cfg.ConferirLegado = func(context.Context) (string, error) {
		if revogada {
			return "", errors.New("autoridade revogada")
		}
		return cfg.Alvo, nil
	}
	m := abrir(t, cfg)
	preparou := false
	_, err := m.ExecutarPreparado(t.Context(), cfg.Alvo, func(context.Context) (motor.OperacaoPreparada, error) {
		preparou = true
		revogada = true
		return motor.OperacaoPreparada{
			Pedido:   motor.Pedido{Acao: motor.BackupBanco, PlanoSHA256: strings.Repeat("b", 64)},
			Aplicar:  semEfeitos,
			Observar: observar,
		}, nil
	})
	if !errors.Is(err, motor.ErrLegado) || !preparou {
		t.Fatalf("esperava recusa da reconfirmação depois do preparo: preparou=%t, erro=%v", preparou, err)
	}
	vazio(t, cfg.RaizJournal)
}

func TestExecutarPreparadoRecusaConferenciaAntesDaIntencao(t *testing.T) {
	cfg, _ := fixture(t)
	m := abrir(t, cfg)
	erro := errors.New("janela encerrada")
	_, err := m.ExecutarPreparado(t.Context(), cfg.Alvo, func(context.Context) (motor.OperacaoPreparada, error) {
		return motor.OperacaoPreparada{
			Pedido:                  motor.Pedido{Acao: motor.BackupBanco, PlanoSHA256: strings.Repeat("b", 64)},
			Aplicar:                 semEfeitos,
			Observar:                observar,
			ConferirAntesDaIntencao: func() error { return erro },
		}, nil
	})
	if !errors.Is(err, erro) {
		t.Fatalf("esperava a recusa da conferência antes da intenção: %v", err)
	}
	vazio(t, cfg.RaizJournal)
}

func TestRevalidaAlvoEArquivoSobTravaAntesDaIntencao(t *testing.T) {
	for _, modo := range []string{"alvo divergente", "estado legado incerto", "inode substituído"} {
		t.Run(modo, func(t *testing.T) {
			cfg, lock := fixture(t)
			cfg.ConferirLegado = func(ctx context.Context) (string, error) {
				err := exec.CommandContext(ctx, "/usr/bin/flock", "-n", "-E", "79", lock, "/bin/true").Run()
				var saida *exec.ExitError
				if !errors.As(err, &saida) || saida.ExitCode() != 79 {
					t.Fatalf("verificação não ocorre sob a trava: %v", err)
				}
				switch modo {
				case "alvo divergente":
					return strings.Repeat("f", 64), nil
				case "estado legado incerto":
					return alvo, errors.New("journal legado incerto")
				default:
					if err := os.Rename(lock, lock+".original"); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(lock, nil, 0600); err != nil {
						t.Fatal(err)
					}
					return alvo, nil
				}
			}
			m := abrir(t, cfg)
			want := motor.ErrLegado
			if modo == "inode substituído" {
				want = motor.ErrTrava
			}
			if _, err := m.Executar(t.Context(), pedido, func(context.Context, motor.Tentativa) error { t.Fatal("aplicador alcançado após recusa"); return nil }, observar); !errors.Is(err, want) {
				t.Fatalf("esperava %v, recebeu %v", want, err)
			}
			vazio(t, cfg.RaizJournal)
		})
	}
}

func TestJournalIncompletoOuAdulteradoBloqueiaAsDuasEntradas(t *testing.T) {
	for _, modo := range []string{"intenção truncada", "final incompatível", "entrada extra"} {
		t.Run(modo, func(t *testing.T) {
			cfg, _ := fixture(t)
			m := abrir(t, cfg)
			var id string
			if _, err := m.Executar(t.Context(), pedido, func(_ context.Context, t motor.Tentativa) error { id = t.Operacao; return nil }, observar); err != nil {
				t.Fatal(err)
			}
			dir := filepath.Join(cfg.RaizJournal, id)
			var arquivo string
			var b []byte
			switch modo {
			case "intenção truncada":
				arquivo, b = filepath.Join(dir, "intencao.json"), []byte("{")
			case "final incompatível":
				arquivo = filepath.Join(dir, "desfecho.json")
				var err error
				b, err = os.ReadFile(arquivo)
				if err != nil {
					t.Fatal(err)
				}
				b = []byte(strings.Replace(string(b), `"intencaoSha256":"`, `"intencaoSha256":"0`, 1))
			default:
				arquivo, b = filepath.Join(dir, "incerta.json"), []byte("{}\n")
			}
			if err := os.WriteFile(arquivo, b, 0600); err != nil {
				t.Fatal(err)
			}
			m = abrir(t, cfg)
			naoAplicar := func(context.Context, motor.Tentativa) error {
				t.Fatal("aplicador alcançado com journal inválido")
				return nil
			}
			naoObservar := func(context.Context, motor.Tentativa) (motor.Evidencia, error) {
				t.Fatal("observador alcançado com journal inválido")
				return motor.Evidencia{}, nil
			}
			if _, err := m.Executar(t.Context(), pedido, naoAplicar, naoObservar); !errors.Is(err, motor.ErrJournal) {
				t.Fatalf("operação alcançada com corrupção: %v", err)
			}
			if _, err := m.Retomar(t.Context(), naoObservar); !errors.Is(err, motor.ErrJournal) {
				t.Fatalf("retomada alcançada com corrupção: %v", err)
			}
			if lido, err := os.ReadFile(arquivo); err != nil || string(lido) != string(b) {
				t.Fatalf("registro alterado após recusa: %v", err)
			}
		})
	}
}
