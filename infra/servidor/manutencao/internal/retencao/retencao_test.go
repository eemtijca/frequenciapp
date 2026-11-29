// Exercita a seleção de conjuntos sem depender de disco, relógio ou transporte.
package retencao_test

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
)

func hash(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }

func cenario(copia retencao.Copia) (retencao.Politica, retencao.Catalogo, retencao.Observacao, retencao.Pins) {
	agora := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	p := retencao.Politica{
		Escopo: retencao.Escopo{Alvo: "instalacao-sintetica", Banco: "frequencia", Schema: "public", Destino: "espelho:teste"},
		Copia:  copia, Agora: agora, ValidadeObservacao: time.Minute, Minimo: new(1), Dias: new(30),
	}
	return p, retencao.Catalogo{Completo: true}, retencao.Observacao{
		Completa: true, Escopo: p.Escopo, Copia: copia, Em: agora.Add(-time.Second),
	}, retencao.Pins{Completos: true}
}

func incluir(t *testing.T, c *retencao.Catalogo, o *retencao.Observacao, base, em, cifra string, ambiente, remoto bool, mudar func(map[string]any)) string {
	t.Helper()
	nome := base + ".confirmado.json"
	artefatos := []map[string]string{}
	par := func(nome string) {
		sha := hash([]byte("conteúdo sintético de " + nome))
		artefatos = append(artefatos,
			map[string]string{"nome": nome, "sha256": sha},
			map[string]string{"nome": nome + ".sha256", "sha256": hash([]byte(sha + "  " + nome + "\n"))},
		)
	}
	par(base + ".dump." + cifra)
	if ambiente {
		par(base + "-ambiente.env." + cifra)
	}
	r := map[string]any{
		"versao": 1, "base": base, "em": em,
		"escopo":       map[string]any{"tipo": "schema", "alvo": "instalacao-sintetica", "banco": "frequencia", "schema": "public"},
		"criptografia": cifra, "destinatario": "chave-ficticia", "remoto": "espelho:teste",
		"etapas":    map[string]any{"local": true, "remotoVerificado": remoto, "recuperacaoExercitada": false},
		"artefatos": artefatos,
	}
	if mudar != nil {
		mudar(r)
	}
	b, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range artefatos {
		o.Membros = append(o.Membros, retencao.MembroObservado{Nome: a["nome"], SHA256: a["sha256"], Regular: true})
	}
	o.Membros = append(o.Membros, retencao.MembroObservado{Nome: nome, SHA256: hash(b), Regular: true})
	c.Recibos = append(c.Recibos, retencao.Recibo{Nome: nome, Bytes: b, SHA256: hash(b)})
	return base
}

func TestPlanejaMembrosExatosSemIncluirPin(t *testing.T) {
	p, c, o, pins := cenario(retencao.Local)
	antigo := incluir(t, &c, &o, "frequenciapp-20260101T000000Z-11111111", "2026-01-01T00:01:00Z", "age", true, true, nil)
	fixado := incluir(t, &c, &o, "frequenciapp-20260201T000000Z-22222222", "2026-02-01T00:01:00Z", "gpg", false, false, nil)
	incluir(t, &c, &o, "frequenciapp-20260301T000000Z-33333333", "2026-03-01T00:01:00Z", "gpg", false, false, nil)
	pins.Bases = []string{fixado}
	o.Membros = append(o.Membros, retencao.MembroObservado{Nome: antigo + ".dump.gpg"})
	plano, err := retencao.Planejar(p, c, o, pins)
	if err != nil || plano.Confirmados != 3 || len(plano.Candidatos) != 1 || plano.Candidatos[0].Base != antigo {
		t.Fatalf("esperava três confirmados e apenas o conjunto antigo sem pin: %+v, %v", plano, err)
	}
	var nomes []string
	for _, a := range plano.Candidatos[0].Membros {
		nomes = append(nomes, a.Nome)
	}
	if !reflect.DeepEqual(nomes, []string{antigo + ".dump.age", antigo + ".dump.age.sha256", antigo + "-ambiente.env.age", antigo + "-ambiente.env.age.sha256", antigo + ".confirmado.json"}) {
		t.Fatalf("membros do conjunto: %v", nomes)
	}
}

func trocarBytes(c *retencao.Catalogo, o *retencao.Observacao, f func(string) string) {
	r := &c.Recibos[0]
	r.Bytes = []byte(f(string(r.Bytes)))
	r.SHA256 = hash(r.Bytes)
	for i := range o.Membros {
		if strings.HasSuffix(o.Membros[i].Nome, ".confirmado.json") {
			o.Membros[i].SHA256 = r.SHA256
		}
	}
}

