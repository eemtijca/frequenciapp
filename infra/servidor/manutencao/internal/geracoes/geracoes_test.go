// Exercita a seleção por meio da interface do supervisor e de releases sintéticas.
package geracoes_test

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
)

func politicaFixture() (geracoes.Politica, ed25519.PrivateKey) {
	semente := sha256.Sum256([]byte("chave pública de teste, sem autoridade operacional"))
	privada := ed25519.NewKeyFromSeed(semente[:])
	return geracoes.Politica{Alvo: "linux/amd64", Contrato: 1, Chave: privada.Public().(ed25519.PublicKey)}, privada
}

func pacoteFixture(t *testing.T, versao uint64, binario string, editar func(*geracoes.Manifesto)) geracoes.Pacote {
	t.Helper()
	politica, chave := politicaFixture()
	hash := sha256.Sum256([]byte(binario))
	m := geracoes.Manifesto{Formato: 1, Papel: "motor-manutencao", Alvo: politica.Alvo, Contrato: politica.Contrato, Versao: versao, SHA256: hex.EncodeToString(hash[:])}
	if editar != nil {
		editar(&m)
	}
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return geracoes.Pacote{Manifesto: b, Assinatura: ed25519.Sign(chave, b), Binario: []byte(binario)}
}

func abrirFixture(t *testing.T, raiz string, provar geracoes.Probador) *geracoes.Supervisor {
	t.Helper()
	politica, _ := politicaFixture()
	s, err := geracoes.Abrir(raiz, politica, provar)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Fechar(); err != nil {
			t.Error(err)
		}
	})
	return s
}

func raizFixture(t *testing.T) string {
	t.Helper()
	raiz := t.TempDir()
	if err := os.Chmod(raiz, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(raiz, "trava"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	return raiz
}

func aprovar(_ context.Context, _, _ *geracoes.Manifesto, binario io.Reader) error {
	_, err := io.Copy(io.Discard, binario)
	return err
}

func exigirSelecao(t *testing.T, s *geracoes.Supervisor, versao uint64, texto string) {
	t.Helper()
	m, b, err := s.Selecionada()
	if err != nil || m.Versao != versao || string(b) != texto {
		t.Fatalf("seleção: versão %d, bytes %q, erro %v; esperava versão %d e bytes %q", m.Versao, b, err, versao, texto)
	}
}

func TestPromoveERetornaSemRebaixarPiso(t *testing.T) {
	ctx := context.Background()
	raiz := raizFixture(t)
	s := abrirFixture(t, raiz, aprovar)
	if err := s.Inicializar(ctx, pacoteFixture(t, 1, "motor inicial", nil)); err != nil {
		t.Fatal(err)
	}
	if err := s.Promover(ctx, pacoteFixture(t, 2, "motor seguinte", nil)); err != nil {
		t.Fatal(err)
	}
	s = abrirFixture(t, raiz, aprovar)
	exigirSelecao(t, s, 2, "motor seguinte")
	if err := s.Reverter(); err != nil {
		t.Fatal(err)
	}
	s = abrirFixture(t, raiz, aprovar)
	exigirSelecao(t, s, 1, "motor inicial")
	if err := s.Promover(ctx, pacoteFixture(t, 2, "motor seguinte", nil)); !errors.Is(err, geracoes.ErrRepeticao) {
		t.Fatalf("replay após retorno: %v", err)
	}
	if err := s.Promover(ctx, pacoteFixture(t, 3, "motor corrigido", nil)); err != nil {
		t.Fatal(err)
	}
	exigirSelecao(t, s, 3, "motor corrigido")
}
