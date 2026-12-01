// Mede a troca selada do app após o lote Go na mesma pilha descartável.
package runtimecompose

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
)

const (
	subredeTrocaQA = "172.31.123.0/24"
	ipBancoTrocaQA = "172.31.123.2"
	selectAppQA    = "SELECT ON public.series, public._prisma_migrations"
)

func TestTrocaComDDLDoCompose(t *testing.T) {
	testarPostgresDoComposeQA(t, trocaSocketQA)
}

type trocaDDLQA struct {
	engine     *engineQA
	rede, base string
	plano      implantacao.Plano
	identidade identidadeSocketQA
	testemunha string
}

func prepararRedeTrocaDDLQA(t *testing.T, ctx context.Context, e *engineQA, modelo, db map[string]any) string {
	t.Helper()
	rede := e.txt(t, ctx, "network", "create", "--internal", "--subnet", subredeTrocaQA, "--label", "org.frequenciapp.qa="+rotuloSocketQA, redeQA)
	if !hashValido.MatchString(rede) {
		t.Fatal("rede privativa da troca com DDL indisponível")
	}
	delete(db, "network_mode")
	db["networks"] = map[string]any{"interna": map[string]string{"ipv4_address": ipBancoTrocaQA}}
	modelo["networks"] = map[string]any{"interna": map[string]any{"name": redeQA, "external": true}}
	return rede
}

func (q *trocaDDLQA) prepararApps(t *testing.T, ctx context.Context, registro registroQA, modelo map[string]any, db string, sql func(string, string) string) ImagensSeladas {
	t.Helper()
	q.conferirRede(t, ctx, db, "") // Antes de emitir ou entregar a credencial do app.
	e := q.engine
	imgs := registro.empacotarApps(t, e.camadaClientePG(t, ctx, registro, db))
	e.importarQA(t, ctx, registro, imgs.Base, imgs.Alvo)
	var aleatoria [24]byte
	if _, err := rand.Read(aleatoria[:]); err != nil {
		t.Fatal("credencial efêmera do app indisponível")
	}
	senha := hex.EncodeToString(aleatoria[:])
	sql(bancoSocketQA, "SET password_encryption='scram-sha-256'; CREATE ROLE qa_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '"+senha+"';"+
		"ALTER ROLE qa_app IN DATABASE qa_socket SET default_transaction_read_only=on; GRANT USAGE ON SCHEMA public TO qa_app; GRANT "+selectAppQA+" TO qa_app;")
	servicos := modelo["services"].(map[string]any)
	renderizar := func(img ImagemSelada, rev string) string {
		t.Helper()
		app := modeloAppQA(img.Identidade.Referencia, rev, "postgresql://qa_app:"+senha+"@"+ipBancoTrocaQA+":5432/"+bancoSocketQA)
		app["environment"].(map[string]string)["DIRECT_URL"] = ""
		servicos["app"] = app
		return e.renderizar(t, ctx, jsonQA(t, modelo))
	}
	base := renderizar(imgs.Base, revisaoBaseQA)
	alvo := renderizar(imgs.Alvo, revisaoAlvoQA)
	delete(servicos, "app")
	plano, err := implantacao.Preparar(implantacao.Configuracao{Projeto: projetoQA, Base: revisaoBaseQA, Alvo: revisaoAlvoQA, BaseJSON: base, AlvoJSON: alvo})
	if err != nil {
		t.Fatal("plano selado da troca com DDL recusado:", err)
	}
	q.base, q.plano = base, plano
	return imgs
}

