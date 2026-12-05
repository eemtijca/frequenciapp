// Prova as fronteiras do contrato comum de tamanho.
package limites_test

import (
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

func TestDeNomeAplicaCadaTetoAoSufixoExato(t *testing.T) {
	for _, caso := range []struct {
		nome   string
		limite int64
	}{
		{"frequenciapp-20261203T120000Z-aaaaaaaa.dump.age", limites.Cifra},
		{"frequenciapp-20261203T120000Z-aaaaaaaa.dump.gpg", limites.Cifra},
		{"frequenciapp-20261203T120000Z-aaaaaaaa-ambiente.env.age", limites.AmbienteCifrado},
		{"frequenciapp-20261203T120000Z-aaaaaaaa-ambiente.env.gpg", limites.AmbienteCifrado},
		{"frequenciapp-20261203T120000Z-aaaaaaaa.dump.age.sha256", limites.Sidecar},
		{"frequenciapp-20261203T120000Z-aaaaaaaa.confirmado.json", limites.Recibo},
	} {
		limite, ok := limites.DeNome(caso.nome)
		if !ok || limite != caso.limite {
			t.Fatalf("%s: limite = %d, %v; esperado %d", caso.nome, limite, ok, caso.limite)
		}
	}
	for _, nome := range []string{"", "dump", "frequenciapp-20261203T120000Z-aaaaaaaa.dump.zip", "confirmado.json", "x.sha256.bak"} {
		if limite, ok := limites.DeNome(nome); ok || limite != 0 {
			t.Fatalf("%q foi classificado como %d", nome, limite)
		}
	}
}

func TestTetosMantemDumpGrandeEMetadadosPequenos(t *testing.T) {
	if limites.Cifra != limites.Dump+limites.CifraMargem {
		t.Fatal("o teto da cifra não acompanha o dump")
	}
	if limites.AmbienteCifrado <= limites.Ambiente {
		t.Fatal("o ambiente cifrado deveria acomodar o envelope")
	}
	if limites.Sidecar >= limites.Recibo || limites.Recibo >= limites.Ambiente || limites.Ambiente >= limites.Dump {
		t.Fatal("a ordem dos limites por tipo de artefato não é estrita")
	}
}

func TestCifraMargemCobreAsTagsEAge(t *testing.T) {
	const bloco, tag = int64(64 << 10), int64(16)
	tags := (limites.Dump + bloco - 1) / bloco * tag
	if limites.CifraMargem != tags+(64<<10) {
		t.Fatalf("margem = %d; esperado tags (%d) + cabeçalho (%d)", limites.CifraMargem, tags, 64<<10)
	}
	if limites.Cifra <= limites.Dump+tags+16 {
		t.Fatal("o teto cifrado não cobre as tags e o nonce do age")
	}
}

func TestReciboLegadoMantemFaixaHistorica(t *testing.T) {
	if limites.ReciboLegado != 1<<20 {
		t.Fatalf("teto legado = %d; esperado 1 MiB", limites.ReciboLegado)
	}
	if limites.Recibo >= limites.ReciboLegado {
		t.Fatal("o recibo novo não pode herdar o teto legado")
	}
}
