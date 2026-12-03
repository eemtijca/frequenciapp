// Verifica recusas fechadas pelo mesmo transporte Unix do cenário válido.
package observacao_test

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	obs "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
)

func (f *fixture) container(num string) objeto {
	return f.respostas[api+"/containers/"+id(num)+"/json"]
}
func (f *fixture) rede(num string) objeto { return f.respostas[api+"/networks/"+id(num)] }

func exigirRecusa(t *testing.T, ctx context.Context, f *fixture, motivo string) {
	t.Helper()
	r, err := obs.Observar(ctx, f.esperado)
	if err == nil || !reflect.DeepEqual(r, obs.Retrato{}) {
		t.Fatal("recusa retornou um retrato utilizável")
	}
	if strings.Contains(err.Error(), segredo) || !strings.Contains(err.Error(), motivo) {
		t.Fatal("erro fora da categoria esperada ou com dados brutos")
	}
}

func TestRecusaPilhaDivergente(t *testing.T) {
	for _, caso := range []struct {
		nome, motivo string
		alterar      func(*fixture)
	}{
		{"daemon", "daemon", func(f *fixture) { f.respostas[api+"/info"]["ID"] = "outro-engine" }},
		{"raiz do daemon", "daemon", func(f *fixture) { f.respostas[api+"/info"]["DockerRootDir"] = "/outra-raiz" }},
		{"app duplicado mesmo com outro parado", "inventário", func(f *fixture) {
			f.lista = append(f.lista, objeto{"Id": id("0"), "Labels": f.lista[0]["Labels"], "State": "exited", "ImageID": imagem("4")})
		}},
		{"serviço duplicado com cardinalidade igual", "inventário", func(f *fixture) { f.lista[2]["Labels"] = f.lista[0]["Labels"] }},
		{"serviço ausente", "inventário", func(f *fixture) { f.lista = f.lista[:2] }},
		{"id parcial", "inventário", func(f *fixture) { f.lista[0]["Id"] = id("1")[:12] }},
		{"id divergente no inspect", "inventário", func(f *fixture) { f.container("1")["Id"] = id("0") }},
		{"projeto divergente no inspect", "inventário", func(f *fixture) {
			f.container("2")["Config"].(objeto)["Labels"] = objeto{"com.docker.compose.project": "outro", "com.docker.compose.service": "db", "com.docker.compose.oneoff": "False"}
		}},
		{"reinício com o mesmo id", "inventário", func(f *fixture) { f.container("2")["State"].(objeto)["StartedAt"] = "2026-09-12T10:42:37Z" }},
		{"paused ausente", "inventário", func(f *fixture) { delete(f.container("1")["State"].(objeto), "Paused") }},
		{"app não saudável", "configuração física do app", func(f *fixture) { f.container("1")["State"].(objeto)["Health"] = objeto{"Status": "unhealthy"} }},
		{"ambiente duplicado", "configuração física do app", func(f *fixture) {
			c := f.container("1")["Config"].(objeto)
			c["Env"] = append(c["Env"].([]string), "AUTH_SECRET="+segredo)
		}},
		{"nova migração na partida", "configuração física do app", func(f *fixture) {
			c := f.container("1")["Config"].(objeto)
			c["Env"].([]string)[2] = "MIGRAR_NA_PARTIDA=true"
		}},
		{"publicação no app", "configuração física do app", func(f *fixture) {
			f.container("1")["HostConfig"].(objeto)["PortBindings"] = objeto{"3000/tcp": []objeto{{"HostIp": "0.0.0.0", "HostPort": "3000"}}}
		}},
		{"publicação efetiva no banco", "serviço db", func(f *fixture) {
			f.container("2")["NetworkSettings"].(objeto)["Ports"] = objeto{"5432/tcp": []objeto{{"HostIp": "127.0.0.1", "HostPort": "5432"}}}
		}},
		{"montagem do app", "configuração física do app", func(f *fixture) {
			f.container("1")["Mounts"] = []objeto{{"Type": "bind", "Source": "/tmp/perfil", "Destination": "/run/perfil", "RW": false}}
		}},
		{"volume do banco", "serviço db", func(f *fixture) { f.container("2")["Mounts"].([]objeto)[0]["Name"] = "outro_volume" }},
		{"destino sobreposto em extra_hosts", "configuração física do app", func(f *fixture) { f.container("1")["HostConfig"].(objeto)["ExtraHosts"] = []string{"db:192.0.2.1"} }},
		{"id de rede divergente", "rede física", func(f *fixture) { f.rede("b")["Id"] = id("d") }},
		{"membro estranho na rede", "rede física", func(f *fixture) { m := f.rede("b")["Containers"].(objeto); m[id("0")] = m[id("1")] }},
		{"ip em inspect da rede não coincide", "rede física", func(f *fixture) {
			f.rede("b")["Containers"].(objeto)[id("2")].(objeto)["IPv4Address"] = "172.18.0.12/24"
		}},
		{"alias de banco em outra rede do app", "rede física", func(f *fixture) {
			f.container("3")["NetworkSettings"].(objeto)["Networks"].(objeto)["escola-qa_borda"].(objeto)["DNSNames"] = []string{"DB."}
		}},
		{"id da imagem candidata divergente", "imagem local", func(f *fixture) {
			f.respostas[api+"/images/"+f.esperado.ReferenciaCandidata+"/json"]["Id"] = imagem("3")
		}},
		{"digest só em outro repositório", "imagem local", func(f *fixture) {
			f.respostas[api+"/images/"+f.esperado.ReferenciaCandidata+"/json"]["RepoDigests"] = []string{"registry.example.net/outra/app@" + imagem("9")}
		}},
		{"volume declarado na candidata", "imagem local", func(f *fixture) {
			f.respostas[api+"/images/"+f.esperado.ReferenciaCandidata+"/json"]["Config"] = objeto{"Volumes": objeto{"/dados": objeto{}}}
		}},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			f := novaFixture()
			caso.alterar(f)
			servir(t, f)
			exigirRecusa(t, context.Background(), f, caso.motivo)
			p := f.requisicoes()
			if caso.motivo == "daemon" && !slices.Equal(p, []string{"GET " + api + "/info"}) {
				t.Fatal("consultou recursos antes de vincular o daemon")
			}
			if caso.motivo == "inventário" && slices.ContainsFunc(p, func(s string) bool { return strings.Contains(s, "/images/") || strings.Contains(s, "/networks/") }) {
				t.Fatal("consultou outros recursos após inventário recusado")
			}
		})
	}
}