// Projeta só o cliente e as bibliotecas resolvidas pelo loader da imagem pinada.
// O tar não inclui configuração, credenciais, dados, servidor ou socket do banco.
func (e *engineQA) camadaClientePG(t *testing.T, ctx context.Context, registro registroQA, db string) camadaQA {
	t.Helper()
	const loader = "/lib64/ld-linux-x86-64.so.2"
	saida, err := e.docker(ctx, nil, "exec", db, loader, "--list", clientePGQA)
	if err != nil {
		t.Fatal("dependências do psql da imagem pinada indisponíveis")
	}
	arquivos := []string{strings.TrimPrefix(clientePGQA, "/"), strings.TrimPrefix(loader, "/")}
	for linha := range strings.SplitSeq(string(saida), "\n") {
		if _, caminho, ok := strings.Cut(linha, " => "); ok {
			caminho, _, _ = strings.Cut(caminho, " ")
			if (!strings.HasPrefix(caminho, "/lib/x86_64-linux-gnu/") && !strings.HasPrefix(caminho, "/usr/lib/x86_64-linux-gnu/")) || strings.Count(caminho, "/") > 4 || strings.Contains(caminho, "..") {
				t.Fatal("biblioteca do psql fora da projeção")
			}
			arquivos = append(arquivos, strings.TrimPrefix(caminho, "/"))
		}
	}
	if len(arquivos) <= 2 || len(arquivos) > 64 {
		t.Fatal("inventário de bibliotecas do psql inválido")
	}
	args := []string{"exec", db, "/usr/bin/tar", "-C", "/", "--dereference", "--hard-dereference", "-cf", "-", "--"}
	b, err := e.dockerLimitado(ctx, nil, 32<<20, append(args, arquivos...)...)
	if err != nil || len(b) == 0 {
		t.Fatal("cliente PostgreSQL da fixture não projetado")
	}
	var compactada bytes.Buffer
	z := gzip.NewWriter(&compactada)
	if _, err := z.Write(b); err != nil || z.Close() != nil {
		t.Fatal("camada do cliente PostgreSQL não compactada")
	}
	return camadaQA{registro.adicionar("blobs", "application/vnd.oci.image.layer.v1.tar+gzip", compactada.Bytes()), digestQA(b)}
}

func (q trocaDDLQA) iniciarBase(t *testing.T, ctx context.Context, db string, imagem ImagemSelada, sql func(string, string) string) string {
	t.Helper()
	q.engine.compose(t, ctx, []byte(q.base), "up", "-d", "--no-deps", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "90", "app")
	app := q.engine.idServico(t, ctx, "app")
	q.conferirApp(t, ctx, app, db, imagem, revisaoBaseQA, anterioresDDLQA)
	// Mantém o mesmo processo HTTP e corta só a permissão SQL da sonda.
	sql(bancoSocketQA, "REVOKE "+selectAppQA+" FROM qa_app;")
	var falha struct {
		OK       bool
		Commit   string
		Postgres json.RawMessage
	}
	if json.Unmarshal(lerSaudeQA(t, ctx, q.conferirRede(t, ctx, db, app), http.StatusServiceUnavailable), &falha) != nil ||
		falha.OK || falha.Commit != revisaoBaseQA || len(falha.Postgres) != 0 {
		t.Fatal("controle sem permissão não recusou a prova SQL no mesmo app")
	}
	sql(bancoSocketQA, "GRANT "+selectAppQA+" TO qa_app;")
	q.conferirApp(t, ctx, app, db, imagem, revisaoBaseQA, anterioresDDLQA)
	return app
}

func (q trocaDDLQA) aplicar(t *testing.T, ctx context.Context, appBase, db string, alvo ImagemSelada) string {
	t.Helper()
	// O ator já terminou e seu bind desapareceu. O nome no supervisor
	// também precisa estar ausente antes do primeiro comando de troca.
	if _, err := os.Lstat(marcadorSupervisorDDLQA); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("autorização SQL ainda presente antes da troca")
	}
	ctx, cancelar := context.WithTimeout(ctx, 110*time.Second)
	defer cancelar()
	cmd, err := q.plano.ComandoReferencia(ctx)
	if err != nil {
		t.Fatal("comando de referência não confirmado")
	}
	if err := q.engine.executorQA(t).executarPartida(ctx, q.engine.pin, cmd); err != nil {
		t.Fatal("partida selada no Engine descartável não confirmada:", err)
	}
	app := q.engine.idServico(t, ctx, "app")
	if app == appBase {
		t.Fatal("o contêiner do app não foi substituído")
	}
	q.conferirApp(t, ctx, app, db, alvo, revisaoAlvoQA, anterioresDDLQA+4)
	return app
}

