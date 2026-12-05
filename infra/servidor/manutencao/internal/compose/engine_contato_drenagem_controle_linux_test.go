//go:build integration

// Confere offline os estados e a saída sanitizada da sonda de drenagem.
package compose

import "testing"

func TestContatoDrenagemContadores(t *testing.T) {
	for _, caso := range []struct {
		nome, stat, visiveis, valor, falta, auxiliares string
	}{
		{"ausente", "nr_descendants 0\n", "0", "ausente", "descendentes_em_remocao", ""},
		{"zero", "nr_descendants 0\nnr_dying_descendants 0\nnr_dying_subsys_memory 5\n", "0", "0", "nenhuma", ""},
		{"positivo", "nr_descendants 0\nnr_dying_descendants 2\nnr_dying_subsys_cpu 0\nnr_dying_subsys_memory 1\nnr_dying_subsys_pids 2\nnr_dying_subsys_io 99\n", "0", "2", "descendentes_em_remocao", " nr_dying_subsys_cpu=0 nr_dying_subsys_memory=1 nr_dying_subsys_pids=2"},
		{"invalido", "nr_descendants 0\nnr_dying_descendants 0\nnr_dying_descendants 1\n", "invalido", "invalido", "descendentes", ""},
		{"visiveis", "nr_descendants 1\nnr_dying_descendants 1\n", "1", "1", "descendentes", ""},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			e := estadoCgroupQA{eventos: "populated 0\n", stat: caso.stat}
			got := diagnosticoDrenagemContatoQA(e, e.faltaVazio(0))
			want := "populated=0 processos_diretos=0 nr_descendants=" + caso.visiveis +
				" nr_dying_descendants=" + caso.valor + " primeira_condicao=" + caso.falta + caso.auxiliares
			if got != want {
				t.Fatalf("diagnóstico %q, esperado %q", got, want)
			}
		})
	}
}