func TestRecusaRespostaHTTP(t *testing.T) {
	for _, caso := range []struct {
		nome, motivo string
		responder    func(http.ResponseWriter)
	}{
		{"não segue redirect", "HTTP", func(w http.ResponseWriter) {
			w.Header().Set("Location", "http://example.invalid/fora")
			w.WriteHeader(http.StatusFound)
		}},
		{"falha sem vazar corpo", "HTTP", func(w http.ResponseWriter) { http.Error(w, segredo, http.StatusInternalServerError) }},
		{"versão inferior", "HTTP", func(w http.ResponseWriter) { w.Header().Set("API-Version", "1.46"); w.WriteHeader(200) }},
		{"versão duplicada", "HTTP", func(w http.ResponseWriter) { w.Header().Add("API-Version", "1.47"); w.WriteHeader(200) }},
		{"content type errado", "HTTP", func(w http.ResponseWriter) { w.Header().Set("Content-Type", "text/plain"); w.WriteHeader(200) }},
		{"content type duplicado", "HTTP", func(w http.ResponseWriter) {
			w.Header().Add("Content-Type", "text/plain")
			_, _ = fmt.Fprint(w, `{"ID":"engine-sintetico","DockerRootDir":"/dados-engine-qa","OSType":"linux"}`)
		}},
		{"json incompleto", "JSON", func(w http.ResponseWriter) { _, _ = fmt.Fprint(w, `{"ID":"`+segredo) }},
		{"json concatenado", "JSON", func(w http.ResponseWriter) { _, _ = fmt.Fprint(w, `{}`+`{}`) }},
		{"chave ambígua", "JSON", func(w http.ResponseWriter) {
			_, _ = fmt.Fprint(w, `{"ID":"`+segredo+`","id":"engine-sintetico","DockerRootDir":"/dados-engine-qa","OSType":"linux"}`)
		}},
		{"chave ambígua com case folding Unicode", "JSON", func(w http.ResponseWriter) {
			_, _ = fmt.Fprint(w, `{"ID":"engine-sintetico","DockerRootDir":"/dados-engine-qa","OSType":"windows","O\u017fType":"linux"}`)
		}},
		{"tipo errado", "JSON", func(w http.ResponseWriter) { _, _ = fmt.Fprint(w, `{"ID":true}`) }},
		{"corpo chunked acima do limite", "JSON", func(w http.ResponseWriter) {
			restante := strings.Repeat(" ", (2<<20)+1)
			w.(http.Flusher).Flush()
			_, _ = fmt.Fprint(w, restante)
		}},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			f := novaFixture()
			f.interceptar = func(w http.ResponseWriter, _ *http.Request) bool { caso.responder(w); return true }
			servir(t, f)
			exigirRecusa(t, context.Background(), f, caso.motivo)
			if len(f.requisicoes()) != 1 {
				t.Fatal("resposta recusada foi seguida ou repetida")
			}
		})
	}
}

