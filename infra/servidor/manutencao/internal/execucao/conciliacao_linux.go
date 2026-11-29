// Fecha a intenção composta somente com prova do fim irreversível dos executores.
package execucao

import (
	"context"
	"crypto/ed25519"
	"errors"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
)

// ContextoEncerramentoComposto separa o atestado de qualquer autorização de escrita.
const ContextoEncerramentoComposto = "frequenciapp/encerramento-atualizacao-composta/v1"

var ErrEncerramento = errors.New("encerramento dos executores não comprovado")

// EncerramentoComposto contém a chave pública fixada na autoridade local e uma
// assinatura Ed25519ctx sobre o SHA-256 hexadecimal da intenção persistida.
// O custodiante independente atesta o controle exclusivo desde a intenção e
// que seus executores e requisições delegadas terminaram sem poder voltar a
// escrever, inclusive no daemon. A assinatura não atesta o resultado nem dá
// autoridade de escrita. Não basta o retorno do cliente ou a saúde do app.
type EncerramentoComposto struct {
	Chave      ed25519.PublicKey
	Assinatura []byte
}

// ConciliarAtualizacaoComMigracao não recebe aplicador, não consome outra
// qualificação e não revalida a vigência da autorização antiga. Só admite um
// desfecho aplicado da mesma intenção, sob a trava e com o backup recomprovado.
func (m *Motor) ConciliarAtualizacaoComMigracao(ctx context.Context, alvo, plano string, fim EncerramentoComposto,
	preparar func(context.Context, Tentativa) (recuperacao.Vinculo, ComCustodia, error)) (Evidencia, error) {
	if ctx == nil || m == nil || m.cfg.Alvo != alvo || !hashValido(plano) || preparar == nil {
		return Evidencia{}, ErrConfiguracao
	}
	return m.trancado(ctx, func(j journal, estado estadoJournal) (Evidencia, error) {
		t := estado.pendente
		if t.Operacao == "" {
			return Evidencia{}, ErrSemPendencia
		}
		if t.Pedido != (Pedido{Acao: AtualizarComMigracao, PlanoSHA256: plano}) || estado.ultimo != t {
			return Evidencia{}, ErrIncerta
		}
		if len(fim.Chave) != ed25519.PublicKeySize || digest(fim.Chave) != m.cfg.ChaveEncerramentoCompostoSHA256 ||
			len(fim.Assinatura) != ed25519.SignatureSize ||
			ed25519.VerifyWithOptions(fim.Chave, []byte(t.IntencaoSHA256), fim.Assinatura, &ed25519.Options{Context: ContextoEncerramentoComposto}) != nil {
			return Evidencia{}, errors.Join(ErrIncerta, ErrEncerramento)
		}
		provaFim := digest(fim.Assinatura)
		if err := m.conferirContinuidade(ctx); err != nil {
			return Evidencia{}, errors.Join(ErrIncerta, err)
		}
		b, custodiar, err := preparar(ctx, t)
		if err != nil || custodiar == nil || b != t.Backup {
			return Evidencia{}, errors.Join(ErrIncerta, err)
		}
		return sobCustodia(ctx, t, custodiar, func(observar Observar, conferirPin func() error) (Evidencia, error) {
			return m.concluirComposto(ctx, j, t, func(ctx context.Context, t Tentativa) (Evidencia, error) {
				e, err := observar(ctx, t)
				if err != nil || !e.confirma(t) || e.Desfecho != Aplicado {
					return Evidencia{}, ErrIncerta
				}
				e.ProvaSHA256 = digest([]byte(e.ProvaSHA256 + provaFim))
				return e, nil
			}, conferirPin)
		})
	})
}
