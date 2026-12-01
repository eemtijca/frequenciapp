// Exercita o encadeamento pelas fronteiras do Engine, cliente local e saúde.
package retratoapp

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

const partida = "2026-09-12T09:42:37.123456789Z"

func hexa(c string) string   { return strings.Repeat(c, 64) }
func imagem(c string) string { return "sha256:" + hexa(c) }

type objeto = map[string]any

func socket(t *testing.T, nome string) (*net.UnixListener, observador.SocketEsperado) {
	t.Helper()
	dir, err := os.MkdirTemp("", "obs.")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	p := filepath.Join(dir, nome)
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: p, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	info, err := os.Lstat(p)
	if err != nil {
		t.Fatal(err)
	}
	s := info.Sys().(*syscall.Stat_t)
	return l, observador.SocketEsperado{Caminho: p, UID: s.Uid, Dispositivo: uint64(s.Dev), Inode: s.Ino}
}

func hashObjeto(t *testing.T, m objeto) string {
	t.Helper()
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf("%x", sha256.Sum256(b))
}

func fixture(t *testing.T, caso string) (Esperado, *atomic.Int32, string, string) {
	t.Helper()
	l, s := socket(t, "engine.sock")
	_, b := socket(t, ".s.PGSQL.5432")
	rev := strings.Repeat("a", 40)
	ref := "registry.example.net/escola/app@" + imagem("9")
	cliente := filepath.Join(t.TempDir(), "psql")
	banco := BancoEsperado{Socket: b, Porta: 5432, Nome: "escola", Schema: "public", UsuarioLeitura: "leitor", DiretorioDados: "/pgdata", Cluster: "123456789", BancoOID: "5", SchemaOID: "2200", InicioMicros: "1789209757012345"}
	marca := filepath.Join(filepath.Dir(cliente), "chamado")
	cluster := banco.Cluster
	if caso == "cluster" {
		cluster = "123456780"
	}
	historico := `[{"Nome":"20260912000000_teste","SHA256":"` + hexa("f") + `","Completa":true},{"Nome":"20260912000001_teste","SHA256":"` + hexa("e") + `","Completa":false}]`
	if caso == "historico" {
		historico = "null"
	}
	script := `#!/bin/sh
set -eu
[ "$PGREQUIREAUTH" = none ] && [ "$PGPASSFILE" = /dev/null ] && [ "$PGOPTIONS" != "${PGOPTIONS#*default_transaction_read_only=on}" ]
[ "${PGPASSWORD-unset}" = unset ] && [ "${PGSERVICE-unset}" = unset ] && [ "${HTTP_PROXY-unset}" = unset ]
[ "$PGHOST" = /proc/self/fd/3 ]
[ "$PGUSER" = leitor ] && [ "$PGDATABASE" = escola ]
[ -S "$PGHOST/.s.PGSQL.$PGPORT" ]
[ "$PGHOST/.s.PGSQL.$PGPORT" -ef /proc/self/fd/4 ]
[ -f /proc/self/fd/5 ]
[ "$1" = -XwqAt ]
entrada=$(/bin/cat)
case "$entrada" in *'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;'*'FROM ONLY :"schema"._prisma_migrations ORDER BY started_at,id COLLATE "C" LIMIT :limite'*'ROLLBACK;'*) ;; *) exit 2;; esac
: >"` + marca + `"
printf '%s\n' '{"Cluster":"` + cluster + `","Nome":"escola","BancoOID":"5","Schema":"public","SchemaOID":"2200","InicioMicros":"1789209757012345","DiretorioDados":"/pgdata","Porta":5432}' '` + historico + `'
`
	if err := os.WriteFile(cliente, []byte(script), 0500); err != nil {
		t.Fatal(err)
	}
	banco.SHA256Psql = fmt.Sprintf("%x", sha256.Sum256([]byte(script)))
	if caso == "psql" {
		banco.SHA256Psql = hexa("0")
	}
	if caso == "socket" {
		banco.Socket.Inode++
	}
	validos := []string{"COMMIT_SHA=" + rev, "DATABASE_URL=postgresql://app:valor-sintetico@db:5432/escola", "DIRECT_URL=postgresql://app:valor-sintetico@db:5432/escola", "MIGRACAO_AUTOMATICA=false", "MIGRAR_NA_PARTIDA=false"}
	if caso == "url" {
		validos[2] += "?host=outro.example"
	}
	rotulos := func(nome string) objeto {
		return objeto{"com.docker.compose.project": "qa", "com.docker.compose.service": nome, "com.docker.compose.oneoff": "False"}
	}
	host := objeto{"Privileged": false, "PublishAllPorts": false, "PortBindings": objeto{}, "NetworkMode": "qa_interna"}
	cfgApp := objeto{"Labels": rotulos("app"), "Env": validos, "Cmd": []string{"./docker/app/entrypoint.sh"}}
	cfgDB := objeto{"Labels": rotulos("db"), "Env": []string{"PGDATA=/pgdata"}}
	automatico := strings.HasPrefix(caso, "hostname_automatico")
	if automatico {
		cfgApp["Hostname"] = "" // Projeção do modelo independente do próximo ID Docker.
	}
	q := observador.ContratoQualificacao{ConfigApp: hashObjeto(t, cfgApp), HostConfigApp: hashObjeto(t, host), ConfigDB: hashObjeto(t, cfgDB), HostConfigDB: hashObjeto(t, host), ImagemDB: imagem("6"), Banco: banco.Nome, UsuarioApp: "app", Schema: banco.Schema, PortaDB: banco.Porta}
	if automatico {
		q.HostnameAppAutomatico = true
		cfgApp["Hostname"] = "111111111111"
		if caso == "hostname_automatico_divergente" {
			cfgApp["Hostname"] = "222222222222"
		}
		if caso == "hostname_automatico_config_divergente" {
			cfgApp["Cmd"] = []string{"outro"}
		}
	}
	if caso == "config" {
		cfgApp["Cmd"] = []string{"outro"}
	}
	volume := observador.VolumeBanco{Nome: "qa_pgdata", Origem: "/dados/qa/_data", Destino: "/pgdata"}
	e := Esperado{Banco: banco, Engine: observador.Esperado{Socket: s, Daemon: "engine-qa", Raiz: "/dados", Projeto: "qa", RevisaoApp: rev, ImagemAppID: imagem("4"), ReferenciaCandidata: ref, ImagemCandidataID: imagem("5"),
		Redes: map[string]string{"qa_interna": hexa("c")}, RedeBanco: "qa_interna", VolumeBanco: volume, Qualificacao: &q, Servicos: map[string]observador.ServicoEsperado{
			"app": {ID: hexa("1"), Inicio: partida, Redes: []string{"qa_interna"}}, "db": {ID: hexa("2"), Inicio: partida, Redes: []string{"qa_interna"}},
		}}}
	membros := objeto{}
	lista := []objeto{}
	rotas := map[string]any{
		"/info":                            objeto{"ID": "engine-qa", "DockerRootDir": "/dados", "OSType": "linux"},
		"/images/" + ref + "/json":         objeto{"Id": imagem("5"), "RepoDigests": []string{ref}, "Config": objeto{"Volumes": nil}},
		"/images/" + imagem("4") + "/json": objeto{"Id": imagem("4"), "Config": objeto{"Volumes": nil}},
		"/networks/" + hexa("c"):           objeto{"Id": hexa("c"), "Name": "qa_interna", "Scope": "local", "Driver": "bridge", "Containers": membros},
	}
	for _, v := range []struct {
		n, i, im string
		cfg      objeto
	}{{"app", "1", "4", cfgApp}, {"db", "2", "6", cfgDB}} {
		id, nome, ip, mac := hexa(v.i), "qa-"+v.n+"-1", "172.20.0."+v.i, "02:42:ac:00:00:0"+v.i
		estado := objeto{"Status": "running", "Running": true, "Paused": false, "Restarting": false, "Dead": false, "StartedAt": partida}
		montagens := []objeto{}
		if v.n == "app" {
			estado["Health"] = objeto{"Status": "healthy"}
		} else {
			montagens = append(montagens, objeto{"Type": "volume", "Driver": "local", "RW": true, "Name": volume.Nome, "Source": volume.Origem, "Destination": volume.Destino})
		}
		ep := objeto{"NetworkID": hexa("c"), "EndpointID": hexa(v.i)[1:] + "b", "IPAddress": ip, "IPPrefixLen": 24, "MacAddress": mac, "Aliases": []string{v.n, nome}}
		membros[id] = objeto{"Name": nome, "EndpointID": ep["EndpointID"], "MacAddress": mac, "IPv4Address": ip + "/24"}
		lista = append(lista, objeto{"Id": id, "Labels": rotulos(v.n), "State": "running", "ImageID": imagem(v.im)})
		rotas["/containers/"+id+"/json"] = objeto{"Id": id, "Name": "/" + nome, "Image": imagem(v.im), "Config": v.cfg, "HostConfig": host, "State": estado, "Mounts": montagens,
			"NetworkSettings": objeto{"Networks": objeto{"qa_interna": ep}, "Ports": objeto{}}}
	}
	rotas["/containers/json"] = lista
	var passes atomic.Int32
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.Host != "engine" || !strings.HasPrefix(r.URL.Path, "/v1.47/") {
			t.Error("requisição não autorizada")
			w.WriteHeader(400)
			return
		}
		caminho := strings.TrimPrefix(r.URL.Path, "/v1.47")
		if caminho == "/info" && passes.Add(1) > 1 && caso == "deriva" {
			w.WriteHeader(503)
			return
		}
		v, ok := rotas[caminho]
		if !ok {
			t.Error("rota inesperada")
			w.WriteHeader(404)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("API-Version", "1.52")
		_ = json.NewEncoder(w).Encode(v)
	})}
	fim := make(chan error, 1)
	go func() { fim <- srv.Serve(l) }()
	t.Cleanup(func() {
		_ = srv.Close()
		if err := <-fim; err != http.ErrServerClosed {
			t.Error(err)
		}
	})
	return e, &passes, marca, cliente
}

