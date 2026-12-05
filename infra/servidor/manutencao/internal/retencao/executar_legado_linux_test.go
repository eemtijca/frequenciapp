// Exercita a retenção plana pelo motor real, somente em arquivos de teste.
package retencao

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func motorPlanoQA(t *testing.T, q *retratoLegadoQA) *execucao.Motor {
	t.Helper()
	motor, err := execucao.Abrir(execucao.Configuracao{Alvo: q.p.Escopo.Alvo, RaizTrava: q.origem.Travas,
		RaizJournal: q.origem.JournalGo, ConferirLegado: func(context.Context) (string, error) { return q.p.Escopo.Alvo, nil }})
	if err != nil {
		t.Fatal(err)
	}
	return motor
}

func fonteExpurgoQA(t *testing.T, q *retratoLegadoQA, conferir func(execucao.Tentativa) error) AutoridadeExpurgoLegado {
	t.Helper()
	fonte := autoridadeExpurgoQA(t, q)
	confirmar := fonte.Confirmar
	fonte.Confirmar = func(ctx context.Context, c ConsultaExpurgoLegado) (ConfirmacaoExpurgoLegado, error) {
		if conferir != nil {
			if err := conferir(c.Tentativa); err != nil {
				return ConfirmacaoExpurgoLegado{}, err
			}
		}
		return confirmar(ctx, c)
	}
	return fonte
}

func autoridadeExpurgoQA(t *testing.T, q *retratoLegadoQA) AutoridadeExpurgoLegado {
	t.Helper()
	adocao, err := DigestAdocaoExpurgoLegado(q.origem, q.p.Escopo)
	if err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(q.prova)
	if err != nil {
		t.Fatal(err)
	}
	prova := sha256.Sum256(b)
	return AutoridadeExpurgoLegado{
		Observar: q.consultar(t, nil),
		Confirmar: func(_ context.Context, c ConsultaExpurgoLegado) (ConfirmacaoExpurgoLegado, error) {
			if c.Origem != q.origem || c.Escopo != q.p.Escopo {
				t.Fatal("A confirmação não consultou a adoção e o escopo da fixture.")
			}
			if f, err := abrirFlockQA(t, q.lock); f != nil || !errors.Is(err, syscall.EWOULDBLOCK) {
				if f != nil {
					f.Close()
				}
				t.Fatalf("A confirmação aconteceu fora do mesmo flock: %v", err)
			}
			// A instalação e o inventário são independentes e fixos nesta
			// fixture. O pedido da fase seleciona um efeito sintético.
			return ConfirmacaoExpurgoLegado{
				AdocaoSHA256: adocao, Alvo: sha256Binario(q.p.Escopo.Alvo), ProvaSHA256: prova,
				PlanoSHA256: c.PlanoSHA256, Fronteira: c.Fronteira, IntencaoSHA256: sha256Binario(c.Tentativa.IntencaoSHA256),
				Manutencao: true, ExpurgoSemOutrosEscritores: true,
			}, nil
		},
	}
}

func fonteExpurgoSoObservarQA(observar ConferirFonteLegada) AutoridadeExpurgoLegado {
	return AutoridadeExpurgoLegado{Observar: observar,
		Confirmar: func(context.Context, ConsultaExpurgoLegado) (ConfirmacaoExpurgoLegado, error) {
			return ConfirmacaoExpurgoLegado{}, errors.New("confirmação inesperada na fixture")
		}}
}

func TestExecutarLegadoLocalRemoveApenasConjuntoPlano(t *testing.T) {
	q := prepararRetratoLegadoQA(t)
	adicionarCandidatoMaisAntigoQA(t, q)
	gravarLegadoQA(t, filepath.Join(q.origem.Banco, "alheio.txt"), []byte("fora do catálogo"))
	antes := retratoPlanoQA(t, q.origem.Banco)
	delete(antes, q.origem.Banco) // O expurgo altera os metadados do próprio diretório.
	for _, sufixo := range []string{".dump.age", ".dump.age.sha256", "-ambiente.env.age", "-ambiente.env.age.sha256", ".confirmado.json"} {
		nome := filepath.Join(q.origem.Banco, legadoEmpate+sufixo)
		if _, existe := antes[nome]; !existe {
			t.Fatalf("Membro esperado não existe: %s", nome)
		}
		delete(antes, nome)
	}
	estado, dados := retratoPlanoQA(t, q.origem.Estado), retratoPlanoQA(t, q.origem.Dados)
	motor := motorPlanoQA(t, q)
	var tentativa execucao.Tentativa
	consultar := fonteExpurgoQA(t, q, func(atual execucao.Tentativa) error {
		if atual == (execucao.Tentativa{}) {
			return nil
		}
		tentativa = atual
		if atual.Pedido.Acao != execucao.Reter || !padraoHash.MatchString(atual.Pedido.PlanoSHA256) {
			t.Fatalf("Intenção de retenção não vinculada: %+v", atual)
		}
		b, err := os.ReadFile(filepath.Join(q.origem.JournalGo, atual.Operacao, "intencao.json"))
		if err != nil || hash(b) != atual.IntencaoSHA256 {
			t.Fatalf("A fase mutante exige a intenção persistida: %v", err)
		}
		return nil
	})
	e, err := ExecutarLegadoLocal(t.Context(), motor, q.origem, q.p, consultar)
	if err != nil || e.Desfecho != execucao.Aplicado || tentativa.IntencaoSHA256 == "" || e.IntencaoSHA256 != tentativa.IntencaoSHA256 {
		t.Fatalf("Desfecho não confirmado: %+v, %v", e, err)
	}
	depois := retratoPlanoQA(t, q.origem.Banco)
	delete(depois, q.origem.Banco)
	if !mesmoRetratoQA(antes, depois) || !mesmoRetratoQA(estado, retratoPlanoQA(t, q.origem.Estado)) ||
		!mesmoRetratoQA(dados, retratoPlanoQA(t, q.origem.Dados)) {
		t.Fatal("Somente os cinco membros do conjunto elegível deveriam desaparecer.")
	}
	if _, err := os.Stat(filepath.Join(q.origem.JournalGo, tentativa.Operacao, "desfecho.json")); err != nil {
		t.Fatal(err)
	}
}

