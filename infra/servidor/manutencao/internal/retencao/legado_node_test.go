// Compara o plano de Go com o oráculo legado e mede a preservação dos arquivos sintéticos.
package retencao

import (
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestPlanejarLegadoParidadeNode(t *testing.T) {
	node := os.Getenv("FA_TESTE_RETENCAO_NODE")
	if node == "" {
		t.Skip("O oráculo legado exige Node indicado explicitamente.")
	}
	if !filepath.IsAbs(node) {
		t.Fatal("O caminho do Node deve ser absoluto.")
	}
	modulo, err := filepath.Abs("../../../../../scripts/servidor/recibos.mjs")
	if err != nil {
		t.Fatal(err)
	}
	local, ref, produtor := t.TempDir(), t.TempDir(), t.TempDir()
	p := montarPoliticaLegada()
	nodeQA := func(t *testing.T, acao string, p Politica) string {
		t.Helper()
		cmd := exec.CommandContext(t.Context(), node, "testdata/paridade-legado.mjs", acao, modulo, local, ref, fmt.Sprint(p.Agora.UnixMilli()), produtor)
		cmd.Env = []string{"LANG=C.UTF-8", "TZ=UTC", "SERVIDOR_ALVO_CHAVE=" + p.Escopo.Alvo,
			"BACKUP_BANCO_VERIFICADO=" + p.Escopo.Banco, "DATABASE_SCHEMA=" + p.Escopo.Schema, "BACKUP_REMOTO=" + p.Escopo.Destino,
			fmt.Sprintf("BACKUP_RETER_MINIMO=%d", *p.Minimo), fmt.Sprintf("BACKUP_RETER_DIAS=%d", *p.Dias)}
		b, err := cmd.Output()
		if err != nil {
			t.Fatalf("Oráculo Node (%s): %v", acao, err)
		}
		return string(b)
	}
	nodeQA(t, "preparar", p)
	c, o, e := lerEntradasDaFixture(t, p, local, ref)
	antesLocal, antesRef := retratoPlanoQA(t, local), retratoPlanoQA(t, ref)
	defer func() {
		if !mesmoRetratoQA(antesLocal, retratoPlanoQA(t, local)) || !mesmoRetratoQA(antesRef, retratoPlanoQA(t, ref)) {
			t.Error("O plano alterou nomes, bytes, inodes, permissões ou mtime da fixture.")
		}
	}()

	segundo := "frequenciapp-20260115T000000Z-00000000"
	for _, caso := range []struct {
		nome         string
		minimo, dias int
		delta        time.Duration
		bases        []string
	}{
		{"piso e empate", 1, 28, 0, []string{legadoEmpate, segundo}},
		{"piso zero", 0, 28, 0, []string{legadoEmpate, segundo}},
		{"dias zero", 1, 0, 0, nil},
		{"piso inclui os confirmados", 5, 28, 0, nil},
		{"ainda no limite de milissegundo", 1, 28, time.Nanosecond, []string{legadoEmpate, segundo}},
		{"um milissegundo após o limite", 0, 28, time.Millisecond, []string{legadoEmpate, segundo}},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			politica := p
			politica.Minimo, politica.Dias = &caso.minimo, &caso.dias
			politica.Agora = politica.Agora.Add(caso.delta)
			plano, err := PlanejarLegado(politica, c, o, e)
			var bases []string
			for _, conjunto := range plano.Candidatos {
				bases = append(bases, conjunto.Base)
			}
			if err != nil || plano.Confirmados != 5 || !slices.Equal(bases, caso.bases) {
				t.Fatalf("Plano inesperado: bases=%v, confirmados=%d, erro=%v", bases, plano.Confirmados, err)
			}
			bruto := nodeQA(t, "planejar", politica)
			oraculo := filtrarProtegidosQA(bruto)
			if obtido := linhasLegado(plano); obtido != oraculo {
				t.Fatalf("Ordem ou membros divergentes:\nGo:\n%s\nNode (após guardas adicionais):\n%s", obtido, oraculo)
			}
			if caso.minimo == 0 && caso.dias == 28 && (!strings.Contains(bruto, legadoPinned+"	") || !strings.Contains(bruto, legadoVigente+"	")) {
				t.Fatal("A fixture não mostrou a diferença deliberada de proteção do legado.")
			}
			entrouMaisRecente := strings.Contains(bruto, legadoCorte+"	")
			if entrouMaisRecente != (caso.delta == time.Millisecond) {
				t.Fatalf("O Node só deve propor o mais recente após o limite: entrou=%t", entrouMaisRecente)
			}
			t.Logf("Node bruto: %d linhas, mais recente sugerido=%t; Go e Node filtrado: %d linhas idênticas.",
				strings.Count(bruto, "\n"), entrouMaisRecente, strings.Count(oraculo, "\n"))
		})
	}
	t.Run("recusa estado indeterminado sobre bytes reais da fixture", func(t *testing.T) {
		e.Pins.Completos = false
		if plano, err := PlanejarLegado(p, c, o, e); err == nil || !reflect.DeepEqual(plano, Plano{}) {
			t.Fatalf("Esperava recusa sem plano parcial: %+v, %v", plano, err)
		}
	})
}

