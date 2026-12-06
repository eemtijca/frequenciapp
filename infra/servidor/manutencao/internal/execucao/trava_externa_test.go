// Exercita a trava adquirida fora do processo do executor.
package execucao

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type fakeTravaExterna struct {
	adquiridas, conferidas int
}

type fakeCloser struct{}

func (fakeCloser) Close() error { return nil }

func (f *fakeTravaExterna) Adquirir(context.Context) (io.Closer, error) {
	f.adquiridas++
	return fakeCloser{}, nil
}

func (f *fakeTravaExterna) Conferir(context.Context) error {
	f.conferidas++
	return nil
}

func TestTravaExternaDispensaFlockLocal(t *testing.T) {
	raiz := t.TempDir()
	if err := os.Chmod(raiz, 0700); err != nil {
		t.Fatal(err)
	}
	trava, journal := filepath.Join(raiz, "trava"), filepath.Join(raiz, "journal")
	if err := os.Mkdir(trava, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(journal, 0700); err != nil {
		t.Fatal(err)
	}
	alvo := strings.Repeat("a", 64)
	fake := &fakeTravaExterna{}
	m, err := Abrir(Configuracao{
		Alvo: alvo, RaizTrava: trava, RaizJournal: journal, TravaExterna: fake,
		ConferirLegado: func(context.Context) (string, error) { return alvo, nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = m.Executar(t.Context(), Pedido{Acao: BackupBanco, PlanoSHA256: strings.Repeat("b", 64)},
		func(context.Context, Tentativa) error { return nil },
		func(_ context.Context, t Tentativa) (Evidencia, error) {
			return Evidencia{IntencaoSHA256: t.IntencaoSHA256, Desfecho: Aplicado, ProvaSHA256: strings.Repeat("c", 64)}, nil
		})
	if err != nil || fake.adquiridas != 1 || fake.conferidas == 0 {
		t.Fatalf("trava externa não conduziu a tentativa: %v (%d/%d)", err, fake.adquiridas, fake.conferidas)
	}
}
