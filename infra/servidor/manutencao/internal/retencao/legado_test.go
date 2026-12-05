// Exercita seleção e recusas do plano administrativo sobre conjuntos planos sintéticos.
package retencao

import (
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

const (
	legadoVigente = "frequenciapp-20260115T000000Z-00000002"
	legadoEmpate  = "frequenciapp-20260115T000000Z-00000001"
	legadoPinned  = "frequenciapp-20260110T000000Z-00000001"
	legadoCorte   = "frequenciapp-20260201T000000Z-00000001"
	legadoParcial = "frequenciapp-20260227T000000Z-00000001"
	legadoOutro   = "frequenciapp-20260228T000000Z-00000001"
)

var escopoLegado = Escopo{Alvo: "compose-sintetico", Banco: "banco_sintetico", Schema: "public", Destino: "falso:copias"}

func montarPoliticaLegada() Politica {
	minimo, dias := 1, 28
	return Politica{Escopo: escopoLegado, Copia: Local, Agora: time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC),
		ValidadeObservacao: time.Minute, Minimo: &minimo, Dias: &dias}
}

func reciboPlanoQA(t *testing.T, base, em, cifra string, escopo Escopo, ambiente bool) (Recibo, []MembroObservado) {
	t.Helper()
	nomes := []string{base + ".dump." + cifra}
	if ambiente {
		nomes = append(nomes, base+"-ambiente.env."+cifra)
	}
	var membros []MembroObservado
	var artefatos []map[string]string
	for _, nome := range nomes {
		sha := hash([]byte("bytes sintéticos de " + nome))
		for _, a := range []Artefato{{nome, sha}, {nome + ".sha256", hash([]byte(sha + "  " + nome + "\n"))}} {
			membros = append(membros, MembroObservado{a.Nome, a.SHA256, true})
			artefatos = append(artefatos, map[string]string{"nome": a.Nome, "sha256": a.SHA256})
		}
	}
	b, err := json.Marshal(map[string]any{
		"versao": 1, "base": base, "em": em, "criptografia": cifra, "destinatario": "destinatario-sintetico", "remoto": escopo.Destino,
		"escopo": map[string]string{"tipo": "schema", "alvo": escopo.Alvo, "banco": escopo.Banco, "schema": escopo.Schema},
		"etapas": map[string]bool{"local": true, "remotoVerificado": false, "recuperacaoExercitada": false}, "artefatos": artefatos,
	})
	if err != nil {
		t.Fatal(err)
	}
	r := Recibo{Nome: base + ".confirmado.json", Bytes: b, SHA256: hash(b)}
	return r, append(membros, MembroObservado{r.Nome, r.SHA256, true})
}

func planoLegadoQA(t *testing.T) (Politica, Catalogo, Observacao, EstadoLegado) {
	t.Helper()
	p := montarPoliticaLegada()
	c := Catalogo{Completo: true}
	o := Observacao{Completa: true, Copia: Local, Escopo: p.Escopo, Em: p.Agora}
	e := EstadoLegado{Escopo: p.Escopo, SemPendencias: true, Pins: Pins{Completos: true, Bases: []string{legadoPinned}}}
	for _, v := range []struct{ base, em, cifra string }{
		{legadoEmpate, "2026-01-15T00:00:00.000Z", "age"},
		{legadoParcial, "2026-02-27T00:00:00.000Z", "age"},
		{legadoPinned, "2026-01-10T00:00:00.000Z", "gpg"},
		{legadoCorte, "2026-02-01T00:00:00.000Z", "gpg"},
		{legadoVigente, "2026-01-15T00:00:00.000Z", "gpg"},
		{legadoOutro, "2026-02-28T00:00:00.000Z", "gpg"},
	} {
		escopo := p.Escopo
		if v.base == legadoOutro {
			escopo.Schema = "outro"
		}
		r, membros := reciboPlanoQA(t, v.base, v.em, v.cifra, escopo, v.cifra == "age")
		if v.base == legadoVigente {
			e.Vigente = Artefato{r.Nome, r.SHA256}
		}
		if v.base == legadoParcial {
			membros = membros[1:]
		}
		c.Recibos = append(c.Recibos, r)
		o.Membros = append(o.Membros, membros...)
	}
	return p, c, o, e
}

func linhasLegado(plano Plano) string {
	var linhas strings.Builder
	for _, c := range plano.Candidatos {
		for _, m := range c.Membros {
			fmt.Fprintf(&linhas, "%s\t%s\n", c.Base, m.Nome)
		}
	}
	return linhas.String()
}

