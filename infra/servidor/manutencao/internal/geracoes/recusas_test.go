// Prova as recusas de release e a preservação do caminho de retorno.
package geracoes_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
)

func TestReleaseRecusadaAntesDaProva(t *testing.T) {
	ctx := context.Background()
	raiz := raizFixture(t)
	provas := 0
	s := abrirFixture(t, raiz, func(ctx context.Context, ativa, candidata *geracoes.Manifesto, b io.Reader) error {
		provas++
		return aprovar(ctx, ativa, candidata, b)
	})
	if err := s.Inicializar(ctx, pacoteFixture(t, 1, "motor inicial", nil)); err != nil {
		t.Fatal(err)
	}
	for _, caso := range []struct {
		nome   string
		editar func(*geracoes.Manifesto)
		mexer  func(*geracoes.Pacote)
	}{
		{nome: "assinatura adulterada", mexer: func(p *geracoes.Pacote) { p.Assinatura[0] ^= 1 }},
		{nome: "outra chave", mexer: func(p *geracoes.Pacote) {
			semente := sha256.Sum256([]byte("outra chave de teste"))
			p.Assinatura = ed25519.Sign(ed25519.NewKeyFromSeed(semente[:]), p.Manifesto)
		}},
		{nome: "papel do aplicativo", editar: func(m *geracoes.Manifesto) { m.Papel = "aplicativo" }},
		{nome: "alvo divergente", editar: func(m *geracoes.Manifesto) { m.Alvo = "linux/arm64" }},
		{nome: "contrato incompatível", editar: func(m *geracoes.Manifesto) { m.Contrato = 2 }},
		{nome: "formato desconhecido", editar: func(m *geracoes.Manifesto) { m.Formato = 2 }},
		{nome: "binário adulterado", mexer: func(p *geracoes.Pacote) { p.Binario[0] ^= 1 }},
		{nome: "manifesto adulterado", mexer: func(p *geracoes.Pacote) {
			p.Manifesto = bytes.Replace(p.Manifesto, []byte(`"versao":2`), []byte(`"versao":9`), 1)
		}},
		{nome: "manifesto ambíguo com assinatura válida", mexer: func(p *geracoes.Pacote) {
			_, chave := politicaFixture()
			p.Manifesto = bytes.Replace(p.Manifesto, []byte(`"versao":2`), []byte(`"versao":1,"versao":2`), 1)
			p.Assinatura = ed25519.Sign(chave, p.Manifesto)
		}},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			p := pacoteFixture(t, 2, "motor seguinte", caso.editar)
			if caso.mexer != nil {
				caso.mexer(&p)
			}
			if err := s.Promover(ctx, p); !errors.Is(err, geracoes.ErrRelease) {
				t.Fatalf("esperava recusa da release, recebeu %v", err)
			}
			e, err := s.Estado()
			if err != nil || e.Piso != 1 || e.Pendente != nil || provas != 1 {
				t.Fatalf("recusa alterou estado ou disparou prova: %+v, provas %d, %v", e, provas, err)
			}
			exigirSelecao(t, s, 1, "motor inicial")
		})
	}
}

func TestProvaRecusadaConservaAtivaEAnterior(t *testing.T) {
	ctx := context.Background()
	raiz := raizFixture(t)
	s := abrirFixture(t, raiz, aprovar)
	if err := s.Inicializar(ctx, pacoteFixture(t, 1, "motor inicial", nil)); err != nil {
		t.Fatal(err)
	}
	if err := s.Promover(ctx, pacoteFixture(t, 2, "motor seguinte", nil)); err != nil {
		t.Fatal(err)
	}
	provas := 0
	falha := errors.New("observador recusou saúde")
	s = abrirFixture(t, raiz, func(_ context.Context, ativa, candidata *geracoes.Manifesto, r io.Reader) error {
		provas++
		b, err := io.ReadAll(r)
		if err != nil || ativa == nil || ativa.Versao != 2 || candidata.Versao != 3 || string(b) != "motor defeituoso" {
			t.Fatalf("insumos da prova: %v %v %q %v", ativa, candidata, b, err)
		}
		return falha
	})
	p := pacoteFixture(t, 3, "motor defeituoso", nil)
	if err := s.Promover(ctx, p); !errors.Is(err, geracoes.ErrProva) || !errors.Is(err, falha) {
		t.Fatalf("resultado da prova: %v", err)
	}
	exigirSelecao(t, s, 2, "motor seguinte")
	e, err := s.Estado()
	if err != nil || e.Piso != 3 || e.Pendente != nil || e.Anterior == nil || e.Anterior.Versao != 1 {
		t.Fatalf("estado após falha: %+v, %v", e, err)
	}
	if err := s.Promover(ctx, p); !errors.Is(err, geracoes.ErrRepeticao) || provas != 1 {
		t.Fatalf("a prova foi repetida: %d, %v", provas, err)
	}
	if err := s.Reverter(); err != nil {
		t.Fatal(err)
	}
	exigirSelecao(t, s, 1, "motor inicial")
}

