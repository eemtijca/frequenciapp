//go:build integration

// Lê os commits sintéticos da fixture de DDL e confirma a política de primeiro pai.
package compose

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

const (
	historicaPrimeiroPaiQA = "20260101000000_base_qa"
	aditivaPrimeiroPaiQA   = "20260102000000_alteracao_qa"
	sqlBasePrimeiroPaiQA   = `CREATE TABLE "series" ("id" text PRIMARY KEY, "nome" text NOT NULL, "ordem" integer NOT NULL);` + "\n"
	sqlNovoPrimeiroPaiQA   = `ALTER TABLE "series" ADD COLUMN "nota_qa" INTEGER;` + "\n"
	sqlForaPrimeiroPaiQA   = `ALTER TABLE "series" DROP COLUMN "ordem";` + "\n"
)

type genealogiaPrimeiroPaiQA struct {
	base, alvo lote.Inventario
	historico  []lote.Registro
	arquivos   []migrador.Arquivo
}

func lerGenealogiaPrimeiroPaiQA(t *testing.T, ctx context.Context, pasta string) genealogiaPrimeiroPaiQA {
	t.Helper()
	git := func(args ...string) []byte { return gitObjetosQA(t, ctx, pasta, args...) }
	ler := func(nome string) (lote.Inventario, string) {
		t.Helper()
		rev := strings.TrimSpace(string(git("rev-parse", "--verify", "refs/heads/"+nome+"^{commit}")))
		if !revisaoGitQA.MatchString(rev) {
			t.Fatal("revisão inválida na genealogia DDL")
		}
		i := lote.Inventario{Revisao: rev}
		cabecalho, _, _ := strings.Cut(string(git("cat-file", "commit", rev)), "\n\n")
		for linha := range strings.SplitSeq(cabecalho, "\n") {
			if pai, ok := strings.CutPrefix(linha, "parent "); ok {
				if i.PrimeiroPai != "" || !revisaoGitQA.MatchString(pai) {
					t.Fatal("a fixture exige commits com no máximo um pai")
				}
				i.PrimeiroPai = pai
			}
		}
		registros := bytes.Split(git("ls-tree", "-rzt", rev, "--", raizMigracoesQA), []byte{0})
		for _, r := range registros[:len(registros)-1] {
			meta, caminho, ok := strings.Cut(string(r), "\t")
			campos := strings.Fields(meta)
			if !ok || len(campos) != 3 || !revisaoGitQA.MatchString(campos[2]) {
				t.Fatal("árvore de migrações inválida")
			}
			e := lote.Entrada{Caminho: caminho, Modo: campos[0]}
			switch {
			case campos[0] == "040000" && campos[1] == "tree":
				if caminho == "prisma" {
					continue
				}
			case campos[0] == "100644" && campos[1] == "blob":
				e.Conteudo = string(git("cat-file", "blob", campos[2]))
			default:
				t.Fatal("tipo ou modo imprevisto na árvore de migrações")
			}
			i.Entradas = append(i.Entradas, e)
		}
		return i, strings.TrimSpace(string(git("rev-parse", "--verify", rev+"^{tree}")))
	}
	base, _ := ler("base")
	alvo, arvore := ler("alvo")
	fora, arvoreFora := ler("fora-do-primeiro-pai")
	destrutivo, _ := ler("fora-da-politica")
	if base.PrimeiroPai != "" || alvo.PrimeiroPai != base.Revisao || fora.PrimeiroPai == "" || fora.PrimeiroPai == base.Revisao ||
		arvoreFora != arvore || fora.Revisao == alvo.Revisao || destrutivo.PrimeiroPai != base.Revisao {
		t.Fatal("genealogia não isola o primeiro pai")
	}
	primeiroPai := strings.TrimSpace(string(git("rev-parse", "--verify", fora.Revisao+"^1^1")))
	if primeiroPai != base.Revisao {
		t.Fatal("o controle não é descendente da mesma base")
	}
	blob := func(i lote.Inventario, nome string) (string, bool) {
		for _, e := range i.Entradas {
			if e.Caminho == raizMigracoesQA+"/"+nome+"/migration.sql" {
				return e.Conteudo, true
			}
		}
		return "", false
	}
	anterior, temBase := blob(base, historicaPrimeiroPaiQA)
	novo, temNovo := blob(alvo, aditivaPrimeiroPaiQA)
	foraPolitica, temFora := blob(destrutivo, aditivaPrimeiroPaiQA)
	if !temBase || !temNovo || !temFora || anterior != sqlBasePrimeiroPaiQA || novo != sqlNovoPrimeiroPaiQA || foraPolitica != sqlForaPrimeiroPaiQA {
		t.Fatal("bytes das migrações de teste divergentes")
	}
	h := []lote.Registro{{Nome: historicaPrimeiroPaiQA, SHA256: shaQA([]byte(anterior)), Completa: true}}
	a := []migrador.Arquivo{{Nome: historicaPrimeiroPaiQA, SQL: anterior}, {Nome: aditivaPrimeiroPaiQA, SQL: novo}}
	d := lote.Classificar(base, alvo, h)
	if d.Classe != lote.RequerEnsaio || len(d.Anteriores) != 1 || len(d.Novas) != 1 || d.Novas[0].Nome != aditivaPrimeiroPaiQA || d.Novas[0].SHA256 != shaQA([]byte(novo)) {
		t.Fatal("lote aditivo não foi identificado a partir dos objetos")
	}
	if d := lote.Classificar(base, fora, h); d.Classe != lote.ForaDaPolitica || d.Motivo != "primeiro_pai_divergente" || !slices.Equal(alvo.Entradas, fora.Entradas) {
		t.Fatal("mesma árvore com primeiro pai diferente não foi recusada")
	}
	if d := lote.Classificar(base, destrutivo, h); d.Classe != lote.RequerEnsaio || len(d.Novas) != 1 || d.Novas[0].SHA256 != shaQA([]byte(foraPolitica)) {
		t.Fatal("controle destrutivo não isolou o léxico do DDL")
	}
	return genealogiaPrimeiroPaiQA{base: base, alvo: alvo, historico: h, arquivos: a}
}

func TestGenealogiaDDLPrimeiroPai(t *testing.T) {
	pasta := os.Getenv("FA_QA_PRIMEIRO_PAI")
	if pasta == "" {
		t.Skip("exige a genealogia preparada, sem Engine")
	}
	g := lerGenealogiaPrimeiroPaiQA(t, t.Context(), filepath.Join(pasta, "primeiro-pai.git"))
	for _, rev := range []string{g.base.Revisao, g.alvo.Revisao} {
		if st, err := os.Lstat(filepath.Join(pasta, "app-"+rev)); err != nil || !st.Mode().IsRegular() || st.Mode().Perm()&0100 == 0 {
			t.Fatal("binário do app da revisão ausente")
		}
	}
	t.Logf("base=%s alvo=%s primeiro_pai=%s ddl_sha256=%s", g.base.Revisao, g.alvo.Revisao, g.alvo.PrimeiroPai, shaQA([]byte(g.arquivos[1].SQL)))
}
