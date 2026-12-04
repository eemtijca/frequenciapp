// Confere a ordem da guarda que antecede o COMMIT da migração isolada.
package migracaooperacional

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestConferirAntesDoCommitReconfereAutoridadeDepoisDaReleitura(t *testing.T) {
	revogada := false
	var ordem []string
	autoridade := func(context.Context, execucao.Tentativa) error {
		ordem = append(ordem, "autoridade")
		if revogada {
			return execucao.ErrLegado
		}
		return nil
	}
	custodia := func() error {
		ordem = append(ordem, "custodia")
		return nil
	}
	reler := func(context.Context, execucao.Tentativa) error {
		ordem = append(ordem, "releitura")
		revogada = true
		return nil
	}
	if err := conferirAntesDoCommit(t.Context(), execucao.Tentativa{}, autoridade, custodia, reler); !errors.Is(err, execucao.ErrLegado) {
		t.Fatalf("revogação durante a releitura não foi recusada: %v", err)
	}
	esperada := []string{"autoridade", "custodia", "releitura", "custodia", "autoridade"}
	if !slices.Equal(ordem, esperada) {
		t.Fatalf("ordem das guardas = %v; esperada %v", ordem, esperada)
	}
}

func TestConferirAntesDoCommitAceitaAutoridadeVigente(t *testing.T) {
	var ordem []string
	autoridade := func(context.Context, execucao.Tentativa) error {
		ordem = append(ordem, "autoridade")
		return nil
	}
	custodia := func() error {
		ordem = append(ordem, "custodia")
		return nil
	}
	reler := func(context.Context, execucao.Tentativa) error {
		ordem = append(ordem, "releitura")
		return nil
	}
	if err := conferirAntesDoCommit(t.Context(), execucao.Tentativa{}, autoridade, custodia, reler); err != nil {
		t.Fatalf("autoridade vigente foi recusada: %v", err)
	}
	esperada := []string{"autoridade", "custodia", "releitura", "custodia", "autoridade"}
	if !slices.Equal(ordem, esperada) {
		t.Fatalf("ordem das guardas = %v; esperada %v", ordem, esperada)
	}
}
