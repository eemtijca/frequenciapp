// Verifica a fronteira de identidade dos descritores recebidos pelo guardião.
package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestIdentidadePidfdNaoAceitaArquivoRegular(t *testing.T) {
	if err := isolado(); err != nil {
		t.Fatal(err)
	}
	f, err := os.Create(filepath.Join(t.TempDir(), "descritor-sintetico"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if id, err := identidadePidfd(int(f.Fd())); err == nil {
		t.Fatalf("identidade aceita fora de pidfs: %+v", id)
	}
}
