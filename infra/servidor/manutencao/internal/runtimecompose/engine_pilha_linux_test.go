// Materializa a mesma receita nos dois Engines e confere seus efeitos físicos.
package runtimecompose

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"maps"
	"net"
	"net/http"
	"net/netip"
	"os"
	"reflect"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

type pilhaQA struct {
	engine     *engineQA
	esperado   retratoapp.Esperado
	testemunho []byte
	historico  []lote.Registro
}

func (e *engineQA) executorQA(t *testing.T) *ExecutorLinux {
	t.Helper()
	x, err := NovoExecutorLinux(e.ambiente(t))
	if err != nil {
		t.Fatal("executor concreto indisponível")
	}
	return x
}

func (e *engineQA) importarImagens(t *testing.T, ctx context.Context) ImagensSeladas {
	t.Helper()
	r := registroQA{}
	banco := r.carregarPostgres(t, ferramentasQA+"/postgres")
	imgs := r.empacotarApps(t, camadaQA{})
	imgs.Banco = banco
	e.importarQA(t, ctx, r, imgs.Base, imgs.Alvo, banco)
	return imgs
}

func (r registroQA) empacotarApps(t *testing.T, cliente camadaQA) ImagensSeladas {
	t.Helper()
	empacotar := func(fase string) ImagemSelada {
		return r.empacotarAppQA(t, fase, cliente)
	}
	return ImagensSeladas{Base: empacotar("base"), Alvo: empacotar("alvo")}
}

func (r registroQA) empacotarAppQA(t *testing.T, fase string, cliente camadaQA) ImagemSelada {
	t.Helper()
	bin, err := os.ReadFile(ferramentasQA + "/app-" + fase)
	if err != nil || len(bin) == 0 || len(bin) > 16<<20 {
		t.Fatal("binário sintético indisponível")
	}
	i := r.selar("app", r.empacotar(t, bin, fase, cliente))
	if !i.conferir(true) {
		t.Fatal("cadeia OCI do app divergente")
	}
	return i
}

func (e *engineQA) importarQA(t *testing.T, ctx context.Context, r registroQA, imagens ...ImagemSelada) {
	t.Helper()
	l, err := net.Listen("tcp4", enderecoRegistroQA)
	if err != nil {
		t.Fatal("registro em loopback indisponível")
	}
	s := http.Server{Handler: r, ReadHeaderTimeout: 2 * time.Second, MaxHeaderBytes: 8192}
	go func() { _ = s.Serve(l) }()
	defer s.Close()
	for _, img := range imagens {
		e.puxarImagemQA(t, ctx, img)
		if e.txt(t, ctx, "image", "inspect", "--format", "{{.Id}}", img.Identidade.Referencia) != img.Identidade.ID {
			t.Fatal("ID da imagem importada diverge do config OCI")
		}
	}
}

func modeloAppQA(app, rev, url string) map[string]any {
	env := ambienteAppQA(rev)
	env["DATABASE_URL"], env["DIRECT_URL"] = url, url
	return map[string]any{"image": app, "command": []string{programaAppQA}, "environment": env, "networks": map[string]any{"interna": nil}, "cap_drop": []string{"ALL"}, "security_opt": []string{"no-new-privileges:true"},
		"healthcheck": map[string]any{"test": []string{"CMD", programaAppQA, "sondar"}, "interval": "1s", "timeout": "2s", "retries": 12}}
}

func modeloQA(t *testing.T, app, db, rev, sufixoSocket string) []byte {
	t.Helper()
	return jsonQA(t, map[string]any{"name": projetoQA, "services": map[string]any{
		"app": modeloAppQA(app, rev, urlBancoQA),
		"db": map[string]any{"image": db, "hostname": hostnameDBQA, "command": []string{"postgres", "-c", "unix_socket_directories=/var/run/postgresql," + pgDadosQA + sufixoSocket}, "networks": map[string]any{"interna": nil}, "volumes": []string{"dados:" + pgDadosQA},
			"environment": map[string]string{"POSTGRES_DB": "qa", "POSTGRES_PASSWORD": "senha-qa-descartavel", "PGDATA": pgDadosQA + "/pgdata", "POSTGRES_INITDB_ARGS": "--encoding=UTF8 --auth-local=trust --auth-host=scram-sha-256"},
			"healthcheck": map[string]any{"test": []string{"CMD", "pg_isready", "-h", "127.0.0.1", "-U", "postgres", "-d", "qa"}, "interval": "1s", "timeout": "2s", "retries": 30}}},
		"networks": map[string]any{"interna": map[string]any{"name": redeQA, "external": true}}, "volumes": map[string]any{"dados": map[string]any{"name": volumeQA, "external": true}}})
}

