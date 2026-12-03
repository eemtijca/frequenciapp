//go:build integration

// Lê a genealogia e os blobs de migração diretamente dos objetos Git da fixture.
package compose

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
)

const (
	raizMigracoesQA = "prisma/migrations"
	quantidadeSQLQA = 57
)

var revisaoGitQA = regexp.MustCompile(`^[0-9a-f]{40}$`)

type genealogiaQA struct {
	inventarios [3]lote.Inventario
	historico   []lote.Registro
}

func gitObjetosQA(t *testing.T, ctx context.Context, pasta string, args ...string) []byte {
	t.Helper()
	// O lançador cria este repositório como o usuário do runner e o monta somente para leitura.
	c := exec.CommandContext(ctx, "/usr/bin/git", append([]string{"-c", "safe.directory=" + pasta, "--git-dir=" + pasta}, args...)...)
	c.Dir = "/"
	c.Env = []string{"PATH=/usr/bin:/bin", "HOME=/nonexistent", "LC_ALL=C", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_NO_REPLACE_OBJECTS=1", "GIT_ALLOW_PROTOCOL="}
	var b bytes.Buffer
	c.Stdout = limiteComMaxQA{&b, 1 << 20}
	if c.Run() != nil {
		t.Fatal("objetos Git da genealogia indisponíveis")
	}
	return b.Bytes()
}

func lerGenealogiaQA(t *testing.T, ctx context.Context, pasta string) genealogiaQA {
	t.Helper()
	git := func(args ...string) string {
		return strings.TrimSuffix(string(gitObjetosQA(t, ctx, pasta, args...)), "\n")
	}
	var g genealogiaQA
	revisoes := strings.Fields(git("rev-parse", "refs/heads/base^{commit}", "refs/heads/ensaio^1", "refs/heads/ensaio^{commit}"))
	if len(revisoes) != len(g.inventarios) {
		t.Fatal("a genealogia não tem três revisões")
	}
	var arvore string
	for n, rev := range revisoes {
		if !revisaoGitQA.MatchString(rev) {
			t.Fatal("revisão Git inválida")
		}
		i := &g.inventarios[n]
		i.Revisao = rev
		diretorio := git("rev-parse", "--verify", rev+":"+raizMigracoesQA)
		if n == 0 {
			arvore = diretorio
			continue
		}
		cabecalho, _, _ := strings.Cut(git("cat-file", "commit", rev), "\n\n")
		var pais []string
		for _, linha := range strings.Split(cabecalho, "\n") {
			if p, ok := strings.CutPrefix(linha, "parent "); ok {
				pais = append(pais, p)
			}
		}
		if len(pais) != 1 || pais[0] != revisoes[n-1] || rev == pais[0] || diretorio != arvore {
			t.Fatal("primeiro pai ou árvore de migrações divergente")
		}
		i.PrimeiroPai = pais[0]
	}
	var entradas []lote.Entrada
	for _, registro := range bytes.Split(gitObjetosQA(t, ctx, pasta, "ls-tree", "-rzt", revisoes[0], "--", raizMigracoesQA), []byte{0}) {
		if len(registro) == 0 {
			continue
		}
		metadados, caminho, ok := strings.Cut(string(registro), "	")
		campos := strings.Fields(metadados)
		if !ok || len(campos) != 3 || !revisaoGitQA.MatchString(campos[2]) {
			t.Fatal("entrada da árvore Git inválida")
		}
		if caminho == "prisma" && campos[0] == "040000" && campos[1] == "tree" {
			continue // ls-tree -t inclui o ancestral do pathspec.
		}
		e := lote.Entrada{Caminho: caminho, Modo: campos[0]}
		switch campos[1] {
		case "tree":
		case "blob":
			e.Conteudo = string(gitObjetosQA(t, ctx, pasta, "cat-file", "blob", campos[2]))
		default:
			t.Fatal("tipo inesperado na árvore de migrações")
		}
		entradas = append(entradas, e)
	}
	for n := range g.inventarios {
		g.inventarios[n].Entradas = entradas // A árvore Git é idêntica nos três commits.
	}
	base, alvo := g.inventarios[0], g.inventarios[1]
	d := lote.Classificar(base, alvo, nil)
	if d.Classe != lote.HistoricoDesconhecido || len(d.Anteriores) != quantidadeSQLQA || len(d.Novas) != 0 {
		t.Fatalf("esperados %d SQLs históricos e nenhuma migração nova; classe %s, anteriores %d, novas %d", quantidadeSQLQA, d.Classe, len(d.Anteriores), len(d.Novas))
	}
	for _, m := range d.Anteriores {
		g.historico = append(g.historico, lote.Registro{Nome: m.Nome, SHA256: m.SHA256, Completa: true})
	}
	for n := 1; n < len(g.inventarios); n++ {
		if lote.Classificar(g.inventarios[n-1], g.inventarios[n], g.historico).Classe != lote.SemMigracoesNovas {
			t.Fatal("salto incompatível com o histórico da base")
		}
	}
	return g
}

func TestGenealogiaGitDaTrocaSucessiva(t *testing.T) {
	repo := os.Getenv("FA_QA_GIT_REPO")
	if repo == "" {
		t.Skip("exige checkout Git de referência, sem Engine")
	}
	dir := t.TempDir()
	if os.Chmod(dir, 0700) != nil {
		t.Fatal("diretório do preflight não é privado")
	}
	c := exec.CommandContext(t.Context(), "/usr/bin/bash", filepath.Join(repo, "tests/servidor/manutencao-go/projetar-genealogia.sh"), repo, dir)
	c.Env = []string{"PATH=/usr/bin:/bin"}
	b, err := c.Output()
	if err != nil {
		t.Fatal("projeção Git descartável não produzida:", err)
	}
	g := lerGenealogiaQA(t, t.Context(), filepath.Join(dir, "genealogia.git"))
	if strings.TrimSpace(string(b)) != g.inventarios[0].Revisao+" "+g.inventarios[1].Revisao+" "+g.inventarios[2].Revisao {
		t.Fatal("as revisões do lançador divergem dos objetos")
	}
	t.Logf("base %s, filhos %s e %s; %d migrações preservadas", g.inventarios[0].Revisao, g.inventarios[1].Revisao, g.inventarios[2].Revisao, len(g.historico))
}
