// Exercita a entrada de laboratório separada do diagnóstico.
package main

import (
	"bytes"
	"strings"
	"testing"
)

func rodar(args ...string) (int, string) {
	var saida, erros bytes.Buffer
	codigo := executar(args, &saida, &erros)
	return codigo, saida.String() + erros.String()
}

func TestSemComandoMostraAjuda(t *testing.T) {
	c, s := rodar()
	if c != 0 || !strings.Contains(s, "Uso: frequenciapp-manutencao-lab") || !strings.Contains(s, "backup criar") {
		t.Fatalf("ajuda: %d %s", c, s)
	}
}

func TestVersaoEmJSON(t *testing.T) {
	c, s := rodar("versao", "--json")
	if c != 0 || !strings.Contains(s, `"comando":"versao"`) {
		t.Fatalf("versão: %d %s", c, s)
	}
}