func TestAceitaReciboV1ComOrigemOpcionalDePreMigracao(t *testing.T) {
	p, c, o, pins := cenario(retencao.Local)
	p.Minimo = new(0)
	incluir(t, &c, &o, baseAntiga, dataAntiga, "gpg", false, false, func(r map[string]any) {
		r["origem"] = map[string]any{
			"operacao": "aa00bb11-2222-3333-4444-555555555555", "container": strings.Repeat("a", 64),
			"cluster": "18446744073709551615", "banco": "frequencia", "schema": "public", "bancoOid": "1", "schemaOid": "4294967295",
		}
	})
	plano, err := retencao.Planejar(p, c, o, pins)
	if err != nil || plano.Confirmados != 1 || len(plano.Candidatos) != 1 || len(plano.Candidatos[0].Membros) != 3 ||
		plano.Candidatos[0].Membros[2].SHA256 != c.Recibos[0].SHA256 {
		t.Fatalf("recibo v1 de pré-migração não reconhecido: %+v, %v", plano, err)
	}
	// Não se recodifica o documento para conferir o SHA-256 observado.
	trocarBytes(&c, &o, func(s string) string { return "  " + s + "\n" })
	comEspacos, err := retencao.Planejar(p, c, o, pins)
	if err != nil || comEspacos.Confirmados != 1 || len(comEspacos.Candidatos) != 1 ||
		comEspacos.Candidatos[0].Membros[2].SHA256 == plano.Candidatos[0].Membros[2].SHA256 {
		t.Fatalf("SHA-256 do recibo deve ligar os bytes originais: %+v, %v", comEspacos, err)
	}
}

func TestRecusaReciboAlteradoOuAmbiguo(t *testing.T) {
	for nome, alterar := range map[string]func(string) string{
		"campo duplicado":    func(s string) string { return `{"versao":1,` + s[1:] },
		"duplicata escapada": func(s string) string { return `{"vers\u0061o":1,` + s[1:] },
		"documento extra":    func(s string) string { return s + `{}` },
		"data impossível":    func(s string) string { return strings.Replace(s, dataAntiga, "2026-02-30T00:01:00Z", 1) },
		"base impossível": func(s string) string {
			return strings.Replace(s, baseAntiga, "frequenciapp-20260230T000000Z-11111111", 1)
		},
		"versão desconhecida":        func(s string) string { return strings.Replace(s, `"versao":1`, `"versao":2`, 1) },
		"origem divergente":          func(s string) string { return `{"origem":null,` + s[1:] },
		"artefato de outro conjunto": func(s string) string { return strings.Replace(s, baseAntiga+".dump.gpg", baseNova+".dump.gpg", 1) },
		"sidecar de outro arquivo": func(s string) string {
			sha := hash([]byte("conteúdo sintético de " + baseAntiga + ".dump.gpg"))
			return strings.Replace(s, hash([]byte(sha+"  "+baseAntiga+".dump.gpg\n")), hash([]byte(sha+"  outro.dump.gpg\n")), 1)
		},
	} {
		t.Run(nome, func(t *testing.T) {
			p, c, o, pins := cenario(retencao.Local)
			p.Minimo = new(0)
			incluir(t, &c, &o, baseAntiga, dataAntiga, "gpg", false, false, nil)
			trocarBytes(&c, &o, alterar)
			plano, err := retencao.Planejar(p, c, o, pins)
			if err == nil || plano.Confirmados != 0 || len(plano.Candidatos) != 0 {
				t.Fatalf("recibo recusado não produz resultado parcial: %+v, %v", plano, err)
			}
		})
	}
	t.Run("hash confiável independente", func(t *testing.T) {
		p, c, o, pins := cenario(retencao.Local)
		p.Minimo = new(0)
		incluir(t, &c, &o, baseAntiga, dataAntiga, "gpg", false, false, nil)
		esperado := c.Recibos[0].SHA256
		trocarBytes(&c, &o, func(s string) string { return s + "\n" })
		c.Recibos[0].SHA256 = esperado
		plano, err := retencao.Planejar(p, c, o, pins)
		if err == nil || plano.Confirmados != 0 || len(plano.Candidatos) != 0 {
			t.Fatalf("os bytes da observação não podem alterar o hash de referência: %+v, %v", plano, err)
		}
	})
}
