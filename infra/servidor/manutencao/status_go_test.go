// Exercita o diagnóstico do journal realmente gravado pelo executor Go.
package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
)

func TestStatusGoDistinguePendenciaDoDesfechoReal(t *testing.T) {
	raiz := t.TempDir()
	if err := os.Chmod(raiz, 0700); err != nil {
		t.Fatal(err)
	}
	trava, journal := filepath.Join(raiz, "trava"), filepath.Join(raiz, "journal")
	for _, d := range []string{trava, journal} {
		if err := os.Mkdir(d, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(trava, "operacoes-"+alvoTeste+".lock"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	m, err := execucao.Abrir(execucao.Configuracao{Alvo: alvoTeste, RaizTrava: trava, RaizJournal: journal,
		ConferirLegado: func(context.Context) (string, error) { return alvoTeste, nil }})
	if err != nil {
		t.Fatal(err)
	}
	args := []string{"status-go", "--diretorio", journal, "--alvo", alvoTeste}
	conferir := func(codigo int, campos ...string) {
		t.Helper()
		c, s := rodarTeste(args...)
		if c != codigo {
			t.Fatalf("estado: %d %s", c, s)
		}
		for _, v := range append(campos, `"autoriza_mutacao":false`) {
			if !strings.Contains(s, v) {
				t.Fatalf("não retornou %s em %s", v, s)
			}
		}
	}
	conferir(0, `"resultado":"sem_pendencia_no_recorte"`, `"encerradas_no_recorte":0`)
	p := execucao.Pedido{Acao: execucao.BackupBanco, PlanoSHA256: strings.Repeat("b", 64)}
	var tentativa execucao.Tentativa
	_, err = m.Executar(t.Context(), p, func(_ context.Context, x execucao.Tentativa) error {
		tentativa = x
		return errors.New("fixture sem efeito")
	}, func(context.Context, execucao.Tentativa) (execucao.Evidencia, error) {
		return execucao.Evidencia{}, execucao.ErrIncerta
	})
	if !errors.Is(err, execucao.ErrIncerta) || tentativa.Operacao == "" {
		t.Fatalf("intenção não produzida: %v", err)
	}
	conferir(3, `"resultado":"incerto"`, `"motivo":"conclusao_ausente"`, `"operacao":"`+tentativa.Operacao+`"`)
	_, err = m.Retomar(t.Context(), func(_ context.Context, x execucao.Tentativa) (execucao.Evidencia, error) {
		return execucao.Evidencia{IntencaoSHA256: x.IntencaoSHA256, Desfecho: execucao.SemEfeito, ProvaSHA256: strings.Repeat("c", 64)}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	conferir(0, `"resultado":"sem_pendencia_no_recorte"`, `"encerradas_no_recorte":1`)
	if err := os.WriteFile(filepath.Join(journal, tentativa.Operacao, "desfecho.json"), []byte("{}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	conferir(3, `"resultado":"incerto"`, `"motivo":"journal_go_nao_verificado"`)
}
