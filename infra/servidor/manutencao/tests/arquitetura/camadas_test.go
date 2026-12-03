// Verifica as regras de dependência e de nomes do módulo de manutenção.
package arquitetura

import (
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const modulo = "github.com/eemtijca/frequenciapp/infra/servidor/manutencao"

var fachadasPorComando = map[string][]string{
	modulo + "/cmd/frequenciapp-agenda":                {modulo + "/internal/httpcliente"},
	modulo + "/cmd/frequenciapp-manutencao":            {modulo + "/internal/diagnostico"},
	modulo + "/cmd/frequenciapp-manutencao-supervisor": {modulo + "/internal/lancador"},
	modulo + "/cmd/frequenciapp-notificar-falha":       {modulo + "/internal/httpcliente"},
}

func TestDependenciasPermitidas(t *testing.T) {
	raiz, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	comando := exec.Command("go", "list", "-f", `{{.ImportPath}}|{{.Name}}|{{join .Imports " "}}`, "./...")
	comando.Dir = raiz
	saida, err := comando.Output()
	if err != nil {
		t.Fatal(err)
	}
	for _, linha := range strings.Split(strings.TrimSpace(string(saida)), "\n") {
		partes := strings.SplitN(linha, "|", 3)
		if len(partes) != 3 {
			t.Fatalf("linha inesperada do go list: %q", linha)
		}
		pacote, nome := partes[0], partes[1]
		imports := strings.Fields(partes[2])
		if nome != "main" && len(nome) > 12 {
			t.Errorf("%s: nome de pacote %q excede 12 caracteres", pacote, nome)
		}
		for _, importado := range imports {
			if !strings.HasPrefix(importado, modulo+"/") {
				continue
			}
			if strings.HasPrefix(pacote, modulo+"/internal/") && strings.HasPrefix(importado, modulo+"/cmd/") {
				t.Errorf("%s importa comando %s", pacote, importado)
			}
			if strings.HasPrefix(pacote, modulo+"/cmd/") && !fachadaPermitida(pacote, importado) {
				t.Errorf("%s importa %s fora da lista de fachadas", pacote, importado)
			}
			if strings.Contains(importado, "/legado") || strings.Contains(importado, "/ponte") {
				t.Errorf("%s importa caminho de transição %s", pacote, importado)
			}
		}
	}
}

func fachadaPermitida(pacote, importado string) bool {
	for _, permitido := range fachadasPorComando[pacote] {
		if importado == permitido {
			return true
		}
	}
	return false
}
