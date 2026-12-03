// Confere os vínculos e a granularidade da decisão final no expurgo sintético.
package retencao

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestP2ExpurgoLegadoConsultaUmaVezPorEscrita(t *testing.T) {
	q := prepararRetratoLegadoQA(t)
	legado, inventarios := 0, 0
	motor, err := execucao.Abrir(execucao.Configuracao{Alvo: q.p.Escopo.Alvo, RaizTrava: q.origem.Travas,
		RaizJournal: q.origem.JournalGo, ConferirLegado: func(context.Context) (string, error) { legado++; return q.p.Escopo.Alvo, nil }})
	if err != nil {
		t.Fatal(err)
	}
	fonte := autoridadeExpurgoQA(t, q)
	fonte.Observar = q.consultar(t, func(n int) { inventarios = n })
	var confirmadas []execucao.FronteiraRetencao
	var intencao execucao.Tentativa
	confirmar := fonte.Confirmar
	fonte.Confirmar = func(ctx context.Context, c ConsultaExpurgoLegado) (ConfirmacaoExpurgoLegado, error) {
		if inventarios != 2 || legado != 1 {
			t.Fatalf("Consultas fora do preparo: inventários=%d, motor=%d", inventarios, legado)
		}
		confirmadas = append(confirmadas, c.Fronteira)
		switch c.Fronteira.Etapa {
		case execucao.GravarIntencaoRetencao:
			if c.Tentativa != (execucao.Tentativa{}) {
				t.Fatal("A intenção ainda não existe.")
			}
		case execucao.CriarQuarentenaRetencao:
			intencao = c.Tentativa
			if intencao.Operacao == "" || c.PlanoSHA256 != sha256Binario(intencao.Pedido.PlanoSHA256) {
				t.Fatal("Plano não corresponde à intenção.")
			}
		default:
			if c.Tentativa != intencao {
				t.Fatal("A tentativa mudou entre efeitos.")
			}
		}
		return confirmar(ctx, c)
	}
	e, err := ExecutarLegadoLocal(t.Context(), motor, q.origem, q.p, fonte)
	if err != nil || e.Desfecho != execucao.Aplicado || inventarios != 2 || legado != 1 {
		t.Fatalf("Conclusão, preparo ou decisão inesperados: %+v, %v (inventários=%d, motor=%d)", e, err, inventarios, legado)
	}
	unica := func(e execucao.EtapaRetencao) execucao.FronteiraRetencao { return execucao.FronteiraRetencao{Etapa: e} }
	esperadas := []execucao.FronteiraRetencao{unica(execucao.GravarIntencaoRetencao), unica(execucao.CriarQuarentenaRetencao)}
	for _, etapa := range []execucao.EtapaRetencao{execucao.MoverMembroRetencao, execucao.ExcluirMembroRetencao} {
		for i := uint8(1); i <= 5; i++ {
			esperadas = append(esperadas, execucao.FronteiraRetencao{Etapa: etapa, Membro: i})
		}
	}
	esperadas = append(esperadas, unica(execucao.RemoverQuarentenaRetencao), unica(execucao.GravarDesfechoRetencao))
	if !slices.Equal(esperadas, confirmadas) {
		t.Fatalf("Escritas sem confirmação única na ordem esperada: %v", confirmadas)
	}
}

func TestP2ExpurgoLegadoRecusaConfirmacaoDivergente(t *testing.T) {
	for _, caso := range []struct {
		nome  string
		etapa execucao.EtapaRetencao
		mudar func(*ConfirmacaoExpurgoLegado)
		quer  error
	}{
		{"prova", execucao.GravarIntencaoRetencao, func(r *ConfirmacaoExpurgoLegado) { r.ProvaSHA256[0] ^= 1 }, ErrRetratoLegado},
		{"adoção e escopo", execucao.GravarIntencaoRetencao, func(r *ConfirmacaoExpurgoLegado) { r.AdocaoSHA256[0] ^= 1 }, ErrRetratoLegado},
		{"alvo", execucao.GravarIntencaoRetencao, func(r *ConfirmacaoExpurgoLegado) { r.Alvo[0] ^= 1 }, execucao.ErrLegado},
		{"plano", execucao.GravarIntencaoRetencao, func(r *ConfirmacaoExpurgoLegado) { r.PlanoSHA256[0] ^= 1 }, ErrRetratoLegado},
		{"etapa", execucao.CriarQuarentenaRetencao, func(r *ConfirmacaoExpurgoLegado) { r.Fronteira.Etapa = execucao.GravarDesfechoRetencao }, ErrRetratoLegado},
		{"intenção", execucao.CriarQuarentenaRetencao, func(r *ConfirmacaoExpurgoLegado) { r.IntencaoSHA256[0] ^= 1 }, ErrRetratoLegado},
		{"outro membro", execucao.MoverMembroRetencao, func(r *ConfirmacaoExpurgoLegado) { r.Fronteira.Membro++ }, ErrRetratoLegado},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			q := prepararRetratoLegadoQA(t)
			fonte := autoridadeExpurgoQA(t, q)
			confirmar := fonte.Confirmar
			var antes map[string]arquivoPlanoQA
			var tentativa execucao.Tentativa
			fonte.Confirmar = func(ctx context.Context, c ConsultaExpurgoLegado) (ConfirmacaoExpurgoLegado, error) {
				r, err := confirmar(ctx, c)
				if c.Fronteira.Etapa == caso.etapa && antes == nil {
					antes = retratoPlanoQA(t, q.raiz)
					tentativa = c.Tentativa
					caso.mudar(&r)
				}
				return r, err
			}
			e, err := ExecutarLegadoLocal(t.Context(), motorPlanoQA(t, q), q.origem, q.p, fonte)
			apos := caso.etapa != execucao.GravarIntencaoRetencao
			if antes == nil || !errors.Is(err, caso.quer) || errors.Is(err, execucao.ErrIncerta) != apos || e != (execucao.Evidencia{}) || !mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
				t.Fatalf("Confirmação divergente não deve permitir a escrita: %+v, %v", e, err)
			}
			if apos {
				conferirExpurgoPendenteQA(t, q, tentativa)
			}
		})
	}
}

func TestP2ExpurgoLegadoRecusaSemConfirmadorConjunto(t *testing.T) {
	q := prepararRetratoLegadoQA(t)
	antes := retratoPlanoQA(t, q.raiz)
	fonte := AutoridadeExpurgoLegado{Observar: q.consultar(t, func(int) { t.Fatal("Não deve preparar sem confirmação conjunta.") })}
	e, err := ExecutarLegadoLocal(t.Context(), motorPlanoQA(t, q), q.origem, q.p, fonte)
	if !errors.Is(err, ErrRetratoLegado) || e != (execucao.Evidencia{}) || !mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
		t.Fatalf("Sem confirmação conjunta, deve recusar sem escrita: %+v, %v", e, err)
	}
}
