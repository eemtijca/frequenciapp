// Exercita o despacho do supervisor e as recusas do carregamento protegido.
package lancador

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func TestSupervisorRecusaFlagsEAmbienteDoOperador(t *testing.T) {
	t.Setenv("FREQUENCIAPP_MANUTENCAO_CONFIG", t.TempDir())
	t.Setenv("FREQUENCIAPP_ROTINA_QA", "1")
	sha := strings.Repeat("b", 64)
	base := "frequenciapp-20261129T040000Z-01234567"
	for _, args := range [][]string{
		{"backup", "manual", "--forcar"}, {"backup", "--config=privado"}, {"status", "privado"},
		{"backup", "manual", "--reter"}, {"retencao", "local"}, {"retencao"}, {"retencao", "legado"},
		{"atualizar"}, {"atualizar", "privado"}, {"atualizar", "manual", "--prova=privado"},
		{"atualizar", "agendado", "--revisao=privado"}, {"atualizar", "manual", "--socket=privado"},
		{"restaurar", "local", "/privado/" + base, sha}, {"restaurar", "local", base, "privado"},
		{"restaurar", "dropbox", base, sha}, {"restaurar", "legado", base, sha, "--destino=privado"},
	} {
		var out bytes.Buffer
		if rc := executar(t.Context(), args, &out, fonte{}, nil); rc != 2 || !strings.Contains(out.String(), "comando_invalido") || strings.Contains(out.String(), "privado") {
			t.Fatalf("Argumentos do operador aceitos ou reproduzidos: %d %s", rc, &out)
		}
	}
}

func TestConfiguracaoInvalidaNaoChegaAosRecursos(t *testing.T) {
	p := novoPerfil()
	original := serializar(t, p)
	for _, caso := range []struct {
		nome    string
		alterar func(*testing.T, string, string)
	}{
		{"chave duplicada", func(t *testing.T, d, n string) { gravar(t, n, []byte(`{"versao":1,`+string(original[1:]))) }},
		{"chave de autoridade", func(t *testing.T, d, n string) { gravar(t, n, []byte(`{"autorizar":true,`+string(original[1:]))) }},
		{"caixa divergente", func(t *testing.T, d, n string) {
			gravar(t, n, bytes.Replace(original, []byte(`"versao"`), []byte(`"Versao"`), 1))
		}},
		{"null", func(t *testing.T, d, n string) {
			gravar(t, n, bytes.Replace(original, []byte(`"pausada":false`), []byte(`"pausada":null`), 1))
		}},
		{"excesso de bytes", func(t *testing.T, d, n string) { gravar(t, n, bytes.Repeat([]byte{' '}, 65537)) }},
		{"arquivo legível por grupo", func(t *testing.T, d, n string) { precisa(t, os.Chmod(n, 0640)) }},
		{"link simbólico", func(t *testing.T, d, n string) {
			precisa(t, os.Rename(n, n+".orig"))
			precisa(t, os.Symlink(n+".orig", n))
		}},
		{"hard link", func(t *testing.T, d, n string) { precisa(t, os.Link(n, n+".link")) }},
		{"FIFO", func(t *testing.T, d, n string) { precisa(t, os.Remove(n)); precisa(t, syscall.Mkfifo(n, 0600)) }},
		{"raiz gravável por grupo", func(t *testing.T, d, n string) { precisa(t, os.Chmod(d, 0720)) }},
		{"raiz simbólica", func(t *testing.T, d, n string) {
			precisa(t, os.Rename(d, d+".orig"))
			precisa(t, os.Symlink(d+".orig", d))
		}},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			d := raizPrivada(t)
			n := filepath.Join(d, "perfil.json")
			gravar(t, n, original)
			f := fonte{d, uint32(os.Geteuid())}
			pins := pinosSinteticos(p, hashBytes(original))
			gravar(t, filepath.Join(d, "pinos.json"), serializar(t, pins))
			if _, err := f.carregar(); err != nil {
				t.Fatal("A referência não passou antes da alteração.", err)
			}
			caso.alterar(t, d, n)
			if i, err := os.Lstat(n); err == nil && i.Mode().IsRegular() {
				b, err := os.ReadFile(n)
				precisa(t, err)
				pins.PerfilSHA256 = hashBytes(b)
				gravar(t, filepath.Join(d, "pinos.json"), serializar(t, pins))
			}
			var out bytes.Buffer
			if rc := executar(t.Context(), []string{"backup", "manual"}, &out, f, nil); rc != 3 || !strings.Contains(out.String(), "configuracao_recusada") {
				t.Fatalf("Configuração não rejeitada: %d %s", rc, &out)
			}
		})
	}
}

func TestPerfilValidoNaoConcedeAutoridade(t *testing.T) {
	d := raizPrivada(t)
	p := novoPerfil()
	b := serializar(t, p)
	gravar(t, filepath.Join(d, "perfil.json"), b)
	gravar(t, filepath.Join(d, "pinos.json"), serializar(t, pinosSinteticos(p, hashBytes(b))))
	for _, cmd := range []string{"backup", "atualizar"} {
		for _, modo := range []string{"manual", "agendado"} {
			var out bytes.Buffer
			if rc := executar(t.Context(), []string{cmd, modo}, &out, fonte{d, uint32(os.Geteuid())}, nil); rc != 3 || formatoJSON(t, out.Bytes()).Resultado != "autoridade_nao_comprovada" {
				t.Fatalf("Esperava recusa de autoridade para %s %s com perfil válido: %d %s", cmd, modo, rc, &out)
			}
		}
	}
}

func pinosSinteticos(p perfil, hash string) pinos {
	pins := pinos{1, hash, make(map[string]pino)}
	for nome, r := range p.recursos() {
		x := pino{Dispositivo: 1, Inode: uint64(len(pins.Recursos) + 1)}
		if r.tipo == executavel {
			x.SHA256 = strings.Repeat("b", 64)
		}
		pins.Recursos[nome] = x
	}
	return pins
}

func precisa(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func raizPrivada(t *testing.T) string {
	t.Helper()
	base := t.TempDir()
	precisa(t, os.Chmod(base, 0700))
	d := filepath.Join(base, "admin")
	precisa(t, os.Mkdir(d, 0700))
	return d
}

func novoPerfil() perfil {
	return perfil{Versao: 1, Alvo: strings.Repeat("a", 64), RaizTrava: "/qa/trava", RaizJournal: "/qa/journal", DiretorioCopia: "/qa/backup",
		InicioMinuto: 0, FimMinuto: 1440, Socket: "/qa/socket", Porta: 55431, Usuario: "ensaio", Banco: "qa", Cluster: "17", Schema: "public",
		DiretorioPostgres: "/usr/lib/postgresql/17/bin", BinarioGPG: "/usr/bin/gpg", ChaveiroGPG: "/qa/chaveiro", DestinatarioGPG: strings.Repeat("A", 40)}
}

func gravar(t *testing.T, nome string, b []byte) { t.Helper(); precisa(t, os.WriteFile(nome, b, 0600)) }

func serializar(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	precisa(t, err)
	return b
}

func formatoJSON(t *testing.T, out []byte) resposta {
	t.Helper()
	var r resposta
	if json.Unmarshal(out, &r) != nil || r.Versao != 1 {
		t.Fatalf("Saída não versionada: %s", fmt.Sprintf("%q", out))
	}
	return r
}
