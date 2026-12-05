// Exercita o contrato de leitura por HTTP real em um socket Unix descartável.
package observacao_test

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"

	obs "github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observacao"
)

const (
	api     = "/v1.47"
	inicio  = "2026-09-12T09:42:37.123456789Z"
	segredo = "valor-sintetico-nao-publicar"
)

func id(c string) string     { return strings.Repeat(c, 64) }
func imagem(c string) string { return "sha256:" + id(c) }

type objeto = map[string]any

type fixture struct {
	esperado    obs.Esperado
	respostas   map[string]objeto
	lista       []objeto
	interceptar func(http.ResponseWriter, *http.Request) bool
	mu          sync.Mutex
	pedidos     []string
}

func novaFixture() *fixture {
	ref := "registry.example.net/escola/app@" + imagem("9")
	e := obs.Esperado{
		Daemon: "engine-sintetico", Raiz: "/dados-engine-qa", Projeto: "escola-qa",
		RevisaoApp: strings.Repeat("a", 40), ImagemAppID: imagem("4"),
		ReferenciaCandidata: ref, ImagemCandidataID: imagem("5"), RedeBanco: "escola-qa_interna",
		Redes: map[string]string{"escola-qa_interna": id("b"), "escola-qa_borda": id("c")},
		Servicos: map[string]obs.ServicoEsperado{
			"app":   {ID: id("1"), Inicio: inicio, Redes: []string{"escola-qa_interna", "escola-qa_borda"}},
			"db":    {ID: id("2"), Inicio: inicio, Redes: []string{"escola-qa_interna"}},
			"caddy": {ID: id("3"), Inicio: inicio, Redes: []string{"escola-qa_borda"}},
		},
		VolumeBanco: obs.VolumeBanco{Nome: "escola-qa_pgdata", Origem: "/dados-engine-qa/volumes/escola-qa_pgdata/_data", Destino: "/var/lib/postgresql/data"},
	}
	f := &fixture{esperado: e, respostas: map[string]objeto{
		api + "/info":                            {"ID": "engine-sintetico", "DockerRootDir": "/dados-engine-qa", "OSType": "linux"},
		api + "/images/" + ref + "/json":         {"Id": imagem("5"), "RepoDigests": []string{ref}, "Config": objeto{"Volumes": nil}},
		api + "/images/" + imagem("4") + "/json": {"Id": imagem("4"), "Config": objeto{"Volumes": nil}},
	}}
	interna, borda := objeto{}, objeto{}
	f.respostas[api+"/networks/"+id("b")] = objeto{"Name": "escola-qa_interna", "Id": id("b"), "Scope": "local", "Driver": "bridge", "Containers": interna}
	f.respostas[api+"/networks/"+id("c")] = objeto{"Name": "escola-qa_borda", "Id": id("c"), "Scope": "local", "Driver": "bridge", "Containers": borda}
	for _, c := range []struct{ servico, num, img string }{{"app", "1", "4"}, {"db", "2", "6"}, {"caddy", "3", "7"}} {
		s := e.Servicos[c.servico]
		nome := "escola-qa-" + c.servico + "-1"
		rotulos := objeto{"com.docker.compose.project": "escola-qa", "com.docker.compose.service": c.servico, "com.docker.compose.oneoff": "False"}
		f.lista = append(f.lista, objeto{"Id": id(c.num), "Labels": rotulos, "State": "running", "ImageID": imagem(c.img)})
		endpoints := objeto{}
		for _, rede := range s.Redes {
			ip := "172.18.0." + c.num
			membros, endpoint := interna, id(c.num)+"a"
			if rede == "escola-qa_borda" {
				ip, membros, endpoint = "172.19.0."+c.num, borda, id(c.num)+"b"
			}
			endpoint = endpoint[1:]
			mac := "02:42:ac:12:00:0" + c.num
			endpoints[rede] = objeto{"NetworkID": e.Redes[rede], "EndpointID": endpoint, "IPAddress": ip, "IPPrefixLen": 24, "GlobalIPv6Address": "", "MacAddress": mac, "Aliases": []string{nome, c.servico}, "DNSNames": []string{nome, c.servico, id(c.num)[:12]}}
			membros[id(c.num)] = objeto{"Name": nome, "EndpointID": endpoint, "MacAddress": mac, "IPv4Address": ip + "/24", "IPv6Address": ""}
		}
		estado := objeto{"Status": "running", "Running": true, "Paused": false, "Restarting": false, "Dead": false, "StartedAt": inicio}
		config := objeto{"Labels": rotulos}
		montagens := []objeto{}
		if c.servico == "db" {
			montagens = append(montagens, objeto{"Type": "volume", "Name": e.VolumeBanco.Nome, "Source": e.VolumeBanco.Origem, "Destination": e.VolumeBanco.Destino, "Driver": "local", "RW": true})
		}
		if c.servico == "app" {
			estado["Health"] = objeto{"Status": "healthy"}
			config["Env"] = []string{"COMMIT_SHA=" + e.RevisaoApp, "AUTH_SECRET=" + segredo, "MIGRAR_NA_PARTIDA=false", "MIGRACAO_AUTOMATICA=false"}
		}
		f.respostas[api+"/containers/"+id(c.num)+"/json"] = objeto{
			"Id": id(c.num), "Image": imagem(c.img), "Name": "/" + nome, "Config": config, "State": estado, "Mounts": montagens,
			"HostConfig":      objeto{"Privileged": false, "PublishAllPorts": false, "PortBindings": objeto{}, "NetworkMode": s.Redes[0]},
			"NetworkSettings": objeto{"Networks": endpoints, "Ports": objeto{"3000/tcp": nil}},
		}
	}
	return f
}

