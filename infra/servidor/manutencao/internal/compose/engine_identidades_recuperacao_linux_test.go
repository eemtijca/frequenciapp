//go:build integration

// Exercita o contrato SQL e a ligação do leitor a três depósitos sintéticos.
package compose

import (
	"fmt"
	"io"
	"maps"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

func genealogiaIdentidadesQA() genealogiaPrimeiroPaiQA {
	return genealogiaPrimeiroPaiQA{
		arquivos:  []migrador.Arquivo{{Nome: historicaPrimeiroPaiQA, SQL: sqlBasePrimeiroPaiQA}, {Nome: aditivaPrimeiroPaiQA, SQL: sqlNovoPrimeiroPaiQA}},
		historico: []lote.Registro{{Nome: historicaPrimeiroPaiQA, SHA256: shaQA([]byte(sqlBasePrimeiroPaiQA)), Completa: true}},
	}
}

func TestDDLPrimeiroPaiReceitaSQL(t *testing.T) {
	g := genealogiaIdentidadesQA()
	for _, caso := range []struct {
		nome                string
		receptor, comApp    bool
		presentes, ausentes []string
	}{
		{"adoção", false, true, []string{"SET ROLE ensaio", "'QA testemunha Go',1", "TO qa_app;", g.historico[0].SHA256}, []string{"ADD COLUMN"}},
		{"referência sem app", false, false, []string{"SET ROLE ensaio", "TO qa_leitura;", g.historico[0].SHA256}, []string{"CREATE ROLE qa_app", "ADD COLUMN"}},
		{"receptor vazio", true, false, []string{"FOR ROLE postgres GRANT SELECT ON TABLES TO qa_leitura"}, []string{"CREATE TABLE", "CREATE ROLE ensaio", "CREATE ROLE qa_app"}},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			r, err := g.receitaBanco(caso.receptor, caso.comApp)
			if err != nil || r.Banco != "qa_primeiro_pai" || !strings.Contains(r.HBA, "local qa_primeiro_pai qa_leitura peer map=leitor\n") ||
				!strings.HasSuffix(r.HBA, "host all all all reject\n") || strings.Contains(r.HBA, "trust") ||
				!strings.Contains(r.Ident, "leitor root qa_leitura\n") || strings.Contains(r.Ident, "leitor ator qa_leitura\n") ||
				strings.Contains(r.HBA, "host qa_primeiro_pai qa_app ") != caso.comApp || (r.SQLSenhaApp != "") != caso.comApp {
				t.Fatal("fronteira SQL diverge do caso concreto")
			}
			base := map[string]any{"user": "1000:1000", "environment": map[string]string{
				"POSTGRES_USER": "postgres", "POSTGRES_DB": "qa_socket", "PGHOST": pgSocketContainerQA,
			}}
			modelo, err := r.servicoDB(base)
			esperado := maps.Clone(base["environment"].(map[string]string))
			esperado["POSTGRES_DB"] = "qa_primeiro_pai"
			if err != nil || modelo["user"] != base["user"] || !maps.Equal(modelo["environment"].(map[string]string), esperado) ||
				base["environment"].(map[string]string)["POSTGRES_DB"] != "qa_socket" {
				t.Fatal("modelo do db alterou o bootstrap de outro caso")
			}
			for _, parte := range caso.presentes {
				if !strings.Contains(r.SQL, parte) {
					t.Fatal("bootstrap não materializa o caso")
				}
			}
			for _, parte := range caso.ausentes {
				if strings.Contains(r.SQL, parte) {
					t.Fatal("bootstrap excede os efeitos do caso")
				}
			}
		})
	}
	g.historico[0].SHA256 = strings.Repeat("b", 64)
	if _, err := g.receitaBanco(false, true); err == nil {
		t.Fatal("aceitou outro checksum da base")
	}
	if _, err := g.receitaBanco(true, true); err == nil {
		t.Fatal("aceitou app no receptor vazio")
	}
	a := modeloAppPrimeiroPaiQA("imagem-da-fixture", strings.Repeat("a", 40), "somente-qa@:/")
	env := a["environment"].(map[string]string)
	u, err := url.Parse(env["DATABASE_URL"])
	if err != nil || u.User.Username() != "qa_app" || u.Path != "/qa_primeiro_pai" || u.Host != "db:5432" || env["DIRECT_URL"] != env["DATABASE_URL"] {
		t.Fatal("modelo do app não usa sua identidade sintética")
	}
	if q := qualificacaoAppPrimeiroPaiQA("imagem-pg"); q.Banco != "qa_primeiro_pai" || q.UsuarioApp != "qa_app" || q.Schema != "public" || q.PortaDB != 5432 {
		t.Fatal("qualificação mede outro destino do app")
	}
}

