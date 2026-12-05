// Prova que o limite local acompanha o tipo do artefato, não um teto fixo.
package retencao

import (
	"os"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

func TestArquivoLocalAceitaDumpNoTetoDoProdutor(t *testing.T) {
	f, err := os.CreateTemp(t.TempDir(), "dump")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := f.Chmod(0600); err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(limites.Cifra); err != nil {
		t.Skipf("sistema de arquivos não aceita arquivo esparso de %d bytes: %v", limites.Cifra, err)
	}
	info, err := f.Stat()
	if err != nil {
		t.Fatal(err)
	}
	if !arquivoLocal(info, limites.Cifra) {
		t.Fatal("dump no teto do produtor foi recusado")
	}
	if arquivoLocal(info, limites.Cifra-1) {
		t.Fatal("dump acima do teto foi aceito")
	}
}

func TestArquivoLocalMantemMetadadosPequenos(t *testing.T) {
	f, err := os.CreateTemp(t.TempDir(), "recibo")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := f.Chmod(0600); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write(make([]byte, limites.Recibo)); err != nil {
		t.Fatal(err)
	}
	info, err := f.Stat()
	if err != nil {
		t.Fatal(err)
	}
	if !arquivoLocal(info, limites.Recibo) {
		t.Fatal("recibo no próprio teto foi recusado")
	}
	if arquivoLocal(info, limites.Recibo-1) {
		t.Fatal("recibo acima do próprio teto foi aceito")
	}
}