func adicionarCandidatoMaisAntigoQA(t *testing.T, q *retratoLegadoQA) {
	t.Helper()
	const base = "frequenciapp-20260112T000000Z-00000002"
	r, membros := reciboPlanoQA(t, base, "2026-01-12T00:00:00.000Z", "gpg", q.p.Escopo, false)
	dump := base + ".dump.gpg"
	gravarLegadoQA(t, filepath.Join(q.origem.Banco, dump), []byte("bytes sintéticos de "+dump))
	gravarLegadoQA(t, filepath.Join(q.origem.Banco, dump+".sha256"), []byte(membros[0].SHA256+"  "+dump+"\n"))
	gravarLegadoQA(t, filepath.Join(q.origem.Banco, r.Nome), r.Bytes)
	q.prova.Recibos[r.Nome] = gravarLegadoQA(t, filepath.Join(q.origem.Estado, "recibos", r.Nome), r.Bytes)
	plano, err := PlanejarLegadoLocal(t.Context(), q.origem, q.p, q.consultar(t, nil))
	if err != nil || len(plano.Candidatos) != 2 || plano.Candidatos[0].Base != legadoEmpate || plano.Candidatos[1].Base != base {
		t.Fatalf("A fixture não produziu os dois candidatos esperados: %+v, %v", plano, err)
	}
}

func TestExecutarLegadoLocalRecusaSemEfeito(t *testing.T) {
	for _, caso := range []struct {
		nome     string
		preparar func(*testing.T, *retratoLegadoQA)
		quer     error
	}{
		{"dias zero", func(_ *testing.T, q *retratoLegadoQA) { *q.p.Dias = 0 }, nil},
		{"piso atingido", func(_ *testing.T, q *retratoLegadoQA) { *q.p.Minimo = 4 }, nil},
		{"fonte mista", func(_ *testing.T, q *retratoLegadoQA) { q.prova.SomenteLegado = false }, ErrRetratoLegado},
		{"pendência legada", func(t *testing.T, q *retratoLegadoQA) {
			gravarLegadoQA(t, filepath.Join(q.origem.Estado, "atualizacao-em-andamento.json"), nil)
		}, execucao.ErrPendente},
		{"pendência Go", func(t *testing.T, q *retratoLegadoQA) { q.gravarJournalGo(t, false) }, execucao.ErrPendente},
		{"trava diverge da adoção", func(t *testing.T, q *retratoLegadoQA) {
			if err := os.Rename(q.lock, filepath.Join(q.raiz, "lock-original")); err != nil {
				t.Fatal(err)
			}
			gravarLegadoQA(t, q.lock, nil)
		}, execucao.ErrTrava},
		{"quarentena anterior", func(t *testing.T, q *retratoLegadoQA) {
			if err := os.Mkdir(filepath.Join(q.origem.Banco, ".retencao-residuo"), 0700); err != nil {
				t.Fatal(err)
			}
		}, ErrRetratoLegado},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			q := prepararRetratoLegadoQA(t)
			caso.preparar(t, q)
			motor := motorPlanoQA(t, q)
			antes := retratoPlanoQA(t, q.raiz)
			e, err := ExecutarLegadoLocal(t.Context(), motor, q.origem, q.p, fonteExpurgoQA(t, q, func(tentativa execucao.Tentativa) error {
				if tentativa != (execucao.Tentativa{}) || caso.quer == execucao.ErrTrava {
					t.Fatal("A recusa não deveria chegar à autoridade desta fase.")
				}
				return nil
			}))
			if !errors.Is(err, caso.quer) || e != (execucao.Evidencia{}) || !mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
				t.Fatalf("Recusa ou no-op não preservou o estado: %+v, %v; esperado %v", e, err, caso.quer)
			}
		})
	}
}

func TestExecutarLegadoLocalRecusaTravaOcupada(t *testing.T) {
	q := prepararRetratoLegadoQA(t)
	f, err := abrirFlockQA(t, q.lock)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	motor := motorPlanoQA(t, q)
	antes := retratoPlanoQA(t, q.raiz)
	e, err := ExecutarLegadoLocal(t.Context(), motor, q.origem, q.p, fonteExpurgoSoObservarQA(func(context.Context, OrigemLegada, Escopo) (ProvaLegada, error) {
		t.Fatal("Não deve consultar a fonte com a trava ocupada.")
		return ProvaLegada{}, syscall.EWOULDBLOCK
	}))
	if !errors.Is(err, execucao.ErrOcupado) || e != (execucao.Evidencia{}) || !mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
		t.Fatalf("A disputa deveria bloquear a execução: %+v, %v", e, err)
	}
}