func TestPlanejarLegadoPisoIdadePinsEVigente(t *testing.T) {
	p, c, o, e := planoLegadoQA(t)
	plano, err := PlanejarLegado(p, c, o, e)
	if err != nil || plano.Confirmados != 4 || len(plano.Candidatos) != 1 || plano.Candidatos[0].Base != legadoEmpate {
		t.Fatalf("Plano deve preservar piso, pin, vigente e limite exato: %+v, %v", plano, err)
	}
	var membros []string
	for _, a := range plano.Candidatos[0].Membros {
		membros = append(membros, strings.TrimPrefix(a.Nome, legadoEmpate))
	}
	if !slices.Equal(membros, []string{".dump.age", ".dump.age.sha256", "-ambiente.env.age", "-ambiente.env.age.sha256", ".confirmado.json"}) {
		t.Fatalf("Membros do candidato plano divergentes: %v", membros)
	}
	*p.Minimo = 0
	plano, err = PlanejarLegado(p, c, o, e)
	if err != nil || len(plano.Candidatos) != 1 || plano.Candidatos[0].Base != legadoEmpate {
		t.Fatalf("O vigente também precisa ser preservado sem piso: %+v, %v", plano, err)
	}
	*p.Dias = 0
	plano, err = PlanejarLegado(p, c, o, e)
	if err != nil || plano.Confirmados != 4 || len(plano.Candidatos) != 0 {
		t.Fatalf("Dias zero desativa a seleção: %+v, %v", plano, err)
	}
}

func TestPlanejarLegadoPreservaMaisRecenteIntegroSemPiso(t *testing.T) {
	p, c, o, e := planoLegadoQA(t)
	*p.Minimo = 0
	p.Agora = p.Agora.Add(time.Millisecond)
	const empateMaisAntigo = "frequenciapp-20260201T000000Z-00000000"
	for _, entrada := range []struct{ base, em string }{
		{empateMaisAntigo, "2026-02-01T00:00:00.000Z"},
		{"frequenciapp-20260301T000001Z-00000001", "2026-03-01T00:00:01.000Z"},
	} {
		r, membros := reciboPlanoQA(t, entrada.base, entrada.em, "gpg", p.Escopo, false)
		c.Recibos = append(c.Recibos, r)
		o.Membros = append(o.Membros, membros...)
	}

	plano, err := PlanejarLegado(p, c, o, e)
	if err != nil || plano.Confirmados != 5 {
		t.Fatalf("Esperava cinco conjuntos íntegros do escopo até a observação: %+v, %v", plano, err)
	}
	var bases []string
	for _, candidato := range plano.Candidatos {
		if candidato.Base == legadoCorte {
			t.Errorf("O backup íntegro mais recente não pode ser candidato: %s", candidato.Base)
		}
		bases = append(bases, candidato.Base)
	}
	if !slices.Contains(bases, empateMaisAntigo) || !slices.Contains(bases, legadoEmpate) {
		t.Errorf("Os conjuntos mais antigos continuam elegíveis: %v", bases)
	}
}

func TestPlanejarLegadoExcluiCandidatoComBytesDivergentes(t *testing.T) {
	p, c, o, e := planoLegadoQA(t)
	for i, m := range o.Membros {
		if m.Nome == legadoEmpate+"-ambiente.env.age.sha256" {
			o.Membros[i].SHA256 = strings.Repeat("a", 64)
		}
	}
	plano, err := PlanejarLegado(p, c, o, e)
	if err != nil || plano.Confirmados != 3 || len(plano.Candidatos) != 0 {
		t.Fatalf("Bytes divergentes não podem contar nem produzir plano para o conjunto: %+v, %v", plano, err)
	}
}

func TestPlanejarLegadoRecusaCatalogoMistoComDataGoV1NaoCanonica(t *testing.T) {
	p, c, o, e := planoLegadoQA(t)
	// O recibo Go v1 serializa time.Time, que admite precisão superior a milissegundos.
	em := time.Date(2026, 1, 9, 0, 0, 0, 123456789, time.UTC).Format(time.RFC3339Nano)
	r, membros := reciboPlanoQA(t, "frequenciapp-20260109T000000Z-00000001", em, "gpg", p.Escopo, false)
	c.Recibos = append(c.Recibos, r)
	o.Membros = append(o.Membros, membros...)

	if plano, err := Planejar(p, c, o, e.Pins); err != nil || plano.Confirmados != 5 {
		t.Fatalf("O controle precisa reconhecer o recibo v1 no planejador geral: %+v, %v", plano, err)
	}
	if plano, err := PlanejarLegado(p, c, o, e); err == nil || !reflect.DeepEqual(plano, Plano{}) {
		t.Fatalf("O catálogo misto deve ser recusado sem plano parcial: %+v, %v", plano, err)
	}
}