func caminhoArtefato(raiz, binario string) string {
	h := sha256.Sum256([]byte(binario))
	return filepath.Join(raiz, "motor-"+hex.EncodeToString(h[:]))
}

func adulterarArtefato(t *testing.T, raiz, binario string) {
	t.Helper()
	arq := caminhoArtefato(raiz, binario)
	if err := os.Chmod(arq, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(arq, []byte("bytes adulterados"), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestRetornoReautenticaAnteriorMesmoComAtivaDanificada(t *testing.T) {
	for _, caso := range []struct {
		nome, adulterado string
		retorna          bool
	}{
		{"ativa danificada", "motor seguinte", true},
		{"anterior danificada", "motor inicial", false},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			ctx := context.Background()
			raiz := raizFixture(t)
			s := abrirFixture(t, raiz, aprovar)
			if err := s.Inicializar(ctx, pacoteFixture(t, 1, "motor inicial", nil)); err != nil {
				t.Fatal(err)
			}
			if err := s.Promover(ctx, pacoteFixture(t, 2, "motor seguinte", nil)); err != nil {
				t.Fatal(err)
			}
			adulterarArtefato(t, raiz, caso.adulterado)
			if caso.retorna {
				if _, _, err := s.Selecionada(); !errors.Is(err, geracoes.ErrRelease) {
					t.Fatalf("seleção deveria recusar a ativa danificada: %v", err)
				}
				if err := s.Reverter(); err != nil {
					t.Fatal(err)
				}
				exigirSelecao(t, s, 1, "motor inicial")
			} else {
				if err := s.Reverter(); !errors.Is(err, geracoes.ErrRelease) {
					t.Fatalf("retorno aceitou anterior danificada: %v", err)
				}
				exigirSelecao(t, s, 2, "motor seguinte")
			}
		})
	}
}

func TestProvaPositivaNaoPromoveComCopiaDivergente(t *testing.T) {
	for _, caso := range []struct {
		nome, adulterado string
		recuperavel      bool
	}{
		{"candidata", "motor seguinte", true},
		{"geração necessária para retorno", "motor inicial", false},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			ctx := context.Background()
			raiz := raizFixture(t)
			s := abrirFixture(t, raiz, aprovar)
			if err := s.Inicializar(ctx, pacoteFixture(t, 1, "motor inicial", nil)); err != nil {
				t.Fatal(err)
			}
			s = abrirFixture(t, raiz, func(ctx context.Context, ativa, candidata *geracoes.Manifesto, r io.Reader) error {
				adulterarArtefato(t, raiz, caso.adulterado)
				return aprovar(ctx, ativa, candidata, r)
			})
			if err := s.Promover(ctx, pacoteFixture(t, 2, "motor seguinte", nil)); !errors.Is(err, geracoes.ErrRelease) {
				t.Fatalf("cópia divergente após a prova: %v", err)
			}
			if _, _, err := s.Selecionada(); !errors.Is(err, geracoes.ErrPendente) {
				t.Fatalf("seleção deveria aguardar recuperação: %v", err)
			}
			if !caso.recuperavel {
				if err := s.Recuperar(); !errors.Is(err, geracoes.ErrRelease) {
					t.Fatalf("recuperação sem ativa íntegra: %v", err)
				}
				e, err := s.Estado()
				if err != nil || e.Pendente == nil || e.Pendente.Versao != 2 || e.Ativa == nil || e.Ativa.Versao != 1 {
					t.Fatalf("diagnóstico não preservou evidência: %+v, %v", e, err)
				}
				return
			}
			if err := s.Recuperar(); err != nil {
				t.Fatal(err)
			}
			exigirSelecao(t, s, 1, "motor inicial")
		})
	}
}

func TestEstadoInvalidoNaoViraNovaInstalacao(t *testing.T) {
	ctx := context.Background()
	raiz := raizFixture(t)
	s := abrirFixture(t, raiz, aprovar)
	if err := s.Inicializar(ctx, pacoteFixture(t, 1, "motor inicial", nil)); err != nil {
		t.Fatal(err)
	}
	selecao := filepath.Join(raiz, "selecao.json")
	corrompido := []byte(`{"formato":1,"piso":1,`)
	if err := os.WriteFile(selecao, corrompido, 0600); err != nil {
		t.Fatal(err)
	}
	for _, operacao := range []func() error{
		func() error { return s.Inicializar(ctx, pacoteFixture(t, 2, "motor seguinte", nil)) },
		s.Recuperar, s.Reverter,
	} {
		if err := operacao(); !errors.Is(err, geracoes.ErrEstado) {
			t.Fatalf("estado ilegível não foi recusado: %v", err)
		}
	}
	if b, err := os.ReadFile(selecao); err != nil || !bytes.Equal(b, corrompido) {
		t.Fatalf("estado ilegível não foi preservado: %q, %v", b, err)
	}
}