func TestDDLPrimeiroPaiReceitaDaGenealogia(t *testing.T) {
	pasta := os.Getenv("FA_QA_PRIMEIRO_PAI")
	if pasta == "" {
		t.Skip("exige a genealogia preparada, sem Engine")
	}
	g := lerGenealogiaPrimeiroPaiQA(t, t.Context(), filepath.Join(pasta, "primeiro-pai.git"))
	r, err := g.receitaBanco(false, true)
	if err != nil || !strings.Contains(r.SQL, g.arquivos[0].SQL) || !strings.Contains(r.SQL, g.historico[0].SHA256) || strings.Contains(r.SQL, g.arquivos[1].SQL) {
		t.Fatal("bootstrap diverge dos objetos Git ou antecipa o DDL do alvo")
	}
}

func TestDDLPrimeiroPaiIdentidadeDaRecuperacao(t *testing.T) {
	rede := os.Getenv("FA_QA_REDE_TESTE_IDENTIDADES")
	if rede == "" {
		t.Skip("requer projeção offline das identidades")
	}
	atual, err := os.Readlink("/proc/self/ns/net")
	var st syscall.Stat_t
	var fs syscall.Statfs_t
	if err != nil || atual == rede || syscall.Lstat(raizQA, &st) != nil || st.Mode != syscall.S_IFDIR|0700 || st.Uid != uint32(os.Geteuid()) ||
		syscall.Statfs(raizQA, &fs) != nil || fs.Type != 0x01021994 {
		t.Fatal("perímetro offline não demonstrado")
	}
	for _, raiz := range []string{adocaoQA, referenciaQA} {
		if err := os.Mkdir(raiz, 0700); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.RemoveAll(raiz) })
	}
	cliente := filepath.Join(t.TempDir(), "cliente")
	script := []byte("#!/bin/sh\nexec /proc/$PPID/exe -test.run='^TestClienteSocketRecuperacaoQA$' -- --retrato-sintetico \"$@\"\n")
	if err := os.WriteFile(cliente, script, 0500); err != nil {
		t.Fatal(err)
	}
	montar := func(raiz, nome, cluster, oid, schema, inicio string, comApp bool) (bancoPrimeiroPaiQA, *net.UnixListener) {
		t.Helper()
		dir := filepath.Join(raiz, nome)
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		caminho := filepath.Join(dir, ".s.PGSQL.5432")
		l, err := net.ListenUnix("unix", &net.UnixAddr{Net: "unix", Name: caminho})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = l.Close() })
		pin, err := pinSocketPGQA(caminho)
		if err != nil {
			t.Fatal(err)
		}
		i := identidadeSocketQA{Cluster: cluster, Banco: "qa_primeiro_pai", Usuario: "postgres", Inicio: inicio,
			Dados: "/pgdata/" + nome, Porta: "5432", BancoOID: oid, SchemaOID: schema, Unix: true, Admin: true}
		if comApp {
			i.Rede = ipBancoTrocaQA
		}
		b, err := identidadeBancoPrimeiroPaiQA(i, pin, shaQA(script), comApp)
		if err != nil {
			t.Fatal(err)
		}
		i.Banco = "qa_socket"
		if _, err := identidadeBancoPrimeiroPaiQA(i, pin, strings.Repeat("a", 64), comApp); err == nil {
			t.Fatal("aceitou o banco do ensaio histórico")
		}
		return bancoPrimeiroPaiQA{b, dir + "/volume"}, l
	}
	ref, _ := montar(referenciaQA, "ref", "100", "10", "20", "30", false)
	origem, fonte := montar(adocaoQA, "base", "200", "11", "21", "31", true)
	receptor, destino := montar(adocaoQA, "rec", "300", "12", "22", "32", false)
	alias := origem.Banco.Socket
	alias.Caminho = socketAdocaoPrimeiroPaiQA
	d, i, err := destinoDDLPrimeiroPaiQA(origem.Banco, alias)
	c, e := origem.origemCopia(alias)
	if err != nil || e != nil || d.Banco != "qa_primeiro_pai" || d.Usuario != "ensaio" || d.SocketEsperado != alias ||
		i.Banco != d.Banco || i.Usuario != d.Usuario || i.BancoOID != "11" || i.SchemaOID != "21" ||
		c.Nome != d.Banco || c.Usuario != d.Usuario || c.Socket != d.Socket || c.Cluster != "200" || c.Senha != "" {
		t.Fatal("backup e DDL não convergem na origem atestada")
	}
	alias.Inode++
	if _, _, err := destinoDDLPrimeiroPaiQA(origem.Banco, alias); err == nil {
		t.Fatal("aceitou outro inode no alias do DDL")
	}
	g := genealogiaIdentidadesQA()
	escrita := copia.Banco{Cluster: "300", Nome: "qa_primeiro_pai", Porta: 5432, Usuario: "postgres", Senha: "somente-qa", Socket: filepath.Dir(receptor.Banco.Socket.Caminho)}
	responder := func(t *testing.T, l *net.UnixListener, texto string) func() {
		t.Helper()
		feito := make(chan error, 1)
		if err := l.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
			t.Fatal(err)
		}
		go func() {
			c, err := l.AcceptUnix()
			if err == nil {
				_, err = io.WriteString(c, texto)
				_ = c.Close()
			}
			feito <- err
		}()
		return func() {
			t.Helper()
			if err := <-feito; err != nil {
				t.Fatal("não recebeu conexão no listener sintético fixado")
			}
		}
	}
	retrato := func(cluster, oid, schema, inicio, dados string) string {
		return fmt.Sprintf(`{"cluster":%q,"banco":"qa_primeiro_pai","usuario":"qa_leitura","schema":"public","porta":5432,"banco_oid":%q,"schema_oid":%q,"inicio":%q,"dados":%q,"series":[["serie-qa","QA testemunha Go",1]],"historico":[{"Nome":"20260101000000_base_qa","SHA256":%q,"Completa":true}],"aditiva_existe":false}`,
			cluster, oid, schema, inicio, dados, g.historico[0].SHA256)
	}
	confirmarFonte := responder(t, fonte, retrato("200", "11", "21", "31", "/pgdata/base"))
	h, observar, err := g.prepararRecuperacao(t.Context(), ref, origem, receptor, escrita, cliente)
	if err != nil || observar == nil || !hashValido.MatchString(h) {
		t.Fatal("retrato independente da origem não chegou ao callback")
	}
	confirmarFonte()
	if _, callback, err := g.prepararRecuperacao(t.Context(), ref, origem, origem, escrita, cliente); err == nil || callback != nil {
		t.Fatal("reutilizou a origem como receptor")
	}
	if _, callback, err := g.prepararRecuperacao(t.Context(), receptor, origem, receptor, escrita, cliente); err == nil || callback != nil {
		t.Fatal("reutilizou o receptor como referência")
	}
	outro := receptor
	outro.Banco.Socket.Inode++
	if _, callback, err := g.prepararRecuperacao(t.Context(), ref, origem, outro, escrita, cliente); err == nil || callback != nil {
		t.Fatal("preparou a restauração sem o inode do receptor")
	}
	for _, caso := range []struct {
		nome, schema string
		banco        copia.Banco
	}{
		{"destino da origem", "public", c},
		{"outro schema", "outro", escrita},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			if h, err := observar(t.Context(), caso.banco, caso.schema); err == nil || h != "" {
				t.Fatal("observacao devolveu prova fora do escopo do receptor")
			}
			semConexaoRecuperacaoQA(t, destino)
		})
	}
	t.Run("socket não materializado", func(t *testing.T) {
		banco, listener := montar(adocaoQA, "ausente", "400", "13", "23", "33", false)
		if err := os.Remove(banco.Banco.Socket.Caminho); err != nil {
			t.Fatal(err)
		}
		previsto := escrita
		previsto.Cluster, previsto.Socket = banco.Banco.Cluster, filepath.Dir(banco.Banco.Socket.Caminho)
		ler := vincularLeitorRecuperacaoPrimeiroPaiQA(previsto, banco.Banco, h, g.historico, cliente)
		if h, err := ler(t.Context(), previsto, "public"); err == nil || h != "" {
			t.Fatal("observacao devolveu prova sem o inode fixado do receptor")
		}
		semConexaoRecuperacaoQA(t, listener)
	})
	valido := retrato("300", "12", "22", "32", "/pgdata/rec")
	for _, caso := range []struct{ nome, antigo, novo string }{
		{"mesma massa em outro cluster", "", ""},
		{"cluster da origem", `"cluster":"300"`, `"cluster":"200"`},
		{"outro papel", `"usuario":"qa_leitura"`, `"usuario":"postgres"`},
		{"outro OID", `"banco_oid":"12"`, `"banco_oid":"13"`},
		{"reinício", `"inicio":"32"`, `"inicio":"33"`},
		{"testemunha reposta", `"serie-qa"`, `"outra-serie"`},
		{"histórico divergente", g.historico[0].SHA256, strings.Repeat("c", 64)},
		{"DDL presente", `"aditiva_existe":false`, `"aditiva_existe":true`},
		{"coluna sem observação", `,"aditiva_existe":false`, ""},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			confirmar := responder(t, destino, strings.Replace(valido, caso.antigo, caso.novo, 1))
			observado, err := observar(t.Context(), escrita, "public")
			confirmar()
			if caso.antigo == "" {
				if err != nil || observado != h {
					t.Fatal("massa preservada em receptor distinto não foi aceita")
				}
			} else if err == nil || observado != "" {
				t.Fatal("aceitou retrato divergente")
			}
		})
	}
}
