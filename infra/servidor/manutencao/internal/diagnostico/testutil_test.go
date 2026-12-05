// Reúne fixtures e conversões comuns aos testes de diagnóstico.
package diagnostico

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

const alvoTeste = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const operacaoTeste = "15cd9ca1-4c22-4404-8a3e-9ccfb23b8d4e"

func gravarTeste(t *testing.T, raiz, nome, conteudo string) {
	t.Helper()
	p := filepath.Join(raiz, nome)
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(conteudo), 0600); err != nil {
		t.Fatal(err)
	}
}

func jsonTeste(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
