// Cobre as recusas do planejador e a preservação do mínimo em cada destino.
package retencao_test

import (
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retencao"
)

const (
	baseAntiga = "frequenciapp-20260101T000000Z-11111111"
	baseNova   = "frequenciapp-20260201T000000Z-22222222"
	dataAntiga = "2026-01-01T00:01:00Z"
	dataNova   = "2026-02-01T00:01:00Z"
)

func TestMinimoContaApenasCopiasDoDestinoDisponiveis(t *testing.T) {
	p, c, o, pins := cenario(retencao.Espelho)
	incluir(t, &c, &o, baseAntiga, dataAntiga, "gpg", false, true, nil)
	incluir(t, &c, &o, baseNova, dataNova, "age", false, true, nil)
	incluir(t, &c, &o, "frequenciapp-20260301T000000Z-33333333", "2026-03-01T00:01:00Z", "gpg", false, false, nil)
	incluir(t, &c, &o, "frequenciapp-20260401T000000Z-44444444", "2026-04-01T00:01:00Z", "gpg", false, true, func(r map[string]any) { r["remoto"] = "espelho:outro" })
	incluir(t, &c, &o, "frequenciapp-20260501T000000Z-55555555", "2026-05-01T00:01:00Z", "age", false, true, func(r map[string]any) {
		r["escopo"].(map[string]any)["banco"] = nil
	})
	incluir(t, &c, &o, "frequenciapp-20260601T000000Z-66666666", "2026-06-01T00:01:00Z", "age", false, true, func(r map[string]any) {
		r["escopo"].(map[string]any)["schema"] = "outro"
	})
	incluir(t, &c, &o, "frequenciapp-20260701T000000Z-77777777", "2026-07-01T00:01:00Z", "age", false, true, func(r map[string]any) {
		r["escopo"].(map[string]any)["alvo"] = "outra-instalacao"
	})
	incluir(t, &c, &o, "frequenciapp-20261201T000000Z-88888888", "2026-12-01T00:01:00Z", "gpg", false, true, nil)
	plano, err := retencao.Planejar(p, c, o, pins)
	if err != nil || plano.Confirmados != 2 || len(plano.Candidatos) != 1 || plano.Candidatos[0].Base != baseAntiga {
		t.Fatalf("só duas cópias confirmadas no espelho, com a mais recente preservada: %+v, %v", plano, err)
	}
	for nome, alterar := range map[string]func(*retencao.MembroObservado){
		"ausente":         func(m *retencao.MembroObservado) { m.Nome += ".parcial" },
		"não regular":     func(m *retencao.MembroObservado) { m.Regular = false },
		"hash divergente": func(m *retencao.MembroObservado) { m.SHA256 = strings.Repeat("0", 64) },
	} {
		t.Run(nome, func(t *testing.T) {
			for _, sufixo := range []string{".dump.age", ".dump.age.sha256", ".confirmado.json"} {
				retrato := o
				retrato.Membros = append([]retencao.MembroObservado(nil), o.Membros...)
				for i := range retrato.Membros {
					if retrato.Membros[i].Nome == baseNova+sufixo {
						alterar(&retrato.Membros[i])
					}
				}
				plano, err := retencao.Planejar(p, c, retrato, pins)
				if err != nil || plano.Confirmados != 1 || len(plano.Candidatos) != 0 {
					t.Fatalf("membro %s: o único conjunto disponível precisa ser preservado: %+v, %v", sufixo, plano, err)
				}
			}
		})
	}
}

func TestIdadeEstritaEDesempateIndependenteDaOrdem(t *testing.T) {
	p, c, o, pins := cenario(retencao.Local)
	menor := incluir(t, &c, &o, "frequenciapp-20261030T000000Z-11111111", "2026-10-30T12:59:59+01:00", "gpg", false, false, nil)
	maior := incluir(t, &c, &o, "frequenciapp-20261030T000000Z-22222222", "2026-10-30T11:59:59Z", "gpg", false, false, nil)
	limite := incluir(t, &c, &o, "frequenciapp-20261030T000000Z-33333333", "2026-10-30T09:00:00-03:00", "gpg", false, false, nil)
	p.Minimo = new(2)
	plano, err := retencao.Planejar(p, c, o, pins)
	if err != nil || len(plano.Candidatos) != 1 || plano.Candidatos[0].Base != menor {
		t.Fatalf("ordem por instante e desempate pela base: %+v, %v", plano, err)
	}
	c.Recibos[0], c.Recibos[2] = c.Recibos[2], c.Recibos[0]
	invertido, err := retencao.Planejar(p, c, o, pins)
	if err != nil || !reflect.DeepEqual(plano, invertido) {
		t.Fatalf("ordem de entrada afetou o plano: %+v, %v", invertido, err)
	}
	p.Minimo = new(0)
	plano, err = retencao.Planejar(p, c, o, pins)
	if err != nil || len(plano.Candidatos) != 2 || plano.Candidatos[0].Base != maior || plano.Candidatos[1].Base != menor {
		t.Fatalf("%s tem exatamente 30 dias, apenas os dois mais antigos são candidatos: %+v, %v", limite, plano, err)
	}
	p.Dias = new(0)
	plano, err = retencao.Planejar(p, c, o, pins)
	if err != nil || plano.Confirmados != 3 || len(plano.Candidatos) != 0 {
		t.Fatalf("zero dias desativa a seleção sem perder o diagnóstico: %+v, %v", plano, err)
	}
}

func TestRecusaRetratoIncompletoAmbiguoOuDefasado(t *testing.T) {
	for _, nome := range []string{"sem mínimo", "sem idade", "idade negativa", "mínimo negativo", "catálogo parcial", "bases duplicadas", "pins parciais", "pin inválido", "inventário parcial", "inventário defasado", "inventário futuro", "cópia divergente", "destino divergente", "nomes duplicados", "nomes remotos ambíguos"} {
		t.Run(nome, func(t *testing.T) {
			p, c, o, pins := cenario(retencao.Espelho)
			p.Minimo = new(0)
			incluir(t, &c, &o, baseAntiga, dataAntiga, "gpg", false, true, nil)
			switch nome {
			case "sem mínimo":
				p.Minimo = nil
			case "sem idade":
				p.Dias = nil
			case "idade negativa":
				p.Dias = new(-1)
			case "mínimo negativo":
				p.Minimo = new(-1)
			case "catálogo parcial":
				c.Completo = false
			case "bases duplicadas":
				c.Recibos = append(c.Recibos, c.Recibos[0])
			case "pins parciais":
				pins.Completos = false
			case "pin inválido":
				pins.Bases = []string{"../pin"}
			case "inventário parcial":
				o.Completa = false
			case "inventário defasado":
				o.Em = p.Agora.Add(-p.ValidadeObservacao - time.Nanosecond)
			case "inventário futuro":
				o.Em = p.Agora.Add(time.Nanosecond)
			case "cópia divergente":
				o.Copia = retencao.Local
			case "destino divergente":
				o.Escopo.Destino += "/outra"
			case "nomes duplicados":
				o.Membros = append(o.Membros, o.Membros[0])
			case "nomes remotos ambíguos":
				o.Membros = append(o.Membros, retencao.MembroObservado{Nome: strings.ToUpper(o.Membros[0].Nome)})
			default:
				t.Fatal("controle negativo não preparado")
			}
			plano, err := retencao.Planejar(p, c, o, pins)
			if err == nil || plano.Confirmados != 0 || len(plano.Candidatos) != 0 {
				t.Fatalf("retrato recusado não pode produzir resultado parcial: %+v, %v", plano, err)
			}
		})
	}
}
