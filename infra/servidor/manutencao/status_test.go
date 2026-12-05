// Exercita o diagnóstico antes da primeira operação da instalação.
package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStatusDeJournalVazio(t *testing.T) {
	d := t.TempDir()
	gravarTeste(t, d, "perfil.json", `{"versao":2,"alvo":"`+alvoTeste+`"}`)
	if err := os.MkdirAll(filepath.Join(d, "dados", "journal"), 0700); err != nil {
		t.Fatal(err)
	}
	if c, s := rodarTeste("status", "--diretorio", d, "--alvo", alvoTeste); c != 0 || !strings.Contains(s, `"resultado":"sem_pendencia_no_recorte"`) || !strings.Contains(s, `"encerradas_no_recorte":0`) || !strings.Contains(s, `"autoriza_mutacao":false`) {
		t.Fatalf("journal vazio: %d %s", c, s)
	}
}