func filtrarProtegidosQA(bruto string) string {
	var linhas strings.Builder
	for linha := range strings.SplitAfterSeq(bruto, "\n") {
		base, _, _ := strings.Cut(linha, "\t")
		if base != legadoPinned && base != legadoVigente && base != legadoCorte {
			linhas.WriteString(linha)
		}
	}
	return linhas.String()
}

func lerEntradasDaFixture(t *testing.T, p Politica, local, referencia string) (Catalogo, Observacao, EstadoLegado) {
	t.Helper()
	c := Catalogo{Completo: true}
	o := Observacao{Completa: true, Escopo: p.Escopo, Copia: Local, Em: p.Agora}
	e := EstadoLegado{Escopo: p.Escopo, SemPendencias: true, Pins: Pins{Completos: true, Bases: []string{legadoPinned}}}
	refs, err := os.ReadDir(referencia)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range refs {
		b, err := os.ReadFile(filepath.Join(referencia, f.Name()))
		if err != nil {
			t.Fatal(err)
		}
		r := Recibo{Nome: f.Name(), Bytes: b, SHA256: hash(b)}
		c.Recibos = append(c.Recibos, r)
		if r.Nome == legadoVigente+".confirmado.json" {
			e.Vigente = Artefato{r.Nome, r.SHA256}
		}
	}
	filhos, err := os.ReadDir(local)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range filhos {
		m := MembroObservado{Nome: f.Name(), Regular: f.Type().IsRegular()}
		if m.Regular {
			b, err := os.ReadFile(filepath.Join(local, f.Name()))
			if err != nil {
				t.Fatal(err)
			}
			m.SHA256 = hash(b)
		}
		o.Membros = append(o.Membros, m)
	}
	return c, o, e
}

type arquivoPlanoQA struct {
	info fs.FileInfo
	sha  string
}

func retratoPlanoQA(t *testing.T, dir string) map[string]arquivoPlanoQA {
	t.Helper()
	retrato := make(map[string]arquivoPlanoQA)
	err := filepath.WalkDir(dir, func(nome string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		a := arquivoPlanoQA{info: info}
		if info.Mode().IsRegular() {
			b, err := os.ReadFile(nome)
			if err != nil {
				return err
			}
			a.sha = hash(b)
		}
		retrato[nome] = a
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return retrato
}

func mesmoRetratoQA(antes, depois map[string]arquivoPlanoQA) bool {
	if len(antes) != len(depois) {
		return false
	}
	for nome, a := range antes {
		b, existe := depois[nome]
		if !existe || !os.SameFile(a.info, b.info) || a.sha != b.sha || a.info.Mode() != b.info.Mode() ||
			a.info.Size() != b.info.Size() || !a.info.ModTime().Equal(b.info.ModTime()) {
			return false
		}
	}
	return true
}
