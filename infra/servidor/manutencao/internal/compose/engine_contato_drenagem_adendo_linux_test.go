//go:build integration

// Confere a limpeza condicionada e o resumo das amostras offline.
package compose

import (
	"os"
	goruntime "runtime"
	"testing"
)

func TestContatoDrenagemRecolhimento(t *testing.T) {
	for _, caso := range []struct {
		nome, eventos, stat, procs, trocar, statPai string
		nominal, remove                             bool
	}{
		{nome: "nominal", nominal: true, remove: true},
		{nome: "falha_com_folha_vazia", remove: true},
		{nome: "folha_ocupada", eventos: "populated 1\n", procs: "101\n"},
		{nome: "processo_direto", procs: "101\n"},
		{nome: "descendente_extra", stat: "nr_descendants 1\nnr_dying_descendants 0\n"},
		{nome: "descendente_em_remocao", stat: "nr_descendants 0\nnr_dying_descendants 1\n"},
		{nome: "contador_ausente", stat: "nr_descendants 0\n"},
		{nome: "pai_com_grupo_extra", statPai: "nr_descendants 2\nnr_dying_descendants 0\n"},
		{nome: "folha_trocada", trocar: folhaDrenagemContatoQA},
		{nome: "pai_trocado", trocar: paiDrenagemContatoQA},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			dir := t.TempDir()
			criarFolha := func() {
				if err := os.MkdirAll(dir+"/"+folhaDrenagemContatoQA, 0700); err != nil {
					t.Fatal(err)
				}
			}
			criarFolha()
			raiz, err := os.OpenRoot(dir)
			if err != nil {
				t.Fatal(err)
			}
			defer raiz.Close()
			statPai := caso.statPai
			if statPai == "" {
				statPai = "nr_descendants 1\nnr_dying_descendants 0\n"
			}
			pai := fixarFixtureDrenagemContatoQA(t, raiz, paiDrenagemContatoQA, "populated 0\n", statPai, "")
			eventos, stat := caso.eventos, caso.stat
			if eventos == "" {
				eventos = "populated 0\n"
			}
			if stat == "" {
				stat = "nr_descendants 0\nnr_dying_descendants 0\n"
			}
			folha := fixarFixtureDrenagemContatoQA(t, raiz, folhaDrenagemContatoQA, eventos, stat, caso.procs)
			if caso.trocar != "" {
				if err := raiz.Rename(caso.trocar, caso.trocar+"-original"); err != nil {
					t.Fatal(err)
				}
				criarFolha()
			}
			atual, err := raiz.Lstat(folhaDrenagemContatoQA)
			if err != nil {
				t.Fatal(err)
			}
			remocoes, recusas := 0, 0
			remover := func() error {
				remocoes++
				// A fixture usa arquivos regulares; no cgroupfs esses arquivos são virtuais.
				for _, k := range []string{"cgroup.events", "cgroup.stat", "cgroup.procs"} {
					if err := folha.raiz.Remove(k); err != nil {
						return err
					}
				}
				return pai.raiz.Remove(nomeFolhaDrenagemContatoQA)
			}
			terminou := make(chan struct{})
			go func() {
				defer close(terminou)
				executarComFolhaDrenagemContatoQA(raiz, pai, folha, remover, func() { recusas++ }, func(recolher func() bool) {
					if !caso.nominal {
						// Fatal interrompe a goroutine da sonda com Goexit e executa os defers.
						goruntime.Goexit()
					}
					if !recolher() {
						t.Error("remoção nominal recusada")
					}
				})
			}()
			<-terminou
			depois, err := raiz.Lstat(folhaDrenagemContatoQA)
			if caso.remove {
				if remocoes != 1 || recusas != 0 || !os.IsNotExist(err) {
					t.Fatal("folha própria e vazia não foi recolhida exatamente uma vez")
				}
			} else if remocoes != 0 || recusas != 1 || err != nil || !os.SameFile(atual, depois) {
				t.Fatal("folha sem prova deve ser preservada, com recusa explícita e sem chamada de remoção")
			}
			if _, err := folha.ancora.Stat(); err == nil {
				t.Fatal("pin da folha permaneceu aberto")
			}
		})
	}
}

func fixarFixtureDrenagemContatoQA(t *testing.T, raiz *os.Root, nome, eventos, stat, procs string) *cgroupQA {
	t.Helper()
	p, err := raiz.OpenRoot(nome)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = p.Close() })
	f, err := p.Open(".")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = f.Close() })
	info, err := f.Stat()
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{"cgroup.events": eventos, "cgroup.stat": stat, "cgroup.procs": procs} {
		if err := p.WriteFile(k, []byte(v), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return &cgroupQA{raiz: p, ancora: f, info: info}
}

func TestContatoDrenagemResumo(t *testing.T) {
	amostra := func(stat string, afetado bool) amostraDrenagemContatoQA {
		e := estadoCgroupQA{eventos: "populated 0\n", stat: stat}
		return amostraDrenagemContatoQA{estado: e, falta: e.faltaVazio(0), afetado: afetado}
	}
	zero := amostra("nr_descendants 0\nnr_dying_descendants 0\n", true)
	positivo := amostra("nr_descendants 0\nnr_dying_descendants 2\n", true)
	alheio := amostra("nr_descendants 0\nnr_dying_descendants 2\n", false)
	ausente := amostra("nr_descendants 0\n", true)
	invalido := amostra("nr_descendants 0\nnr_dying_descendants x\n", true)
	for _, caso := range []struct {
		nome                 string
		primeira, segunda    amostraDrenagemContatoQA
		compativel, positivo bool
	}{
		{"positivo_so_na_primeira", positivo, zero, true, true},
		{"positivo_so_na_segunda", zero, positivo, true, true},
		{"sem_positivo", zero, zero, true, false},
		{"ramo_alheio", zero, alheio, false, false},
		{"leituras_sem_valor", invalido, ausente, false, false},
		{"positivo_na_primeira_nao_sana_segunda", positivo, invalido, false, true},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			compativel, positivo := resumirDrenagemRetidaContatoQA([]amostraDrenagemContatoQA{caso.primeira}, []amostraDrenagemContatoQA{caso.segunda})
			if compativel != caso.compativel || positivo != caso.positivo {
				t.Fatalf("compatível=%t, positivo observado=%t; esperado %t, %t", compativel, positivo, caso.compativel, caso.positivo)
			}
		})
	}
}