func TestCancelaCorpoHTTPBloqueado(t *testing.T) {
	f := novaFixture()
	ctx, cancelar := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancelar()
	cobrado := make(chan struct{})
	f.interceptar = func(w http.ResponseWriter, r *http.Request) bool {
		_, _ = fmt.Fprint(w, `{"ID":`)
		w.(http.Flusher).Flush()
		close(cobrado)
		<-r.Context().Done()
		return true
	}
	servir(t, f)
	fim := make(chan struct{})
	go func() {
		defer close(fim)
		select {
		case <-cobrado:
			cancelar()
		case <-ctx.Done():
		}
	}()
	exigirRecusa(t, ctx, f, "Engine")
	select {
	case <-fim:
	case <-time.After(time.Second):
		t.Fatal("o cancelamento não foi acionado durante a leitura")
	}
}

func TestRecusaSocketForaDoPin(t *testing.T) {
	for _, variante := range []string{"inode", "dono", "symlink final", "symlink ancestral", "arquivo regular", "troca de socket"} {
		t.Run(variante, func(t *testing.T) {
			f := novaFixture()
			servir(t, f)
			s := &f.esperado.Socket
			switch variante {
			case "inode":
				s.Inode++
			case "dono":
				s.UID++
			case "symlink final":
				link := s.Caminho + ".link"
				if err := os.Symlink(s.Caminho, link); err != nil {
					t.Fatal(err)
				}
				s.Caminho = link
			case "symlink ancestral":
				pasta := filepath.Dir(s.Caminho)
				link := filepath.Join(pasta, "ancestral")
				if err := os.Symlink(pasta, link); err != nil {
					t.Fatal(err)
				}
				s.Caminho = filepath.Join(link, "e.sock")
			case "arquivo regular":
				if err := os.Remove(s.Caminho); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(s.Caminho, nil, 0600); err != nil {
					t.Fatal(err)
				}
			case "troca de socket":
				if err := os.Rename(s.Caminho, s.Caminho+".original"); err != nil {
					t.Fatal(err)
				}
				l, err := net.ListenUnix("unix", &net.UnixAddr{Name: s.Caminho, Net: "unix"})
				if err != nil {
					t.Fatal(err)
				}
				defer l.Close()
			}
			exigirRecusa(t, context.Background(), f, "socket")
			if len(f.requisicoes()) != 0 {
				t.Fatal("houve HTTP apesar do socket divergente")
			}
		})
	}
}

func TestRecusaTrocaDeSocketDuranteLeitura(t *testing.T) {
	f := novaFixture()
	f.interceptar = func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != api+"/info" {
			return false
		}
		p := f.esperado.Socket.Caminho
		if err := os.Rename(p, p+".anterior"); err != nil {
			t.Error(err)
		}
		l, err := net.ListenUnix("unix", &net.UnixAddr{Name: p, Net: "unix"})
		if err != nil {
			t.Error(err)
			return false
		}
		defer l.Close()
		l.SetUnlinkOnClose(false)
		return false
	}
	servir(t, f)
	exigirRecusa(t, context.Background(), f, "socket")
	if p := f.requisicoes(); !slices.Equal(p, []string{"GET " + api + "/info"}) {
		t.Fatal("houve outra leitura após substituir o socket")
	}
}