func servir(t *testing.T, f *fixture) {
	t.Helper()
	// Um nome curto deixa espaço para sun_path, mesmo com TMPDIR longo.
	dir, err := os.MkdirTemp("", "en.")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.RemoveAll(dir); err != nil {
			t.Error(err)
		}
	})
	caminho := filepath.Join(dir, "e.sock")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: caminho, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	if err := os.Chmod(caminho, 0600); err != nil {
		t.Fatal(err)
	}
	st, err := os.Lstat(caminho)
	if err != nil {
		t.Fatal(err)
	}
	s := st.Sys().(*syscall.Stat_t)
	f.esperado.Socket = obs.SocketEsperado{Caminho: caminho, UID: s.Uid, Dispositivo: uint64(s.Dev), Inode: uint64(s.Ino)}
	servidor := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.pedidos = append(f.pedidos, r.Method+" "+r.URL.Path)
		f.mu.Unlock()
		if r.Method != http.MethodGet || r.Host != "engine" || r.ContentLength != 0 {
			t.Error("requisição fora do contrato de leitura")
			http.Error(w, segredo, 400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		// O Engine anuncia seu máximo, não a versão solicitada na rota.
		w.Header().Set("API-Version", "1.52")
		if f.interceptar != nil && f.interceptar(w, r) {
			return
		}
		if r.URL.Path == api+"/containers/json" {
			q := r.URL.Query()
			var filtro map[string][]string
			if len(q) != 2 || q.Get("all") != "1" || json.Unmarshal([]byte(q.Get("filters")), &filtro) != nil ||
				!reflect.DeepEqual(filtro, map[string][]string{"label": {"com.docker.compose.project=escola-qa"}}) {
				t.Error("filtro Compose divergente")
				w.WriteHeader(400)
				return
			}
			_ = json.NewEncoder(w).Encode(f.lista)
			return
		}
		if r.URL.RawQuery != "" {
			t.Error("query inesperada")
			w.WriteHeader(400)
			return
		}
		if resposta, ok := f.respostas[r.URL.Path]; ok {
			_ = json.NewEncoder(w).Encode(resposta)
			return
		}
		t.Error("rota fora do contrato de leitura")
		w.WriteHeader(404)
	})}
	fim := make(chan error, 1)
	go func() { fim <- servidor.Serve(l) }()
	t.Cleanup(func() {
		if err := servidor.Close(); err != nil {
			t.Error(err)
		}
		if err := <-fim; err != http.ErrServerClosed {
			t.Error(err)
		}
	})
}

func (f *fixture) requisicoes() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.pedidos...)
}

func TestObservaPilhaPorSocketUnix(t *testing.T) {
	t.Setenv("DOCKER_HOST", "tcp://example.invalid:2375")
	t.Setenv("DOCKER_CONTEXT", "outro")
	t.Setenv("HTTP_PROXY", "http://example.invalid:3128")
	f := novaFixture()
	servir(t, f)
	r, err := obs.Observar(context.Background(), f.esperado)
	if err != nil {
		t.Fatal(err)
	}
	if r.Daemon != "engine-sintetico" || r.Projeto != "escola-qa" || r.App.ID != id("1") || r.App.Inicio != inicio || r.ImagemAppID != imagem("4") ||
		r.RevisaoApp != strings.Repeat("a", 40) || r.ImagemCandidataID != imagem("5") || r.Preservados["db"].ID != id("2") ||
		r.Preservados["caddy"].Inicio != inicio || r.Redes["escola-qa_interna"] != id("b") || r.IPBanco.String() != "172.18.0.2" || len(r.Preservados) != 2 || len(r.Redes) != 2 {
		t.Fatal("retrato físico divergente")
	}
	p := f.requisicoes()
	var esperado []string
	for rota := range f.respostas {
		esperado = append(esperado, "GET "+rota)
	}
	esperado = append(esperado, "GET "+api+"/containers/json")
	if len(p) != len(esperado) || p[0] != "GET /v1.47/info" || p[1] != "GET /v1.47/containers/json" ||
		!slices.Equal(slices.Sorted(slices.Values(p)), slices.Sorted(slices.Values(esperado))) {
		t.Fatalf("sequência de leitura inesperada: %v", p)
	}
	b, err := json.Marshal(r)
	if err != nil || strings.Contains(string(b), segredo) || strings.Contains(string(b), "AUTH_SECRET") {
		t.Fatal("exposição de ambiente")
	}
}

func TestObservaAppNovoComImagemCandidata(t *testing.T) {
	f := novaFixture()
	s := f.esperado.Servicos["app"]
	s.ID, s.Inicio = "", ""
	f.esperado.Servicos["app"] = s
	f.esperado.ImagemAppID = imagem("5")
	f.lista[0]["ImageID"] = imagem("5")
	f.container("1")["Image"] = imagem("5")
	delete(f.respostas, api+"/images/"+imagem("4")+"/json")
	servir(t, f)
	r, err := obs.Observar(context.Background(), f.esperado)
	if err != nil {
		t.Fatal(err)
	}
	if r.App.ID != id("1") || r.App.Inicio != inicio || r.ImagemAppID != imagem("5") || r.ImagemCandidataID != imagem("5") {
		t.Fatal("a observação não confirmou a instância em execução")
	}
}
