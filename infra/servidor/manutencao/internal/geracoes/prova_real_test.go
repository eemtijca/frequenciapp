// Exercita a seleção de uma release Go real e a recusa de uma versão defeituosa.
package geracoes_test

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
)

func TestSelecaoComMotorRealEmSandbox(t *testing.T) {
	diretorio := os.Getenv("FREQUENCIAPP_PROVA_GERACOES_QA")
	if diretorio == "" {
		t.Skip("Ensaio opt-in com binários compilados e isolamento Linux.")
	}
	if os.Geteuid() == 0 {
		t.Fatal("A prova não deve ser executada como root.")
	}
	raiz := raizFixture(t)
	publica, privada, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	p := geracoes.Politica{Alvo: "frequenciapp/qa", Contrato: 1, Chave: publica}
	s, err := geracoes.Abrir(raiz, p, geracoes.ProvaDiagnosticoLinux(diretorio))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Fechar()
	pacote := func(nome string, v uint64) geracoes.Pacote {
		t.Helper()
		b, err := os.ReadFile(filepath.Join(diretorio, nome))
		if err != nil {
			t.Fatal(err)
		}
		m, err := json.Marshal(geracoes.Manifesto{Formato: 1, Papel: "motor-manutencao", Alvo: p.Alvo, Contrato: 1, Versao: v, SHA256: fmt.Sprintf("%x", sha256.Sum256(b))})
		if err != nil {
			t.Fatal(err)
		}
		return geracoes.Pacote{Manifesto: m, Assinatura: ed25519.Sign(privada, m), Binario: b}
	}
	if err := s.Inicializar(t.Context(), pacote("motor-v1", 1)); err != nil {
		t.Fatalf("Base: %v", err)
	}
	if err := s.Promover(t.Context(), pacote("motor-v2", 2)); err != nil {
		t.Fatalf("Candidata: %v", err)
	}
	if err := s.Promover(t.Context(), pacote("motor-defeituoso", 3)); !errors.Is(err, geracoes.ErrProva) {
		t.Fatalf("Aceitou candidata defeituosa: %v", err)
	}
	e, err := s.Estado()
	if err != nil || e.Ativa == nil || e.Ativa.Versao != 2 || e.Anterior == nil || e.Anterior.Versao != 1 || e.Pendente != nil || e.Piso != 3 {
		t.Fatalf("Estado depois da prova: %+v, %v", e, err)
	}
	if err = s.Reverter(); err != nil {
		t.Fatal(err)
	}
	m, _, err := s.Selecionada()
	if err != nil || m.Versao != 1 {
		t.Fatalf("Retorno: %v %v", m, err)
	}
	t.Log("Dois executáveis Go assinados passaram pelo diagnóstico em sandbox; a terceira release não tomou a seleção e a anterior permaneceu acessível.")
}
