//go:build integration

// Confere a exceção de memória sem aceitar contadores ausentes.
package compose

import "testing"

func TestSomenteMemoriaEmRemocaoCgroupQA(t *testing.T) {
	base := "nr_descendants 0\nnr_dying_descendants 2\nnr_dying_subsys_cpu 0\nnr_dying_subsys_memory 2\nnr_dying_subsys_pids 0\n"
	for _, caso := range []struct {
		nome, stat string
		aceito     bool
	}{
		{"completo", base, true},
		{"sem_cpu", "nr_descendants 0\nnr_dying_descendants 2\nnr_dying_subsys_memory 2\nnr_dying_subsys_pids 0\n", false},
		{"sem_pids", "nr_descendants 0\nnr_dying_descendants 2\nnr_dying_subsys_cpu 0\nnr_dying_subsys_memory 2\n", false},
		{"cpu_vivo", "nr_descendants 0\nnr_dying_descendants 2\nnr_dying_subsys_cpu 1\nnr_dying_subsys_memory 2\nnr_dying_subsys_pids 0\n", false},
		{"pids_vivo", "nr_descendants 0\nnr_dying_descendants 2\nnr_dying_subsys_cpu 0\nnr_dying_subsys_memory 2\nnr_dying_subsys_pids 1\n", false},
		{"sem_memoria", "nr_descendants 0\nnr_dying_descendants 2\nnr_dying_subsys_cpu 0\nnr_dying_subsys_memory 0\nnr_dying_subsys_pids 0\n", false},
		{"sem_dying", "nr_descendants 0\nnr_dying_descendants 0\nnr_dying_subsys_cpu 0\nnr_dying_subsys_memory 0\nnr_dying_subsys_pids 0\n", false},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			if got := somenteMemoriaEmRemocaoCgroupQA(caso.stat); got != caso.aceito {
				t.Fatalf("aceitação=%t, esperada=%t", got, caso.aceito)
			}
		})
	}
}
