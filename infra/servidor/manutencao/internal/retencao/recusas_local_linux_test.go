// Prova as recusas da retenção com arquivos reais e compara o armazenamento intacto.
package retencao_test

import (
	"context"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
)

func TestRecusaRetencaoLocalSemExcluir(t *testing.T) {
	for _, caso := range []string{"pins incompletos", "catálogo incompleto", "hash de referência divergente", "alvo divergente",
		"cópia remota", "dump adulterado", "link simbólico", "link físico", "membro extra", "pin incompleto", "resíduo de expurgo",
		"sem verificador de vigência"} {
		t.Run(caso, func(t *testing.T) {
			motor, estado, dados, journal, _ := fixtureLocal(t)
			membro := filepath.Join(dados, baseLocalAntiga, baseLocalAntiga+".dump.age")
			alheio := filepath.Join(dados, "arquivo-sem-recibo")
			conferir := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			switch caso {
			case "pins incompletos":
				estado.Pins.Completos = false
			case "catálogo incompleto":
				estado.Catalogo.Completo = false
			case "hash de referência divergente":
				estado.Catalogo.Recibos[0].SHA256 = strings.Repeat("b", 64)
			case "alvo divergente":
				estado.AlvoOperacional = strings.Repeat("b", 64)
			case "cópia remota":
				estado.Politica.Copia = retencao.Espelho
			case "dump adulterado":
				gravarLocal(t, membro, []byte("bytes divergentes"))
			case "link simbólico":
				conferir(os.Rename(membro, alheio+".alias"))
				conferir(os.Symlink(alheio+".alias", membro))
			case "link físico":
				conferir(os.Link(membro, alheio+".alias"))
			case "membro extra":
				gravarLocal(t, membro+".extra", []byte("preservar"))
			case "pin incompleto":
				conferir(os.Remove(filepath.Join(dados, baseFixada, baseFixada+".dump.gpg.sha256")))
			case "resíduo de expurgo":
				conferir(os.Mkdir(filepath.Join(dados, ".retencao-pendente"), 0700))
			case "sem verificador de vigência":
				estado.ConferirVigencia = nil
			}
			antes := retratoLocal(t, dados)
			e, err := retencao.ExecutarLocal(t.Context(), motor, alvoRetencao, func(context.Context) (retencao.EstadoLocal, error) { return estado, nil })
			if err == nil || errors.Is(err, execucao.ErrIncerta) || e != (execucao.Evidencia{}) ||
				len(estadoDoJournal(t, journal)) != 0 || !maps.Equal(antes, retratoLocal(t, dados)) {
				t.Fatalf("recusa deveria preservar todos os arquivos sem abrir tentativa: %+v, %v", e, err)
			}
		})
	}
}

func TestRetencaoLocalRespeitaTravaOcupadaEJournalPendente(t *testing.T) {
	motor, _, dados, journal, lock := fixtureLocal(t)
	antes := retratoLocal(t, dados)
	naoConsultar := func(context.Context) (retencao.EstadoLocal, error) {
		t.Fatal("retenção consultou armazenamento antes da trava ou com pendência")
		return retencao.EstadoLocal{}, nil
	}
	f, err := os.OpenFile(lock, os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}
	if _, err := retencao.ExecutarLocal(t.Context(), motor, alvoRetencao, naoConsultar); !errors.Is(err, execucao.ErrOcupado) {
		t.Fatalf("trava ocupada não bloqueou o expurgo: %v", err)
	}
	if len(estadoDoJournal(t, journal)) != 0 {
		t.Fatal("trava ocupada abriu uma tentativa")
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_UN); err != nil {
		t.Fatal(err)
	}
	pedido := execucao.Pedido{Acao: execucao.BackupBanco, PlanoSHA256: strings.Repeat("c", 64)}
	_, err = motor.Executar(t.Context(), pedido, func(context.Context, execucao.Tentativa) error {
		return errors.New("desfecho do backup sintético indisponível")
	}, func(context.Context, execucao.Tentativa) (execucao.Evidencia, error) {
		t.Fatal("não há evidência para a intenção pendente")
		return execucao.Evidencia{}, nil
	})
	if !errors.Is(err, execucao.ErrIncerta) {
		t.Fatalf("não preparou a intenção pendente: %v", err)
	}
	antesJournal := retratoLocal(t, journal)
	if _, err := retencao.ExecutarLocal(t.Context(), motor, alvoRetencao, naoConsultar); !errors.Is(err, execucao.ErrPendente) {
		t.Fatalf("journal pendente não bloqueou o expurgo: %v", err)
	}
	if !maps.Equal(antesJournal, retratoLocal(t, journal)) || !maps.Equal(antes, retratoLocal(t, dados)) {
		t.Fatal("retenção alterou o journal ou os arquivos bloqueados")
	}
}

func TestRetencaoLocalSemCandidatoNaoAbreTentativa(t *testing.T) {
	for _, modo := range []string{"desativada", "mínimo"} {
		t.Run(modo, func(t *testing.T) {
			motor, estado, dados, journal, _ := fixtureLocal(t)
			if modo == "desativada" {
				estado.Politica.Dias = new(0)
			} else {
				estado.Politica.Minimo = new(4)
			}
			antes := retratoLocal(t, dados)
			e, err := retencao.ExecutarLocal(t.Context(), motor, alvoRetencao, func(context.Context) (retencao.EstadoLocal, error) { return estado, nil })
			if err != nil || e != (execucao.Evidencia{}) || len(estadoDoJournal(t, journal)) != 0 || !maps.Equal(antes, retratoLocal(t, dados)) {
				t.Fatalf("nenhuma tentativa era elegível: %+v, %v", e, err)
			}
		})
	}
}
