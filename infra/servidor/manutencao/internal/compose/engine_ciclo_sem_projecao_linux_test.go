//go:build integration && !fa_qa_ciclo

// Preserva a recusa de perímetro quando o dublê TLS não foi projetado.
package compose

import "testing"

func TestTrocasSucessivasEngineDescartavel(t *testing.T) {
	exigirPerimetroQA(t, false)
	t.Fatal("ensaio exige o binário de teste projetado com o provedor TLS")
}
