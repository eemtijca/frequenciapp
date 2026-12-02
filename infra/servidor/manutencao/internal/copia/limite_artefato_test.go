// Garante que o limite do artefato acompanha o limite configurado do dump.
package copia

import (
	"os"
	"testing"
)

func TestAbrirArtefatoAceitaLimiteConfiguradoAcimaDeOitoGiB(t *testing.T) {
	raiz, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer raiz.Close()
	f, err := raiz.OpenFile("artefato", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(9 << 30); err != nil {
		_ = f.Close()
		t.Skipf("sistema de arquivos não aceita arquivo esparso de 9 GiB: %v", err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	aberto, err := abrirArtefato(raiz, "artefato", 9<<30+(1<<20))
	if err != nil {
		t.Fatalf("limite configurado acima de 8 GiB não foi aceito: %v", err)
	}
	if err := aberto.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := abrirArtefato(raiz, "artefato", 8<<30); err == nil {
		t.Fatal("limite menor que o arquivo foi aceito")
	}
}
