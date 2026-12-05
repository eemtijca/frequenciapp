// Exercita a verificação pela interface pública, sem arquivo, daemon ou rede.
package autoridade_test

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	a "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
)

var agora = time.Unix(1770000000, 0)

func hash(c string) string   { return strings.Repeat(c, 64) }
func digest(c string) string { return "sha256:" + hash(c) }

func prepararFixture() (a.Politica, a.Esperado, a.Manifesto) {
	chave := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{27}, ed25519.SeedSize)).Public().(ed25519.PublicKey)
	return a.Politica{ChavePublica: chave, Epoca: 3, ValidadeMaxima: time.Hour}, a.Esperado{
			Vinculo: a.Vinculo{
				AlvoOperacional: hash("e"), Base: strings.Repeat("a", 40), Alvo: strings.Repeat("b", 40),
				ImagemBaseID: digest("0"),
				ImagemAlvo: a.Imagem{
					Referencia: "ghcr.io/eemtijca/frequenciapp@" + digest("1"), Indice: digest("1"),
					Manifesto: digest("2"), Config: digest("3"), ID: digest("1"),
				},
				ModeloBaseSHA256: hash("4"), ModeloAlvoSHA256: hash("5"), PerfilSHA256: hash("6"),
				PlanoSHA256: hash("7"), BackupSHA256: hash("8"),
			},
			Lote: a.Lote{
				Anteriores: []a.Migracao{{Nome: "20261001000000_inicial", SHA256: hash("9")}},
				Novas:      []a.Migracao{{Nome: "20261101000000_coluna", SHA256: hash("a")}, {Nome: "20261102000000_preferencia", SHA256: hash("b")}},
			},
			UltimaSequencia: 40,
		}, a.Manifesto{
			Formato: 1, Papel: "qualificacao-app", Aplicativo: "eemtijca/frequenciapp", Epoca: 3,
			Sequencia: 41, EmitidaEm: agora.Unix() - 60, ExpiraEm: agora.Unix() + 60,
			Vinculo: a.Vinculo{
				AlvoOperacional: hash("e"), Base: strings.Repeat("a", 40), Alvo: strings.Repeat("b", 40),
				ImagemBaseID: digest("0"),
				ImagemAlvo: a.Imagem{
					Referencia: "ghcr.io/eemtijca/frequenciapp@" + digest("1"), Indice: digest("1"),
					Manifesto: digest("2"), Config: digest("3"), ID: digest("1"),
				},
				ModeloBaseSHA256: hash("4"), ModeloAlvoSHA256: hash("5"), PerfilSHA256: hash("6"),
				PlanoSHA256: hash("7"), BackupSHA256: hash("8"),
			},
			Lote: a.Lote{
				Anteriores: []a.Migracao{{Nome: "20261001000000_inicial", SHA256: hash("9")}},
				Novas:      []a.Migracao{{Nome: "20261101000000_coluna", SHA256: hash("a")}, {Nome: "20261102000000_preferencia", SHA256: hash("b")}},
			},
			Ensaios: a.Ensaios{App: true, Migracoes: true},
		}
}

func serializar(t *testing.T, m a.Manifesto) []byte {
	t.Helper()
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func assinar(t *testing.T, b []byte, seed byte, contexto string) a.Pacote {
	t.Helper()
	chave := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{seed}, ed25519.SeedSize))
	assinatura, err := chave.Sign(nil, b, &ed25519.Options{Context: contexto})
	if err != nil {
		t.Fatal(err)
	}
	return a.Pacote{Manifesto: b, Assinatura: assinatura}
}

func verificador(t *testing.T, p a.Politica, esperado a.Esperado) a.Verificador {
	t.Helper()
	v, err := a.Preparar(p, esperado)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestConfirmaQualificacaoDoAppComLoteExato(t *testing.T) {
	p, esperado, manifesto := prepararFixture()
	v := verificador(t, p, esperado)
	b := serializar(t, manifesto)
	prova, err := v.Verificar(assinar(t, b, 27, "frequenciapp/qualificacao-app/v1"), agora)
	if err != nil {
		t.Fatalf("qualificação válida recusada: %v", err)
	}
	obtido, sha := prova.Dados()
	h := sha256.Sum256(b)
	if sha != hex.EncodeToString(h[:]) || !reflect.DeepEqual(obtido, manifesto) {
		t.Fatal("a prova não vincula o manifesto autenticado")
	}
}
