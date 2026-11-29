// Confere a leitura do formato JSON do renderer Compose qualificado.
package implantacao_test

import (
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
)

func TestDecodificaUmaCamadaDoRendererComposeQualificado(t *testing.T) {
	entrada := []byte(`{"name":"qa","services":{"app":{"environment":{"LITERAL":"$$A-$$$$B"}}}}`)
	quero := `{"name":"qa","services":{"app":{"environment":{"LITERAL":"$A-$$B"}}}}`
	if got, err := implantacao.DecodificarConfigCompose("5.5.1", entrada); err != nil || got != quero {
		t.Fatalf("modelo não preservado: %v", err)
	}
	for _, caso := range []struct{ versao, json string }{
		{"5.5.2", string(entrada)},
		{"5.5.1", `{"literal":"$A"}`},
		{"5.5.1", `{"literal":"$$A","literal":"$$B"}`},
		{"5.5.1", `{} {}`},
	} {
		if got, err := implantacao.DecodificarConfigCompose(caso.versao, []byte(caso.json)); err == nil || got != "" {
			t.Fatal("Entrada desconhecida ou ambígua aceita.")
		}
	}
}
