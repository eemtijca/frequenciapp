// Usa o leitor da fixture sem duplicar o contrato de publicação do custodiante.
package custodiadigital

import (
	"context"
	"os"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func (c *Custodia) ConfirmarTerminalRetidoQA(ctx context.Context, l *execucao.LeitorTerminal, v Vinculo, operacao, plano string, f *os.File) (ReciboTerminal, error) {
	return c.confirmarTerminal(ctx, v, operacao, plano, func(ctx context.Context, op, plano, digest string, receber func(execucao.Terminal) error) error {
		return l.ComTerminalRetidoQA(ctx, op, plano, digest, f, receber)
	})
}