const prepararBancoQA = sqlTabelaQA + `
 INSERT INTO testemunho VALUES ('preservar');
 CREATE TABLE public._prisma_migrations (
   id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, migration_name varchar(255) NOT NULL,
   logs text, started_at timestamptz NOT NULL, finished_at timestamptz,
   rolled_back_at timestamptz, applied_steps_count integer NOT NULL
 );
 CREATE ROLE qa_leitura LOGIN;
 GRANT CONNECT ON DATABASE qa TO qa_leitura;
 GRANT USAGE ON SCHEMA public TO qa_leitura;
 GRANT SELECT ON public._prisma_migrations TO qa_leitura;
 GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO qa_leitura;
 GRANT pg_read_all_settings TO qa_leitura;
`

func (e *engineQA) provisionarQA(t *testing.T, ctx context.Context) (ImagensSeladas, implantacao.Configuracao, pilhaQA) {
	t.Helper()
	imgs := e.importarImagens(t, ctx)
	cfg := e.modelosTrocaQA(t, ctx, imgs, revisaoBaseQA, revisaoAlvoQA)
	historico := []lote.Registro{{Nome: sqlHistoricoQA, SHA256: shaQA([]byte(sqlTabelaQA)), Completa: true}}
	return imgs, cfg, e.subirPilhaQA(t, ctx, imgs, cfg, historico)
}

func (e *engineQA) modelosTrocaQA(t *testing.T, ctx context.Context, imgs ImagensSeladas, base, alvo string) implantacao.Configuracao {
	t.Helper()
	return e.modelosComSocketQA(t, ctx, imgs, base, alvo, "")
}

func (e *engineQA) modelosComSocketQA(t *testing.T, ctx context.Context, imgs ImagensSeladas, base, alvo, sufixoSocket string) implantacao.Configuracao {
	t.Helper()
	banco := imgs.Banco.Identidade.Referencia
	return implantacao.Configuracao{Projeto: projetoQA, Base: base, Alvo: alvo,
		BaseJSON: e.renderizar(t, ctx, modeloQA(t, imgs.Base.Identidade.Referencia, banco, base, sufixoSocket)),
		AlvoJSON: e.renderizar(t, ctx, modeloQA(t, imgs.Alvo.Identidade.Referencia, banco, alvo, sufixoSocket))}
}

func (e *engineQA) subirPilhaQA(t *testing.T, ctx context.Context, imgs ImagensSeladas, cfg implantacao.Configuracao, historico []lote.Registro) pilhaQA {
	t.Helper()
	return e.subirPilhaComSocketQA(t, ctx, imgs, cfg, historico, "")
}

