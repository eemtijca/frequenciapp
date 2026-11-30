// Verifica o recibo independente do plano composto antes de consultar a instalação.
package runtimecompose

import (
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

// A expectativa vem do plano local e dos bytes da prova administrativa já
// autenticada. Nenhuma expectativa, inclusive a chave, vem do recibo recebido.
// A admissão não substitui a recuperação, a observação da base viva nem o
// consumo antirreplay sob a trava operacional.
func conferirReciboTransicao(p implantacao.Pedido, plano migracaooperacional.Plano, provaSHA256 string) bool {
	v, err := implantacao.VinculoTransicao(p, plano, provaSHA256)
	if err != nil {
		return false
	}
	verificador, err := autoridade.Preparar(p.Qualificacao.Politica, autoridade.Esperado{Vinculo: v, Lote: loteTransicao(plano.Aprovacao)})
	if err != nil {
		return false
	}
	_, err = verificador.Verificar(p.Qualificacao.Pacote, time.Now())
	return err == nil
}

func loteTransicao(a migrador.Aprovacao) autoridade.Lote {
	migracoes := func(ms []migrador.Migracao) []autoridade.Migracao {
		r := make([]autoridade.Migracao, len(ms))
		for i, m := range ms {
			r[i] = autoridade.Migracao(m)
		}
		return r
	}
	return autoridade.Lote{Anteriores: migracoes(a.Anteriores), Novas: migracoes(a.Novas)}
}
