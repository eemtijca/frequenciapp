// Exercita as recusas do ciclo elegível e de seu ensaio sem banco ou transporte.
package ciclomanutencao_test

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/ciclomanutencao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/geracoes"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/rotina"
)

func TestCicloElegivelRecusaDDLAntesDeQualquerEfeito(t *testing.T) {
	raiz := t.TempDir()
	precisa(t, os.Chmod(raiz, 0700))
	precisa(t, os.WriteFile(filepath.Join(raiz, "trava"), nil, 0600))
	pub, chave, err := ed25519.GenerateKey(nil)
	precisa(t, err)
	sondas := 0
	s, err := geracoes.Abrir(raiz, geracoes.Politica{Alvo: alvoSelecao, Contrato: 1, Chave: pub},
		func(context.Context, *geracoes.Manifesto, *geracoes.Manifesto, io.Reader) error {
			sondas++
			return nil
		})
	precisa(t, err)
	t.Cleanup(func() { precisa(t, s.Fechar()) })
	binario := []byte("geração sintética assinada")
	m := geracoes.Manifesto{Formato: 1, Papel: "motor-manutencao", Alvo: alvoSelecao, Contrato: 1, Versao: 1, SHA256: hash(binario)}
	b, err := json.Marshal(m)
	precisa(t, err)
	precisa(t, s.Inicializar(t.Context(), geracoes.Pacote{Manifesto: b, Assinatura: ed25519.Sign(chave, b), Binario: binario}))
	sondas = 0

	journal := filepath.Join(raiz, "journal")
	precisa(t, os.Mkdir(journal, 0700))
	p := ciclomanutencao.PedidoElegivel{Modo: rotina.Agendado, HistoricoAgenda: agenda.Historico{Completo: true}}
	p.Recuperacao.Origem = rotina.Adocao{Alvo: strings.Repeat("a", 64), RaizJournal: journal, Janela: agenda.Politica{FimMinuto: 1440, Tentativas: 1, Intervalo: time.Minute}}
	p.Atualizacao.Transicao = &implantacao.Transicao{}
	r, err := ciclomanutencao.ExecutarElegivel(t.Context(), s, p, ciclomanutencao.AutoridadeElegivel{
		Conferir: func(context.Context, ciclomanutencao.VinculoElegivel) error {
			t.Fatal("DDL alcançou a autoridade operacional")
			return nil
		},
		ObservarRecuperacao: func(context.Context, copia.Banco, string) (string, error) {
			t.Fatal("DDL alcançou a restauração")
			return "", nil
		},
	})
	if err != nil || r.Geracao != m || r.Atualizacao.Estado != implantacao.Deferido || r.Atualizacao.Motivo != "ddl_fora_do_ciclo" || sondas != 1 {
		t.Fatalf("Recusa deve seguir exatamente uma seleção autenticada: %+v, %v; sondas %d", r, err, sondas)
	}
	j, err := execucao.InspecionarRetrato(journal, p.Recuperacao.Origem.Alvo, "")
	if err != nil || j != (execucao.Retrato{}) {
		t.Fatalf("A recusa alterou o journal: %+v, %v", j, err)
	}

	p.Atualizacao.Transicao = nil
	if r, err := ciclomanutencao.ExecutarElegivel(t.Context(), s, p, ciclomanutencao.AutoridadeElegivel{}); !errors.Is(err, rotina.ErrAutoridade) || r.Backup.Conjunto.Base != "" {
		t.Fatal("O ciclo aceitou a falta de autoridade e do observador.")
	}
}

func TestEnsaioElegivelRecusadoNaoDeixaProjecao(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("O runner só admite usuário não privilegiado.")
	}
	scratch := t.TempDir()
	precisa(t, os.Chmod(scratch, 0700))
	sdk := t.TempDir()
	precisa(t, os.Mkdir(filepath.Join(sdk, "bin"), 0700))
	precisa(t, os.WriteFile(filepath.Join(sdk, "bin", "go"), []byte("#!/bin/bash\nexit 99\n"), 0700))
	root := filepath.Join(scratch, "root-incompleto")
	for _, pasta := range []string{"runtime", "usr/lib/postgresql/17/bin", "usr/bin"} {
		precisa(t, os.MkdirAll(filepath.Join(root, pasta), 0700))
	}
	original := "ciclo-elegivel-fonte.preservada"
	precisa(t, os.Mkdir(filepath.Join(scratch, original), 0700))
	cmd := exec.CommandContext(t.Context(), "/bin/bash", "ensaiar-elegivel.sh", sdk, root, scratch)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C"}
	var falha *exec.ExitError
	if b, err := cmd.CombinedOutput(); !errors.As(err, &falha) || falha.ExitCode() != 2 {
		t.Fatalf("Recusa de ferramenta ausente deveria sair com código 2: %v, %s", err, b)
	}
	entradas, err := os.ReadDir(scratch)
	precisa(t, err)
	if len(entradas) != 2 || entradas[0].Name() != original || entradas[1].Name() != "root-incompleto" {
		t.Fatalf("Recusa deixou resíduos ou alterou o scratch preexistente: %v", entradas)
	}
}
