//go:build fa_qa_ciclo

// Liga o leitor da descrição cedida somente no binário de teste projetado.
package compose

import "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodia"

func init() {
	confirmarTerminalRetidoQA = (*custodia.Custodia).ConfirmarTerminalRetidoQA
}