func (e *engineQA) subirPilhaComSocketQA(t *testing.T, ctx context.Context, imgs ImagensSeladas, cfg implantacao.Configuracao, historico []lote.Registro, dirSocket string) pilhaQA {
	t.Helper()
	e.exigirVazio(t, ctx)
	rede := e.txt(t, ctx, "network", "create", "--internal", "--label", "org.frequenciapp.qa=troca", redeQA)
	if !hashValido.MatchString(rede) || e.txt(t, ctx, "volume", "create", "--label", "org.frequenciapp.qa=troca", volumeQA) != volumeQA {
		t.Fatal("recursos privados não confirmados")
	}
	origem := e.dados + "/volumes/" + volumeQA + "/_data"
	if dirSocket != "" {
		// O Engine copia o modo e o dono da imagem ao criar o db com o volume vazio.
		e.compose(t, ctx, []byte(cfg.BaseJSON), "create", "--no-build", "--pull", "never", "db")
		const formato = `{{.Name}} {{.Mountpoint}} {{index .Labels "org.frequenciapp.qa"}}`
		var st syscall.Stat_t
		if e.txt(t, ctx, "volume", "inspect", "--format", formato, volumeQA) != volumeQA+" "+origem+" troca" ||
			syscall.Lstat(origem, &st) != nil || st.Mode != syscall.S_IFDIR|01777 || st.Uid != 999 || st.Gid != 999 {
			t.Fatal("identidade ou permissões do volume PostgreSQL descartável divergentes")
		}
		criarDiretorioSocketQA(t, origem+"/"+dirSocket)
	}
	banco := imgs.Banco.Identidade
	e.compose(t, ctx, []byte(cfg.BaseJSON), "up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "90")
	servicos := map[string]observador.ServicoEsperado{}
	for _, nome := range []string{"app", "db"} {
		id := e.idServico(t, ctx, nome)
		servicos[nome] = observador.ServicoEsperado{ID: id, Inicio: e.txt(t, ctx, "inspect", "--format", "{{.State.StartedAt}}", id), Redes: []string{redeQA}}
	}
	idBanco := servicos["db"].ID
	// Materializa apenas o histórico sintético, nunca executa os SQLs históricos.
	e.sql(t, ctx, idBanco, prepararBancoQA+`WITH linhas AS (
 SELECT x.*, row_number() OVER (ORDER BY x."Nome") AS n
 FROM jsonb_to_recordset('`+strings.ReplaceAll(string(jsonQA(t, historico)), "'", "''")+`'::jsonb) AS x("Nome" text, "SHA256" text))
 INSERT INTO public._prisma_migrations (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
 SELECT 'qa-'||n, "SHA256", "Nome", '2026-01-01T00:00:00Z'::timestamptz+n*interval '1 second',
 '2026-01-01T00:00:01Z'::timestamptz+n*interval '1 second', 1 FROM linhas;`)
	esperado := retratoapp.Esperado{Engine: observador.Esperado{Socket: e.pin, Daemon: e.id, Raiz: e.dados, Projeto: projetoQA,
		RevisaoApp: cfg.Base, ImagemAppID: imgs.Base.Identidade.ID, ReferenciaCandidata: imgs.Alvo.Identidade.Referencia, ImagemCandidataID: imgs.Alvo.Identidade.ID,
		Servicos: servicos, Redes: map[string]string{redeQA: rede}, RedeBanco: redeQA, VolumeBanco: observador.VolumeBanco{Nome: volumeQA, Origem: origem, Destino: pgDadosQA},
		Qualificacao: &observador.ContratoQualificacao{ImagemDB: banco.ID, Banco: "qa", UsuarioApp: "qa_app", Schema: "public", PortaDB: 5432}}, Banco: e.pinarBancoQA(t, ctx, idBanco, origem)}
	p := pilhaQA{e, esperado, e.estadoBanco(t, ctx, idBanco), historico}
	p.exigirEstado(t, ctx, imgs.Base, cfg.Base)
	return p
}

func (e *engineQA) pinarBancoQA(t *testing.T, ctx context.Context, id, origem string) retratoapp.BancoEsperado {
	t.Helper()
	caminho := origem + "/.s.PGSQL.5432"
	var st syscall.Stat_t
	if syscall.Lstat(caminho, &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFSOCK || st.Uid == 0 {
		t.Fatal("socket próprio do PostgreSQL não confirmado")
	}
	sql := `SELECT json_build_object('Cluster',(SELECT system_identifier::text FROM pg_control_system()),
 'BancoOID',(SELECT oid::text FROM pg_database WHERE datname=current_database()),'SchemaOID','public'::regnamespace::oid::text,
 'InicioMicros',(extract(epoch FROM pg_postmaster_start_time())*1000000)::bigint::text);`
	b, err := e.docker(ctx, nil, "exec", id, "psql", "-XwqAt", "-h", pgDadosQA, "-U", "postgres", "-d", "qa", "-v", "ON_ERROR_STOP=1", "-c", sql)
	var p retratoapp.BancoEsperado
	if err != nil || json.Unmarshal(b, &p) != nil || p.Cluster == "" || p.BancoOID == "" || p.SchemaOID == "" || p.InicioMicros == "" {
		t.Fatal("identidade local do PostgreSQL não confirmada")
	}
	cliente, err := os.ReadFile(clientePGQA)
	if err != nil || len(cliente) == 0 || len(cliente) > 16<<20 {
		t.Fatal("cliente PostgreSQL 17 indisponível")
	}
	p.Socket = observador.SocketEsperado{Caminho: caminho, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: st.Ino}
	p.SHA256Psql, p.Porta, p.Nome, p.Schema, p.UsuarioLeitura, p.DiretorioDados = shaQA(cliente), 5432, "qa", "public", "qa_leitura", pgDadosQA+"/pgdata"
	return p
}

// Projeta a identidade coletada na criação, sem medir pins de Config no alvo.
func assinaturaBancoQA(t *testing.T, b retratoapp.BancoEsperado) string {
	t.Helper()
	return shaQA(jsonQA(t, struct {
		Cluster, Nome, BancoOID, Schema, SchemaOID, InicioMicros, DiretorioDados string
		Porta                                                                    uint16
	}{b.Cluster, b.Nome, b.BancoOID, b.Schema, b.SchemaOID, b.InicioMicros, b.DiretorioDados, b.Porta}))
}

func (p pilhaQA) exigirEstado(t *testing.T, ctx context.Context, img ImagemSelada, rev string) string {
	t.Helper()
	return p.observarEstadoQA(t, ctx, img, rev).ID
}

func (p pilhaQA) observarEstadoQA(t *testing.T, ctx context.Context, img ImagemSelada, rev string) observador.ServicoEsperado {
	t.Helper()
	e := p.esperado.Engine
	e.Qualificacao = nil // A verificação independente não mede pins no adotante.
	e.RevisaoApp, e.ImagemAppID = rev, img.Identidade.ID
	troca := rev != p.esperado.Engine.RevisaoApp
	if troca {
		e.Servicos = maps.Clone(e.Servicos)
		app := e.Servicos["app"]
		app.ID, app.Inicio = "", ""
		e.Servicos["app"] = app
	}
	f, err := observador.Observar(ctx, e)
	if err != nil {
		t.Fatal("inventário físico da fase não confirmado:", err)
	}
	if f.RevisaoApp != rev || f.ImagemAppID != img.Identidade.ID || (f.App.ID != p.esperado.Engine.Servicos["app"].ID) != troca {
		t.Fatal("instância do app divergente")
	}
	exigirSaudeQA(t, ctx, f.IPApp, rev)
	db := p.esperado.Engine.Servicos["db"]
	if !bytes.Equal(p.engine.estadoBanco(t, ctx, db.ID), p.testemunho) || p.esperado.Banco.Socket.Conferir() != nil {
		t.Fatal("identidade ou linha testemunha do banco mudou")
	}
	dados, err := p.engine.consultarBanco(ctx, db.ID)
	_, historico, ok := bytes.Cut(dados, []byte{'\n'})
	var registros []lote.Registro
	if err != nil || !ok || json.Unmarshal(historico, &registros) != nil || !reflect.DeepEqual(registros, p.historico) {
		t.Fatal("histórico do banco mudou")
	}
	return observador.ServicoEsperado{ID: f.App.ID, Inicio: f.App.Inicio, Redes: e.Servicos["app"].Redes}
}

func exigirSaudeQA(t *testing.T, ctx context.Context, ip netip.Addr, rev string) {
	t.Helper()
	var dados struct {
		OK             bool
		Commit, Versao string
	}
	if json.Unmarshal(lerSaudeQA(t, ctx, ip, http.StatusOK), &dados) != nil || !dados.OK || dados.Commit != rev || dados.Versao != "sintetica" {
		t.Fatal("a saúde não devolveu a revisão compilada esperada")
	}
}

func lerSaudeQA(t *testing.T, ctx context.Context, ip netip.Addr, codigo int) []byte {
	t.Helper()
	return lerRespostaAppQA(t, ctx, ip, "/api/saude", codigo)
}

func lerRespostaAppQA(t *testing.T, ctx context.Context, ip netip.Addr, rota string, codigo int) []byte {
	t.Helper()
	ctx, cancelar := context.WithTimeout(ctx, 4*time.Second)
	defer cancelar()
	u := "http://" + netip.AddrPortFrom(ip, 3000).String() + rota
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		t.Fatal("endereço do app sintético inválido")
	}
	tr := http.Transport{DisableKeepAlives: true, DisableCompression: true, MaxResponseHeaderBytes: 8192}
	defer tr.CloseIdleConnections()
	r, err := tr.RoundTrip(req)
	if err != nil {
		t.Fatal("resposta HTTP do app sintético indisponível")
	}
	defer r.Body.Close()
	b, err := io.ReadAll(io.LimitReader(r.Body, 4097))
	if err != nil || len(b) > 4096 || r.StatusCode != codigo {
		t.Fatalf("app sintético: código HTTP obtido %d, esperado %d", r.StatusCode, codigo)
	}
	return b
}

func (p pilhaQA) remover(t *testing.T, ctx context.Context, app string) {
	t.Helper()
	p.engine.remover(t, ctx, app, p.esperado.Engine.Servicos["db"].ID, p.esperado.Engine.Redes[redeQA], "troca")
}
