// Exercita a entrada Go com os caminhos reais dos perfis Compose e do journal legado.
package diagnostico

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEstadoControladorCompose(t *testing.T) {
	for _, caso := range []struct {
		nome                string
		versao              int
		adotado             bool
		marcador, Pendencia bool
		codigo              int
		resultado           string
	}{
		{"instalação nova sem o estado simples", 1, false, false, false, 0, "sem_pendencia_no_recorte"},
		{"perfil renovado com estado externo adotado", 2, true, false, false, 0, "sem_pendencia_no_recorte"},
		{"marcador no estado externo adotado", 2, true, true, false, 3, "marcador_presente_ou_ilegivel"},
		{"marcador no estado simples não adotado", 1, false, true, false, 3, "marcador_presente_ou_ilegivel"},
		{"intenção sem desfecho", 2, true, false, true, 3, "conclusao_ausente"},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			d := t.TempDir()
			prefixo, legado := filepath.Join(d, "controlador"), filepath.Join(d, "estado-original")
			dados := filepath.Join(prefixo, "dados")
			estado := filepath.Join(dados, "estado")
			if caso.adotado {
				estado = legado
			}
			journal := filepath.Join(dados, "journal")
			for _, dir := range []string{journal, estado} {
				if err := os.MkdirAll(dir, 0700); err != nil {
					t.Fatal(err)
				}
			}
			perfil := perfilControladorTeste(caso.versao, prefixo, estado, legado)
			gravarTeste(t, prefixo, "perfil.json", perfil)
			if caso.marcador {
				if err := os.MkdirAll(legado, 0700); err != nil {
					t.Fatal(err)
				}
				gravarTeste(t, legado, "atualizacao-manual-pendente.json", `{"privado":"privado-da-fixture"}`)
			}
			if caso.Pendencia {
				const op = "11111111-1111-1111-1111-111111111111"
				gravarTeste(t, journal, op+"/intencao.json", `{"versao":1,"alvo":"`+alvoTeste+`","operacao":"`+op+`","acao":"restaurar"}`)
			}
			antes, err := os.Stat(journal)
			if err != nil {
				t.Fatal(err)
			}
			resultado, c := EstadoControlador(prefixo, alvoTeste)
			s := jsonTeste(t, resultado)
			if c != caso.codigo || !strings.Contains(s, caso.resultado) || !strings.Contains(s, `"autoriza_mutacao":false`) || strings.Contains(s, d) || strings.Contains(s, "privado-da-fixture") {
				t.Fatalf("estado esperado %d/%s, recebido %d %s", caso.codigo, caso.resultado, c, s)
			}
			depois, err := os.Stat(journal)
			if err != nil || !os.SameFile(antes, depois) || !depois.ModTime().Equal(antes.ModTime()) {
				t.Fatal("O diagnóstico alterou o diretório do journal.")
			}
			if b, err := os.ReadFile(filepath.Join(prefixo, "perfil.json")); err != nil || string(b) != perfil {
				t.Fatal("O diagnóstico alterou o perfil.")
			}
			if _, err := os.Stat(filepath.Join(dados, "locks")); !os.IsNotExist(err) {
				t.Fatal("O diagnóstico criou ou exigiu a raiz da trava.")
			}
		})
	}
}

func TestEstadoControladorRecusaAlvoEEstadoDivergentes(t *testing.T) {
	d := t.TempDir()
	prefixo := filepath.Join(d, "controlador")
	estado := filepath.Join(prefixo, "dados", "estado")
	legado := filepath.Join(d, "legado")
	for _, dir := range []string{estado, filepath.Join(prefixo, "dados", "journal")} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	gravarTeste(t, prefixo, "perfil.json", perfilControladorTeste(1, prefixo, estado, legado))
	resultado, c := EstadoControlador(prefixo, strings.Repeat("e", 64))
	s := jsonTeste(t, resultado)
	if c != 2 || !strings.Contains(s, `"resultado":"entrada_invalida"`) {
		t.Fatalf("alvo divergente: %d %s", c, s)
	}
	if err := os.Symlink(estado, legado); err != nil {
		t.Fatal(err)
	}
	resultado, c = EstadoControlador(prefixo, alvoTeste)
	s = jsonTeste(t, resultado)
	if c != 3 || !strings.Contains(s, "estado_legado_nao_verificado") {
		t.Fatalf("estado legado em link: %d %s", c, s)
	}
}

func perfilControladorTeste(versao int, prefixo, estado, legado string) string {
	p, _ := json.Marshal(map[string]any{
		"versao": versao, "tipo": "compose-host", "prefixo": prefixo,
		"dados": filepath.Join(prefixo, "dados"), "alvo": alvoTeste,
		"estado": estado, "estadoLegado": legado,
	})
	return string(p)
}
