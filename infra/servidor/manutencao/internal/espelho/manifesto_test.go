// Confere o manifesto de transporte pelo contrato comum de limites.
package espelho_test

import (
	"crypto/sha256"
	"fmt"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

func manifestoTeste(dumpBytes, ambienteBytes, reciboBytes int64, ambiente bool) espelho.Manifesto {
	base := "frequenciapp-20261203T120000Z-aaaaaaaa"
	recibo := strings.Repeat("b", 64)
	var membros []espelho.Membro
	acrescentar := func(nome string, bytes int64) {
		sha := strings.Repeat("a", 64)
		linha := sha + "  " + nome + "\n"
		membros = append(membros, espelho.Membro{Nome: nome, SHA256: sha, Bytes: bytes},
			espelho.Membro{Nome: nome + ".sha256", SHA256: fmt.Sprintf("%x", sha256.Sum256([]byte(linha))), Bytes: int64(len(linha))})
	}
	acrescentar(base+".dump.age", dumpBytes)
	if ambiente {
		acrescentar(base+"-ambiente.env.age", ambienteBytes)
	}
	membros = append(membros, espelho.Membro{Nome: base + ".confirmado.json", SHA256: recibo, Bytes: reciboBytes})
	return espelho.Manifesto{Base: base, Destino: "destino", Membros: membros}
}

func TestManifestoDestinoValido(t *testing.T) {
	for _, caso := range []struct {
		destino string
		valido  bool
	}{
		{"", false},
		{"destino", true},
		{strings.Repeat("a", 256), true},
		{strings.Repeat("a", 257), false},
		{" destino", false},
		{"destino ", false},
	} {
		m := espelho.Manifesto{Destino: caso.destino}
		if got := m.DestinoValido(); got != caso.valido {
			t.Fatalf("destino %q: válido = %t; esperado %t", caso.destino, got, caso.valido)
		}
	}
}

func TestManifestoAceitaDumpNoTetoDoProdutor(t *testing.T) {
	if !manifestoTeste(limites.Cifra, limites.AmbienteCifrado, limites.Recibo, true).Valido() {
		t.Fatal("manifesto no teto do produtor foi recusado")
	}
	if manifestoTeste(limites.Cifra+1, limites.AmbienteCifrado, limites.Recibo, true).Valido() {
		t.Fatal("manifesto com dump acima do teto foi aceito")
	}
	if manifestoTeste(limites.Cifra, limites.AmbienteCifrado+1, limites.Recibo, true).Valido() {
		t.Fatal("manifesto com ambiente acima do teto foi aceito")
	}
	if manifestoTeste(limites.Cifra, limites.AmbienteCifrado, limites.Recibo+1, true).Valido() {
		t.Fatal("manifesto com recibo acima do teto foi aceito")
	}
	if !manifestoTeste(limites.Cifra, 0, limites.Recibo, false).Valido() {
		t.Fatal("manifesto sem ambiente foi recusado")
	}
}
