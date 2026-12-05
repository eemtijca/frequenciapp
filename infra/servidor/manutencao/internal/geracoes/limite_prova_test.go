// Verifica o limite de saída da sonda inclusive no caminho io.Copy.
package geracoes

import (
	"bytes"
	"io"
	"testing"
)

func TestSaidaDaSondaNaoExpandePorReaderFrom(t *testing.T) {
	var destino saidaDiagnostico
	fonte := struct{ io.Reader }{bytes.NewReader(make([]byte, 20<<10))}
	if _, err := io.Copy(&destino, fonte); err == nil || !destino.excedeu {
		t.Fatal("a cópia contornou o limite da sonda")
	}
}
