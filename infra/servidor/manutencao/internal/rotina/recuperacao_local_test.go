// Confere as recusas da entrada explícita sem executar clientes externos.
package rotina_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestRestauracaoLocalRecusaAntesDaIntencao(t *testing.T) {
	raiz := t.TempDir()
	o := instalacao(t, raiz)
	dir := func(nome string) string {
		p := filepath.Join(raiz, nome)
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
		return p
	}
	a := rotina.AdocaoRecuperacao{Origem: o, Banco: o.Banco, ChaveiroRecuperacao: dir("privado")}
	a.Banco.Cluster, a.Banco.Socket = "18", dir("outro-socket")
	c := copia.Conjunto{Base: "frequenciapp-20261129T010000Z-01234567", ReciboSHA256: hash("recibo escolhido")}
	observar := func(context.Context, copia.Banco, string) (string, error) {
		t.Fatal("A observação não deveria rodar.")
		return "", nil
	}
	f, err := os.Open(caminhoTrava(o))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	chamadas := 0
	conferir := func(_ context.Context, obtida rotina.AdocaoRecuperacao, pin string) error {
		chamadas++
		if obtida != a || pin != c.ReciboSHA256 || !errors.Is(syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB), syscall.EWOULDBLOCK) {
			t.Fatal("A autoridade não recebeu o pin exato sob o flock adotado.")
		}
		return errors.New("pin ausente no catálogo independente")
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}
	if e, err := rotina.RestaurarLocal(t.Context(), a, c, conferir, observar); !errors.Is(err, execucao.ErrOcupado) || e != (execucao.Evidencia{}) || chamadas != 0 {
		t.Fatalf("Trava ocupada deveria impedir consulta e restauração: %v (%d consultas).", err, chamadas)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_UN); err != nil {
		t.Fatal(err)
	}
	if _, err := rotina.RestaurarLocal(t.Context(), a, c, conferir, observar); !errors.Is(err, execucao.ErrLegado) || chamadas != 1 {
		t.Fatalf("A recusa do catálogo foi ignorada: %v (%d consultas).", err, chamadas)
	}
	if _, err := rotina.RestaurarLocal(t.Context(), a, c, nil, observar); !errors.Is(err, rotina.ErrAutoridade) {
		t.Fatalf("Ausência de autoridade não recusada: %v.", err)
	}
	if _, err := rotina.RestaurarLocal(t.Context(), a, c, conferir, nil); !errors.Is(err, rotina.ErrAutoridade) {
		t.Fatalf("Ausência de observação independente não recusada: %v.", err)
	}
	vazio(t, o.RaizJournal, o.DiretorioCopia)
}
