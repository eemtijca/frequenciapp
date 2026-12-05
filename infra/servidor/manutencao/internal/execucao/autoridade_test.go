// Revalida a autoridade legada dentro da aplicação, inclusive antes do COMMIT.
package execucao_test

import (
	"context"
	"errors"
	"testing"

	motor "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestConferirAutoridadeSobTrava(t *testing.T) {
	cfg, _ := fixture(t)
	revogada := false
	cfg.ConferirLegado = func(context.Context) (string, error) {
		if revogada {
			return "", errors.New("autoridade sintética revogada")
		}
		return alvo, nil
	}
	m := abrir(t, cfg)
	var erroPrimeira, erroAutoridade error
	_, err := m.Executar(t.Context(), pedido, func(ctx context.Context, tentativa motor.Tentativa) error {
		erroPrimeira = m.ConferirAutoridade(ctx, tentativa)
		if erroPrimeira != nil {
			return erroPrimeira
		}
		revogada = true
		erroAutoridade = m.ConferirAutoridade(ctx, tentativa)
		return erroAutoridade
	}, observar)
	if erroPrimeira != nil {
		t.Fatalf("primeira guarda falhou: %v", erroPrimeira)
	}
	if !errors.Is(erroAutoridade, motor.ErrLegado) {
		t.Fatalf("revogação não foi observada na guarda: %v", erroAutoridade)
	}
	if !errors.Is(err, motor.ErrIncerta) {
		t.Fatalf("revogação deveria deixar a tentativa incerta: %v", err)
	}
}