func (q trocaDDLQA) conferirRede(t *testing.T, ctx context.Context, db, app string) netip.Addr {
	t.Helper()
	e := q.engine
	const formatoRede = `{{.Id}} {{.Internal}} {{json .Containers}}`
	partes := strings.SplitN(e.txt(t, ctx, "network", "inspect", "--format", formatoRede, q.rede), " ", 3)
	var membros map[string]struct{ IPv4Address string }
	quantidade := 1
	if app != "" {
		quantidade++
	}
	const formatoDB = `{{len .HostConfig.PortBindings}} {{len .NetworkSettings.Networks}} {{with index .NetworkSettings.Networks "` + redeQA + `"}}{{.NetworkID}} {{.IPAddress}}{{end}}`
	if len(partes) != 3 || partes[0] != q.rede || partes[1] != "true" || json.Unmarshal([]byte(partes[2]), &membros) != nil || len(membros) != quantidade ||
		membros[db].IPv4Address != ipBancoTrocaQA+"/24" || e.idServico(t, ctx, "db") != db ||
		e.txt(t, ctx, "inspect", "--format", formatoDB, db) != "0 1 "+q.rede+" "+ipBancoTrocaQA {
		t.Fatal("a rede interna não contém apenas os contêineres previstos")
	}
	if app == "" {
		return netip.Addr{}
	}
	ip, err := netip.ParsePrefix(membros[app].IPv4Address)
	if err != nil || ip.Masked().String() != subredeTrocaQA || e.idServico(t, ctx, "app") != app {
		t.Fatal("endereço interno da instância do app divergente")
	}
	return ip.Addr()
}

func (q trocaDDLQA) conferirApp(t *testing.T, ctx context.Context, app, db string, imagem ImagemSelada, revisao string, migracoes int) {
	t.Helper()
	ip := q.conferirRede(t, ctx, db, app)
	const formatoApp = `{{.Image}} {{.Config.Image}} {{.Config.User}} {{.State.Health.Status}} {{len .HostConfig.PortBindings}} {{len .Mounts}} {{len .NetworkSettings.Networks}} {{with index .NetworkSettings.Networks "` + redeQA + `"}}{{.NetworkID}} {{.IPAddress}}{{end}}`
	if q.engine.txt(t, ctx, "inspect", "--format", formatoApp, app) != imagem.Identidade.ID+" "+imagem.Identidade.Referencia+" 65532:65532 healthy 0 0 1 "+q.rede+" "+ip.String() {
		t.Fatal("imagem, usuário, saúde, exposição ou rede do app divergente")
	}
	var dados struct {
		OK             bool
		Commit, Versao string
		Postgres       struct {
			Banco, OID, Inicio, Usuario, Servidor, Cliente, Testemunha string
			Migracoes                                                  int
		}
	}
	if json.Unmarshal(lerRespostaAppQA(t, ctx, ip, "/api/qa/postgres", http.StatusOK), &dados) != nil || !dados.OK || dados.Commit != revisao || dados.Versao != "sintetica" ||
		dados.Postgres.Banco != bancoSocketQA || dados.Postgres.Usuario != "qa_app" || dados.Postgres.Servidor != ipBancoTrocaQA || dados.Postgres.Cliente != ip.String() ||
		dados.Postgres.OID != q.identidade.BancoOID || dados.Postgres.Inicio != q.identidade.Inicio || dados.Postgres.Testemunha != q.testemunha || dados.Postgres.Migracoes != migracoes {
		t.Fatal("a revisão não comprovou leitura do PostgreSQL e da linha testemunha esperados")
	}
}