func TestPlanejarLegadoRecusaRetratosNãoComprovados(t *testing.T) {
	for nome, alterar := range map[string]func(*Politica, *Catalogo, *Observacao, *EstadoLegado){
		"pendência ou estado indeterminado": func(_ *Politica, _ *Catalogo, _ *Observacao, e *EstadoLegado) { e.SemPendencias = false },
		"escopo do estado divergente":       func(_ *Politica, _ *Catalogo, _ *Observacao, e *EstadoLegado) { e.Escopo.Alvo = "outro" },
		"inventário de pins indeterminado":  func(_ *Politica, _ *Catalogo, _ *Observacao, e *EstadoLegado) { e.Pins.Completos = false },
		"pin sem referência própria": func(_ *Politica, _ *Catalogo, _ *Observacao, e *EstadoLegado) {
			e.Pins.Bases = []string{"frequenciapp-20260101T000000Z-00000001"}
		},
		"ponteiro sozinho":                  func(_ *Politica, c *Catalogo, _ *Observacao, _ *EstadoLegado) { c.Recibos = nil },
		"ponteiro sem digest de referência": func(_ *Politica, _ *Catalogo, _ *Observacao, e *EstadoLegado) { e.Vigente.SHA256 = "" },
		"vigente parcial": func(_ *Politica, _ *Catalogo, o *Observacao, _ *EstadoLegado) {
			o.Membros = slices.DeleteFunc(o.Membros, func(m MembroObservado) bool { return m.Nome == legadoVigente+".dump.gpg" })
		},
		"catálogo parcial":                func(_ *Politica, c *Catalogo, _ *Observacao, _ *EstadoLegado) { c.Completo = false },
		"observação parcial":              func(_ *Politica, _ *Catalogo, o *Observacao, _ *EstadoLegado) { o.Completa = false },
		"observação fora da validade":     func(_ *Politica, _ *Catalogo, o *Observacao, _ *EstadoLegado) { o.Em = o.Em.Add(-time.Hour) },
		"escopo da observação divergente": func(_ *Politica, _ *Catalogo, o *Observacao, _ *EstadoLegado) { o.Escopo.Destino = "outro:copias" },
		"cópia remota":                    func(p *Politica, _ *Catalogo, o *Observacao, _ *EstadoLegado) { p.Copia, o.Copia = Espelho, Espelho },
		"duplicata catalogada": func(_ *Politica, c *Catalogo, _ *Observacao, _ *EstadoLegado) {
			c.Recibos = append(c.Recibos, c.Recibos[0])
		},
		"recibo de referência adulterado": func(_ *Politica, c *Catalogo, _ *Observacao, _ *EstadoLegado) { c.Recibos[0].Bytes[0] = '[' },
		"data de referência não canônica": func(_ *Politica, c *Catalogo, o *Observacao, _ *EstadoLegado) {
			r := &c.Recibos[0]
			r.Bytes = []byte(strings.Replace(string(r.Bytes), "2026-01-15T00:00:00.000Z", "2026-01-14T21:00:00.000-03:00", 1))
			r.SHA256 = hash(r.Bytes)
			for i := range o.Membros {
				if o.Membros[i].Nome == r.Nome {
					o.Membros[i].SHA256 = r.SHA256
				}
			}
		},
		"recibo observado sem referência": func(_ *Politica, c *Catalogo, _ *Observacao, _ *EstadoLegado) { c.Recibos = c.Recibos[1:] },
		"nome observado não plano": func(_ *Politica, _ *Catalogo, o *Observacao, _ *EstadoLegado) {
			o.Membros[0].Nome = "origem/" + o.Membros[0].Nome
		},
	} {
		t.Run(nome, func(t *testing.T) {
			p, c, o, e := planoLegadoQA(t)
			alterar(&p, &c, &o, &e)
			plano, err := PlanejarLegado(p, c, o, e)
			if err == nil || !reflect.DeepEqual(plano, Plano{}) {
				t.Fatalf("Esperava recusa sem plano parcial: %+v, %v", plano, err)
			}
		})
	}
}

func reciboComTamanho(t *testing.T, tamanho int) Recibo {
	t.Helper()
	r, _ := reciboPlanoQA(t, legadoVigente, "2026-01-15T00:00:00.000Z", "gpg", escopoLegado, false)
	var m map[string]any
	if err := json.Unmarshal(r.Bytes, &m); err != nil {
		t.Fatal(err)
	}
	m["padding"] = ""
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if len(b) > tamanho {
		t.Fatalf("recibo base (%d bytes) excede o alvo de %d", len(b), tamanho)
	}
	m["padding"] = strings.Repeat("x", tamanho-len(b))
	b, err = json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if len(b) != tamanho {
		t.Fatalf("recibo sintético tem %d bytes; esperado %d", len(b), tamanho)
	}
	return Recibo{Nome: r.Nome, Bytes: b, SHA256: hash(b)}
}

func TestReciboLegadoPreservaFaixaHistorica(t *testing.T) {
	for _, caso := range []struct {
		nome         string
		tamanho      int
		novo, legado bool
	}{
		{"limite novo", 16 << 10, true, true},
		{"acima do novo", (16 << 10) + 1, false, true},
		{"limite legado", 1 << 20, false, true},
		{"acima do legado", (1 << 20) + 1, false, false},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			r := reciboComTamanho(t, caso.tamanho)
			if _, err := lerReciboNoFormato(r, false); (err == nil) != caso.novo {
				t.Fatalf("formato novo: erro = %v; aceita esperado = %v", err, caso.novo)
			}
			if _, err := lerReciboNoFormato(r, true); (err == nil) != caso.legado {
				t.Fatalf("legado: erro = %v; aceita esperado = %v", err, caso.legado)
			}
		})
	}
}