func TestQualificacaoRecusaAntesDaProximaLeitura(t *testing.T) {
	t.Setenv("HTTP_PROXY", "http://example.invalid:3128")
	t.Setenv("PGPASSWORD", "sintetica")
	t.Setenv("PGSERVICE", "outro")
	for _, caso := range []struct {
		nome      string
		erro      error
		pg, saude bool
		fisicas   int32
	}{
		{"positiva", nil, true, true, 2}, {"url", errFisico, false, false, 1}, {"config", errFisico, false, false, 1},
		{"hostname_automatico", nil, true, true, 2}, {"hostname_automatico_divergente", errFisico, false, false, 1},
		{"hostname_automatico_config_divergente", errFisico, false, false, 1},
		{"psql", errPostgres, false, false, 1}, {"socket", errPostgres, false, false, 1}, {"cluster", errPostgres, true, false, 1},
		{"historico", errPostgres, true, false, 1}, {"saude", errSaude, true, true, 1}, {"deriva", errFisico, true, true, 2},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			e, passes, marca, cliente := fixture(t, caso.nome)
			chamou := false
			ler := func(ctx context.Context) (string, []lote.Registro, error) { return e.Banco.lerComCliente(ctx, cliente) }
			r, err := observar(context.Background(), e, ler, func(_ context.Context, ip netip.Addr, revisao string) (string, error) {
				chamou = true
				if ip.String() != "172.20.0.1" || revisao != strings.Repeat("a", 40) || passes.Load() != 1 {
					t.Fatal("observação física não vinculada")
				}
				if _, err := os.Stat(marca); err != nil {
					t.Fatal("saúde alcançada antes do PostgreSQL")
				}
				if caso.nome == "saude" {
					return strings.Repeat("b", 40), nil
				}
				return revisao, nil
			})
			_, acesso := os.Stat(marca)
			if err != caso.erro || chamou != caso.saude || (acesso == nil) != caso.pg || passes.Load() != caso.fisicas {
				t.Fatalf("resultado %v, leitura PG %v, saúde %v, Engine %d", err, acesso == nil, chamou, passes.Load())
			}
			if err != nil {
				if !reflect.DeepEqual(r, Retrato{}) {
					t.Fatal("vazou resultado parcial")
				}
				return
			}
			if r.Fisico.IPBanco.String() != "172.20.0.2" || r.RevisaoSaude != e.Engine.RevisaoApp || !hashValido.MatchString(r.ImpressaoBanco) ||
				len(r.Historico) != 2 || r.Historico[0].SHA256 != hexa("f") || !r.Historico[0].Completa || r.Historico[1].Completa {
				t.Fatal("projeção independente não preservada")
			}
		})
	}
}

func TestSaudeRecusaRespostaAmbigua(t *testing.T) {
	rev := strings.Repeat("a", 40)
	corpo := `{"ok":true,"versao":"1.2.3","commit":"` + rev + `"}`
	for _, c := range []struct {
		status   int
		resposta string
		ok       bool
	}{
		{200, corpo, true}, {302, corpo, false}, {503, corpo, false}, {200, corpo + "{}", false}, {200, corpo[:len(corpo)-1] + `,"ok":false}`, false},
		{200, strings.Replace(corpo, rev, strings.Repeat("b", 40), 1), false}, {200, strings.Repeat(" ", 4097) + corpo, false},
	} {
		r := &http.Response{StatusCode: c.status, Header: http.Header{"Content-Type": {"application/json; charset=utf-8"}}, Body: io.NopCloser(strings.NewReader(c.resposta))}
		s, err := lerSaude(r, rev)
		if (err == nil) != c.ok || (s == rev) != c.ok {
			t.Fatalf("status %d: confirmação incompatível: %v", c.status, err)
		}
	}
}
