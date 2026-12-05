// Confere o contrato de limites da custódia pelo nome literal dos membros.
package custodiadigital

import (
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

func vinculoTeste(dumpBytes, ambienteBytes, reciboBytes int64, ambiente bool) Vinculo {
	base := "frequenciapp-20261203T120000Z-aaaaaaaa"
	recibo := strings.Repeat("b", 64)
	var membros []espelho.Membro
	acrescentar := func(nome string, bytes int64) {
		sha := strings.Repeat("a", 64)
		linha := sha + "  " + nome + "\n"
		membros = append(membros, espelho.Membro{Nome: nome, SHA256: sha, Bytes: bytes},
			espelho.Membro{Nome: nome + ".sha256", SHA256: digest([]byte(linha)), Bytes: int64(len(linha))})
	}
	acrescentar(base+".dump.age", dumpBytes)
	if ambiente {
		acrescentar(base+"-ambiente.env.age", ambienteBytes)
	}
	membros = append(membros, espelho.Membro{Nome: base + ".confirmado.json", SHA256: recibo, Bytes: reciboBytes})
	return Vinculo{Alvo: strings.Repeat("c", 64), IntencaoSHA256: strings.Repeat("d", 64), ReciboSHA256: recibo,
		Manifesto: espelho.Manifesto{Base: base, Destino: "destino", Membros: membros}}
}

func TestVinculoRecusaDestinoForaDoContrato(t *testing.T) {
	v := vinculoTeste(limites.Cifra, limites.AmbienteCifrado, limites.Recibo, true)
	v.Manifesto.Destino = " destino"
	if v.valido() {
		t.Fatal("destino com espaço inicial foi aceito")
	}
	v.Manifesto.Destino = strings.Repeat("a", 257)
	if v.valido() {
		t.Fatal("destino acima de 256 bytes foi aceito")
	}
}

func TestVinculoAceitaDumpNoTetoDoProdutor(t *testing.T) {
	if v := vinculoTeste(limites.Cifra, limites.AmbienteCifrado, limites.Recibo, true); !v.valido() {
		t.Fatal("conjunto no teto do produtor foi recusado")
	}
	if v := vinculoTeste(limites.Cifra+1, limites.AmbienteCifrado, limites.Recibo, true); v.valido() {
		t.Fatal("dump acima do teto do produtor foi aceito")
	}
	if v := vinculoTeste(limites.Cifra, limites.AmbienteCifrado+1, limites.Recibo, true); v.valido() {
		t.Fatal("ambiente acima do próprio teto foi aceito")
	}
	if v := vinculoTeste(limites.Cifra, limites.AmbienteCifrado, limites.Recibo+1, true); v.valido() {
		t.Fatal("recibo acima do próprio teto foi aceito")
	}
	if v := vinculoTeste(limites.Cifra, 0, limites.Recibo, false); !v.valido() {
		t.Fatal("conjunto sem ambiente foi recusado")
	}
}
