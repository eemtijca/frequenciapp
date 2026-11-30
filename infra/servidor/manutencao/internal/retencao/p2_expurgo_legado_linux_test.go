// Verifica a recusa após a revogação de uma autoridade durante a consulta da outra.
package retencao

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestP2ExpurgoLegadoRecusaAutoridadeRevogada(t *testing.T) {
	for _, aposIntencao := range []bool{false, true} {
		nome := "antes da intenção"
		if aposIntencao {
			nome = "após a intenção"
		}
		t.Run(nome, func(t *testing.T) {
			q := prepararRetratoLegadoQA(t)
			vigente := true
			motor, err := execucao.Abrir(execucao.Configuracao{Alvo: q.p.Escopo.Alvo, RaizTrava: q.origem.Travas,
				RaizJournal: q.origem.JournalGo, ConferirLegado: func(context.Context) (string, error) {
					if !vigente {
						return "", execucao.ErrLegado
					}
					return q.p.Escopo.Alvo, nil
				}})
			if err != nil {
				t.Fatal(err)
			}
			var tentativa execucao.Tentativa
			var antes map[string]arquivoPlanoQA
			revogar := func(atual execucao.Tentativa) {
				vigente = false
				tentativa = atual
				antes = retratoPlanoQA(t, q.raiz)
			}
			fonte := autoridadeExpurgoQA(t, q)
			confirmar := fonte.Confirmar
			fonte.Confirmar = func(ctx context.Context, c ConsultaExpurgoLegado) (ConfirmacaoExpurgoLegado, error) {
				if vigente && aposIntencao == (c.Tentativa.Operacao != "") {
					// Revogação enquanto a confirmação verifica o lado do expurgo.
					revogar(c.Tentativa)
				}
				resposta, err := confirmar(ctx, c)
				resposta.Manutencao = vigente
				return resposta, err
			}
			e, err := ExecutarLegadoLocal(t.Context(), motor, q.origem, q.p, fonte)
			if vigente || !errors.Is(err, execucao.ErrLegado) || errors.Is(err, execucao.ErrIncerta) != aposIntencao || e != (execucao.Evidencia{}) ||
				!mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
				t.Fatalf("Revogação deve barrar a escrita da fase: revogada=%t, evidência=%+v, erro=%v", !vigente, e, err)
			}
			if aposIntencao {
				conferirExpurgoPendenteQA(t, q, tentativa)
			}
		})
	}
}

func TestP2ExpurgoLegadoProvaIntegraNaoMantemVigencia(t *testing.T) {
	q := prepararRetratoLegadoQA(t)
	antes := retratoPlanoQA(t, q.raiz)
	ctx, cancelar := context.WithTimeout(t.Context(), time.Second*20)
	defer cancelar()
	q.p.ValidadeObservacao = time.Minute
	armada, vigente := false, true
	sonda := sondaExpurgoQA{ctx, func() {
		if armada {
			vigente = false
		}
	}}
	fonte := autoridadeExpurgoQA(t, q)
	fonte.Observar = q.consultar(t, func(n int) {
		// A segunda leitura ainda entrega o inventário inteiro e
		// intacto. Revogação na releitura física que a sucede.
		if n == 2 {
			armada = true
		}
	})
	confirmar := fonte.Confirmar
	fonte.Confirmar = func(ctx context.Context, c ConsultaExpurgoLegado) (ConfirmacaoExpurgoLegado, error) {
		resposta, err := confirmar(ctx, c)
		resposta.ExpurgoSemOutrosEscritores = vigente
		return resposta, err
	}
	e, err := ExecutarLegadoLocal(sonda, motorPlanoQA(t, q), q.origem, q.p, fonte)
	if vigente || !errors.Is(err, ErrRetratoLegado) || errors.Is(err, execucao.ErrIncerta) || e != (execucao.Evidencia{}) ||
		!mesmoRetratoQA(antes, retratoPlanoQA(t, q.raiz)) {
		t.Fatalf("Prova íntegra não autoriza após perda de vigência: revogada=%t, evidência=%+v, erro=%v", !vigente, e, err)
	}
}
