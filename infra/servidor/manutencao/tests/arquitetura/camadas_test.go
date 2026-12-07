// Verifica as regras de dependência e de nomes do módulo de manutenção.
package arquitetura

import (
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const modulo = "github.com/eemtijca/frequenciapp/infra/servidor/manutencao"

var fachadasPorComando = map[string][]string{
	modulo + "/cmd/frequenciapp-agenda":                {modulo + "/internal/httpcliente"},
	modulo + "/cmd/frequenciapp-manutencao":            {modulo + "/internal/diagnostico"},
	modulo + "/cmd/frequenciapp-manutencao-lab":        {modulo + "/internal/manutencao"},
	modulo + "/cmd/frequenciapp-custodiar-catalogo":    {modulo + "/internal/catalogo", modulo + "/internal/sdnotify"},
	modulo + "/cmd/frequenciapp-lancador-backup":       {modulo + "/internal/lancador", modulo + "/internal/sdnotify"},
	modulo + "/cmd/frequenciapp-guardiao-trava":        {modulo + "/internal/guardiao", modulo + "/internal/sdnotify"},
	modulo + "/cmd/frequenciapp-manutencao-backup":     {modulo + "/internal/lancador"},
	modulo + "/cmd/frequenciapp-manutencao-supervisor": {modulo + "/internal/lancador"},
	modulo + "/cmd/frequenciapp-provar-geracao":        {modulo + "/internal/geracoes"},
	modulo + "/cmd/frequenciapp-verificar-catalogo":    {modulo + "/internal/catalogo"},
	modulo + "/cmd/frequenciapp-notificar-falha":       {modulo + "/internal/httpcliente"},
}

// transicoesPermitidas fixa, por caminho exato, as exceções temporárias com
// justificativa. Qualquer outro caminho de transição é recusado.
var transicoesPermitidas = map[string]string{}

var nomesReservados = map[string]bool{
	"util": true, "common": true, "misc": true, "api": true, "types": true,
}

// excecoesNome registra nomes fora da política com a justificativa da exceção.
var excecoesNome = map[string]string{}

type pacote struct {
	ImportPath string
	Nome       string
	Imports    []string
}

func TestDependenciasPermitidas(t *testing.T) {
	for _, caso := range []struct {
		nome string
		tags []string
	}{
		{"padrao", nil},
		{"integration", []string{"-tags=integration"}},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			pacotes := listarPacotes(t, caso.tags...)
			if erros := conferir(pacotes, fachadasPorComando, transicoesPermitidas, excecoesNome); len(erros) != 0 {
				t.Fatalf("regras de arquitetura violadas:\n%s", strings.Join(erros, "\n"))
			}
		})
	}
}

func TestRegrasDeNomesEImportsComDadosSinteticos(t *testing.T) {
	for _, caso := range []struct {
		nome    string
		querErr bool
	}{
		{"lote", false},
		{"recuperacao", false},
		{"Lote", true},
		{"meu_pacote", true},
		{"pacotemuitolongo", true},
		{"util", true},
	} {
		t.Run("nome_"+caso.nome, func(t *testing.T) {
			erros := conferir([]pacote{{ImportPath: modulo + "/internal/" + caso.nome, Nome: caso.nome}},
				fachadasPorComando, nil, nil)
			if (len(erros) != 0) != caso.querErr {
				t.Fatalf("nome %q: erros = %v", caso.nome, erros)
			}
		})
	}
	t.Run("excecao_de_nome_documentada", func(t *testing.T) {
		erros := conferir([]pacote{{ImportPath: modulo + "/internal/pacote_longo", Nome: "pacote_longo"}},
			fachadasPorComando, nil, map[string]string{"pacote_longo": "nome histórico do ensaio"})
		if len(erros) != 0 {
			t.Fatalf("exceção documentada recusada: %v", erros)
		}
	})
	t.Run("comando_fora_da_fachada", func(t *testing.T) {
		erros := conferir([]pacote{{ImportPath: modulo + "/cmd/exemplo", Nome: "main",
			Imports: []string{modulo + "/internal/lote"}}}, fachadasPorComando, nil, nil)
		if len(erros) != 1 || !strings.Contains(erros[0], "fora da lista de fachadas") {
			t.Fatalf("import de comando não recusado: %v", erros)
		}
	})
	t.Run("transicao_exata_fora_da_allowlist", func(t *testing.T) {
		erros := conferir([]pacote{{ImportPath: modulo + "/internal/lote", Nome: "lote",
			Imports: []string{modulo + "/internal/ponte"}}}, fachadasPorComando, nil, nil)
		if len(erros) != 1 || !strings.Contains(erros[0], "caminho de transição") {
			t.Fatalf("caminho de transição não recusado: %v", erros)
		}
	})
	t.Run("transicao_exata_na_allowlist", func(t *testing.T) {
		erros := conferir([]pacote{{ImportPath: modulo + "/internal/lote", Nome: "lote",
			Imports: []string{modulo + "/internal/ponte"}}}, fachadasPorComando,
			map[string]string{modulo + "/internal/ponte": "ponte temporária do R2c"}, nil)
		if len(erros) != 0 {
			t.Fatalf("exceção exata recusada: %v", erros)
		}
	})
	t.Run("segmento_parecido_nao_e_transicao", func(t *testing.T) {
		erros := conferir([]pacote{{ImportPath: modulo + "/internal/lote", Nome: "lote",
			Imports: []string{modulo + "/internal/ponteiro"}}}, fachadasPorComando, nil, nil)
		if len(erros) != 0 {
			t.Fatalf("segmento parecido recusado: %v", erros)
		}
	})
}

