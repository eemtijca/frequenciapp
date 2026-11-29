// Verifica as recusas do coordenador antes de consultar a autoridade operacional.
package ciclomanutencao_test

import (
	"context"
	"crypto/ed25519"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/ciclomanutencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestCicloSemSelecaoNaoConsultaAutoridade(t *testing.T) {
	raiz := t.TempDir()
	precisa(t, os.Chmod(raiz, 0700))
	precisa(t, os.WriteFile(filepath.Join(raiz, "trava"), nil, 0600))
	pub, _, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	s, err := geracoes.Abrir(raiz, geracoes.Politica{Alvo: "frequenciapp/qa", Contrato: 1, Chave: pub},
		func(context.Context, *geracoes.Manifesto, *geracoes.Manifesto, io.Reader) error {
			t.Fatal("Sem geração, não há diagnóstico.")
			return nil
		})
	precisa(t, err)
	t.Cleanup(func() { precisa(t, s.Fechar()) })
	r, err := ciclomanutencao.Backup(t.Context(), s, rotina.Agendado, rotina.Adocao{},
		func(context.Context, geracoes.Manifesto, rotina.Modo, rotina.Adocao) error {
			t.Fatal("A autoridade de operação foi consultada sem seleção.")
			return nil
		})
	if !errors.Is(err, geracoes.ErrEstado) || r.Geracao.Versao != 0 || r.Backup.Conjunto.Base != "" {
		t.Fatalf("Seleção ausente não bloqueou a rotina: %+v, %v", r, err)
	}
}

func precisa(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
