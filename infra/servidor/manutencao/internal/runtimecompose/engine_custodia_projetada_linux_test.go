//go:build fa_qa_ciclo

// Liga o leitor da descrição cedida somente no binário de teste projetado.
package runtimecompose

import "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/custodiadigital"

func init() {
	confirmarTerminalRetidoQA = (*custodiadigital.Custodia).ConfirmarTerminalRetidoQA
}