func listarPacotes(t *testing.T, tags ...string) []pacote {
	t.Helper()
	raiz, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	args := append([]string{"list"}, tags...)
	args = append(args, "-f", `{{.ImportPath}}|{{.Name}}|{{join .Imports " "}}`, "./...")
	comando := exec.Command("go", args...)
	comando.Dir = raiz
	saida, err := comando.Output()
	if err != nil {
		t.Fatal(err)
	}
	var pacotes []pacote
	for _, linha := range strings.Split(strings.TrimSpace(string(saida)), "\n") {
		partes := strings.SplitN(linha, "|", 3)
		if len(partes) != 3 {
			t.Fatalf("linha inesperada do go list: %q", linha)
		}
		pacotes = append(pacotes, pacote{ImportPath: partes[0], Nome: partes[1], Imports: strings.Fields(partes[2])})
	}
	return pacotes
}

func conferir(pacotes []pacote, fachadas map[string][]string, transicoes map[string]string, excecoes map[string]string) []string {
	var erros []string
	for _, p := range pacotes {
		if motivo := nomeInvalido(p.Nome, excecoes); motivo != "" {
			erros = append(erros, fmt.Sprintf("%s: %s", p.ImportPath, motivo))
		}
		for _, importado := range p.Imports {
			if !strings.HasPrefix(importado, modulo+"/") {
				continue
			}
			if strings.HasPrefix(p.ImportPath, modulo+"/internal/") && strings.HasPrefix(importado, modulo+"/cmd/") {
				erros = append(erros, fmt.Sprintf("%s importa comando %s", p.ImportPath, importado))
			}
			if strings.HasPrefix(p.ImportPath, modulo+"/cmd/") && !fachadaPermitida(fachadas, p.ImportPath, importado) {
				erros = append(erros, fmt.Sprintf("%s importa %s fora da lista de fachadas", p.ImportPath, importado))
			}
			if caminhoTransicao(importado) {
				if motivo, ok := transicoes[importado]; !ok || strings.TrimSpace(motivo) == "" {
					erros = append(erros, fmt.Sprintf("%s importa caminho de transição fora da allowlist: %s", p.ImportPath, importado))
				}
			}
		}
	}
	return erros
}

func nomeInvalido(nome string, excecoes map[string]string) string {
	if nome == "main" {
		return ""
	}
	if motivo, ok := excecoes[nome]; ok && strings.TrimSpace(motivo) != "" {
		return ""
	}
	switch {
	case nome != strings.ToLower(nome):
		return fmt.Sprintf("nome de pacote %q não está em minúsculas", nome)
	case strings.Contains(nome, "_"):
		return fmt.Sprintf("nome de pacote %q contém underscore", nome)
	case len(nome) > 12:
		return fmt.Sprintf("nome de pacote %q excede 12 caracteres", nome)
	case nomesReservados[nome]:
		return fmt.Sprintf("nome de pacote %q é reservado pela política", nome)
	}
	return ""
}

func fachadaPermitida(fachadas map[string][]string, pacote, importado string) bool {
	for _, permitido := range fachadas[pacote] {
		if importado == permitido {
			return true
		}
	}
	return false
}

func caminhoTransicao(importado string) bool {
	partes := strings.Split(importado, "/")
	for _, parte := range partes {
		if parte == "legado" || parte == "ponte" {
			return true
		}
	}
	return false
}
