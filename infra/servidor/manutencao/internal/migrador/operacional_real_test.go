// Exercita recuperação cifrada, qualificação e DDL juntos no ensaio descartável.

//go:build migrador_pg17

package migrador_test

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional/recuperacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

func executarTransicaoOperacional(t *testing.T, d migrador.Destino, p migrador.Pedido, sql func(string) string, dados, historico, efeitosAusentes, fase string) {
	t.Helper()
	ctx := context.Background()
	raiz, err := os.MkdirTemp("/tmp", "operacional-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.RemoveAll(raiz); err != nil {
			t.Error(err)
		}
	})
	pasta := func(nome string) string {
		c := filepath.Join(raiz, nome)
		if err := os.Mkdir(c, 0700); err != nil {
			t.Fatal(err)
		}
		return c
	}
	gravar := func(nome, valor string) {
		if err := os.WriteFile(nome, []byte(valor), 0600); err != nil {
			t.Fatal(err)
		}
	}
	armazenamento, autorizacao, travas, journal := pasta("copia"), pasta("auth"), pasta("travas"), pasta("journal")
	socket, pg := pasta("socket"), filepath.Join(raiz, "pgdata")
	comando(t, "initdb", "-D", pg, "-U", "ensaio", "--encoding=UTF8", "--locale=C", "--auth-local=peer", "--auth-host=reject")
	const portaRecuperacao = 55433
	comando(t, "pg_ctl", "-D", pg, "-w", "-t", "8", "-l", filepath.Join(raiz, "recovery.log"), "-o",
		fmt.Sprintf("-p %d -k %s -c listen_addresses='' -c unix_socket_permissions=0700 -c shared_buffers=12MB", portaRecuperacao, socket), "start")
	t.Cleanup(func() {
		comando(t, "pg_ctl", "-D", pg, "-w", "-t", "8", "stop", "-m", "fast")
		cmd := exec.Command(ferramentas+"pg_ctl", "-D", pg, "status")
		var saida *exec.ExitError
		if err := cmd.Run(); !errors.As(err, &saida) || saida.ExitCode() != 3 {
			t.Error("Postmaster de restauração não confirmado como parado.")
		}
		for _, c := range []string{filepath.Join(pg, "postmaster.pid"), filepath.Join(socket, ".s.PGSQL."+strconv.Itoa(portaRecuperacao))} {
			if _, err := os.Lstat(c); !errors.Is(err, os.ErrNotExist) {
				t.Error("PID ou socket de restauração permaneceu após a parada.")
			}
		}
	})
	psql := func(banco, q string) string {
		return comando(t, "psql", "-XwqAt", "-v", "ON_ERROR_STOP=1", "-h", socket, "-p", strconv.Itoa(portaRecuperacao), "-U", "ensaio", "-d", banco, "-c", q)
	}
	const nomeRestaurado = "qa_recuperacao"
	psql("postgres", "CREATE DATABASE "+nomeRestaurado+" TEMPLATE template0;")
	cluster := psql("postgres", "SELECT system_identifier FROM pg_control_system();")
	origem := copia.Banco{Cluster: p.Aprovacao.Identidade.Cluster, Nome: d.Banco, Usuario: d.Usuario, Socket: d.Socket, Porta: d.Porta}
	destino := copia.Banco{Cluster: cluster, Nome: nomeRestaurado, Usuario: "ensaio", Socket: socket, Porta: portaRecuperacao}
	const age, keygen = "/usr/bin/age", "/usr/bin/age-keygen"
	privada, publico := filepath.Join(pasta("chaves"), "identidade"), filepath.Join(raiz, "destinatario")
	comandoAge := func(args ...string) string {
		cmd := exec.CommandContext(ctx, keygen, args...)
		cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=/tmp"}
		b, err := cmd.Output()
		if err != nil {
			t.Fatal("Gerador age falhou.")
		}
		return string(b)
	}
	comandoAge("-o", privada)
	pub := comandoAge("-y", privada)
	gravar(publico, pub)
	configAge := copia.ConfiguracaoAge{Binario: age, Destinatarios: publico}
	c := copia.Motor{DiretorioPostgres: strings.TrimSuffix(ferramentas, "/"), Age: &configAge}
	consulta := "SET search_path = pg_catalog;\n" + strings.ReplaceAll(ler(t, "/runtime/testemunho-transicao.sql"), "@SCHEMA@", "'public'")
	type retratoBanco struct{ Esquema, Historico, Dados string }
	antes, err := json.Marshal(retratoBanco{sql(consulta), sql(historico), sql(dados)})
	if err != nil {
		t.Fatal(err)
	}
	var conjunto copia.Conjunto
	if fase == "" {
		conjunto, err = c.Gerar(ctx, origem, "public", armazenamento, hash(pub))
	} else {
		ambiente := filepath.Join(raiz, "app.env")
		gravar(ambiente, "QA_CONFIG=integracao-sintetica\n")
		conjunto, err = c.GerarComAmbiente(ctx, origem, "public", armazenamento, hash(pub), ambiente)
	}
	if err != nil {
		t.Fatal(err)
	}
	configAge.BinarioKeygen, configAge.Identidade = keygen, privada
	if err := c.Restaurar(ctx, origem, destino, "public", armazenamento, conjunto, hash(pub)); err != nil {
		t.Fatal(err)
	}
	depois, err := json.Marshal(retratoBanco{psql(nomeRestaurado, consulta), psql(nomeRestaurado, historico), psql(nomeRestaurado, dados)})
	if err != nil || string(antes) != string(depois) {
		t.Fatal("Restauração não recuperou o retrato independente da origem.")
	}
	if fase != "confirmada" {
		if err := os.Remove(privada); err != nil {
			t.Fatal(err)
		}
	}
	dump := filepath.Join(armazenamento, conjunto.Base, conjunto.Base+".dump.age")
	cifrado := ler(t, dump)

	p.Aprovacao.BackupSHA256 = hash(cifrado)
	alvo := hash("instalacao sintetica")
	testemunho := recuperacao.Testemunho{Versao: 1, AlvoOperacional: alvo, RevisaoBase: p.Base, Origem: p.Aprovacao.Identidade,
		Conjunto: recuperacao.Conjunto(conjunto), DumpSHA256: p.Aprovacao.BackupSHA256, ClusterRestaurado: cluster,
		RetratoOrigemSHA256: hash(string(antes)), RetratoRestauradoSHA256: hash(string(depois))}
	w, _ := json.Marshal(testemunho)
	e := migracaooperacional.Ensaio{Destino: d, RaizAutorizacao: autorizacao, RedeDoHost: os.Getenv("FA_MIGRADOR_REDE_HOST"),
		Backup: recuperacao.Insumos{Diretorio: armazenamento, Destinatario: hash(pub), TestemunhoSHA256: hash(string(w)), Testemunho: w, Age: true}}
	manifestoOCI := "sha256:" + hash("manifesto")
	plano := migracaooperacional.Plano{Aprovacao: p.Aprovacao, TestemunhoSHA256: e.Backup.TestemunhoSHA256, AmbienteSHA256: e.AmbienteSHA256(), Vinculo: autoridade.Vinculo{
		AlvoOperacional: alvo, Base: p.Base, Alvo: p.Alvo, ImagemBaseID: "sha256:" + hash("base"),
		ImagemAlvo:       autoridade.Imagem{Referencia: "example.test/frequenciapp@" + manifestoOCI, Manifesto: manifestoOCI, Config: "sha256:" + hash("config"), ID: "sha256:" + hash("id")},
		ModeloBaseSHA256: hash("modelo base"), ModeloAlvoSHA256: hash("modelo alvo"), PerfilSHA256: hash("perfil descartavel")}}
	gravar(filepath.Join(travas, "operacoes-"+alvo+".lock"), "")
	ancora := strings.Repeat("x", 32)
	gravar(filepath.Join(journal, "ancora-qualificacao"), ancora)
	motor, err := execucao.Abrir(execucao.Configuracao{Alvo: alvo, RaizTrava: travas, RaizJournal: journal, AncoraQualificacaoSHA256: hash(ancora), ConferirLegado: func(context.Context) (string, error) { return alvo, nil }})
	if err != nil {
		t.Fatal(err)
	}
	chave, assinante, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	politica := autoridade.Politica{ChavePublica: chave, Epoca: 1, ValidadeMaxima: time.Minute}
	if fase != "" {
		manifesto, err := c.ConferirManifesto(origem, "public", armazenamento, conjunto, hash(pub), "cofre-qa")
		if err != nil {
			t.Fatal(err)
		}
		e.Custodia = migracaooperacional.CustodiaComposta{Raiz: "/tmp/cofre", Manifesto: manifesto}
		plano.CustodiaSHA256 = e.Custodia.SHA256()
		if plano.CustodiaSHA256 == "" {
			t.Fatal("Cofre somente leitura indisponível.")
		}
		plano.AmbienteSHA256 = e.AmbienteCompostoSHA256()
		restaurarCustodiado := func(custodiado string) {
			reidratacao := pasta("reidratacao")
			copiarMembros(t, custodiado, filepath.Join(reidratacao, conjunto.Base), manifesto)
			psql("postgres", "DROP DATABASE "+nomeRestaurado)
			psql("postgres", "CREATE DATABASE "+nomeRestaurado+" TEMPLATE template0")
			if err := c.Restaurar(ctx, origem, destino, "public", reidratacao, conjunto, hash(pub)); err != nil {
				t.Fatal(err)
			}
			b, err := json.Marshal(retratoBanco{psql(nomeRestaurado, consulta), psql(nomeRestaurado, historico), psql(nomeRestaurado, dados)})
			if err != nil || string(antes) != string(b) {
				t.Fatal("O pin custodiado não restaurou o retrato sintético.")
			}
			if err := os.Remove(privada); err != nil {
				t.Fatal(err)
			}
		}
		ensaiarTrocaComMigracao(t, fase, p, e, plano, motor, journal, travas, hash(ancora), politica, assinante, sql, dados, historico, efeitosAusentes, restaurarCustodiado)
		return
	}
	qualificar := func(seq uint64, alterar func(*autoridade.Manifesto)) autoridade.Pacote {
		agora := time.Now()
		m := autoridade.Manifesto{Formato: autoridade.Formato, Papel: autoridade.Papel, Aplicativo: autoridade.Aplicativo,
			Epoca: 1, Sequencia: seq, EmitidaEm: agora.Add(-time.Second).Unix(), ExpiraEm: agora.Add(40 * time.Second).Unix(),
			Vinculo: plano.VinculoQualificacao(), Ensaios: autoridade.Ensaios{App: true, Migracoes: true}}
		for _, a := range p.Aprovacao.Anteriores {
			m.Lote.Anteriores = append(m.Lote.Anteriores, autoridade.Migracao(a))
		}
		for _, a := range p.Aprovacao.Novas {
			m.Lote.Novas = append(m.Lote.Novas, autoridade.Migracao(a))
		}
		if alterar != nil {
			alterar(&m)
		}
		b, _ := json.Marshal(m)
		s, err := assinante.Sign(nil, b, &ed25519.Options{Context: autoridade.ContextoAssinatura})
		if err != nil {
			t.Fatal(err)
		}
		return autoridade.Pacote{Manifesto: b, Assinatura: s}
	}
	lerJournal := func() execucao.Retrato {
		r, err := execucao.InspecionarRetrato(journal, alvo, hash(ancora))
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	recusar := func(ensaio migracaooperacional.Ensaio, prova autoridade.Pacote, erro error) {
		t.Helper()
		_, err := migracaooperacional.Executar(ctx, motor, ensaio, plano, p.Arquivos, politica, prova)
		if !errors.Is(err, erro) || lerJournal() != (execucao.Retrato{}) || sql(efeitosAusentes) != "t" {
			t.Fatalf("Recusa sem efeito não comprovada: erro=%v, esperado=%v", err, erro)
		}
		if entradas, err := os.ReadDir(autorizacao); err != nil || len(entradas) != 0 {
			t.Fatal("Recusa criou autorização.")
		}
	}
	prova := qualificar(1, nil)
	recusar(e, qualificar(1, func(m *autoridade.Manifesto) { m.Vinculo.BackupSHA256 = hash("outro dump") }), autoridade.ErrVinculo)
	recusar(e, qualificar(1, func(m *autoridade.Manifesto) { m.Lote.Novas[0].SHA256 = hash("outro SQL") }), autoridade.ErrVinculo)
	invalidada := prova
	invalidada.Assinatura = make([]byte, ed25519.SignatureSize)
	recusar(e, invalidada, autoridade.ErrAutenticidade)
	outro := e
	outro.Destino.Banco = "incompativel"
	recusar(outro, prova, migrador.ErrDestino)
	outro = e
	outro.Backup.Testemunho = nil
	recusar(outro, prova, recuperacao.ErrBackup)
	gravar(dump, cifrado+"adulterado")
	recusar(e, prova, recuperacao.ErrBackup)
	gravar(dump, cifrado)
	// O SQL original bate numa colisão no terceiro arquivo. Apesar do rollback,
	// o consumo fica pendente até a observação separada e a revogação confirmada.
	sql(`CREATE INDEX trabalhos_mensal_aberto_uk ON series (nome);`)
	if _, err := migracaooperacional.Executar(ctx, motor, e, plano, p.Arquivos, politica, prova); !errors.Is(err, execucao.ErrIncerta) {
		t.Fatalf("Colisão não deixou resultado incerto: %v", err)
	}
	r := lerJournal()
	if r.Pendente == "" || r.Encerradas != 0 || sql(efeitosAusentes) != "t" {
		t.Fatal("Tentativa não ficou pendente sem DDL confirmado.")
	}
	if _, err := os.Lstat(filepath.Join(autorizacao, r.Pendente, "autorizar")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("Autorização não revogada.")
	}
	if _, err := migracaooperacional.Executar(ctx, motor, e, plano, p.Arquivos, politica, qualificar(2, nil)); !errors.Is(err, execucao.ErrPendente) {
		t.Fatalf("Pendência não bloqueou nova tentativa: %v", err)
	}
	outro = e
	outro.RaizAutorizacao = pasta("outra-autorizacao")
	if _, err := migracaooperacional.Retomar(ctx, motor, outro, plano, p.Arquivos); !errors.Is(err, migrador.ErrDestino) {
		t.Fatalf("Retomada em outra raiz não recusada: %v", err)
	}
	sql(`DROP INDEX trabalhos_mensal_aberto_uk;`)
	if final, err := migracaooperacional.Retomar(ctx, motor, e, plano, p.Arquivos); err != nil || final.Desfecho != execucao.SemEfeito {
		t.Fatalf("Reconciliação: %+v, %v", final, err)
	}
	if _, err := migracaooperacional.Executar(ctx, motor, e, plano, p.Arquivos, politica, prova); !errors.Is(err, autoridade.ErrSequencia) {
		t.Fatalf("Repetição não recusada: %v", err)
	}
	prova = qualificar(2, nil)
	final, err := migracaooperacional.Executar(ctx, motor, e, plano, p.Arquivos, politica, prova)
	if err != nil || final.Desfecho != execucao.Aplicado || lerJournal() != (execucao.Retrato{Encerradas: 2}) {
		t.Fatalf("Migração qualificada: %+v, %v", final, err)
	}
	entradas, err := os.ReadDir(journal)
	if err != nil || len(entradas) != 3 {
		t.Fatal("Esperadas duas intenções e uma âncora.")
	}
	achou := false
	for _, ent := range entradas {
		if !ent.IsDir() {
			continue
		}
		b := ler(t, filepath.Join(journal, ent.Name(), "intencao.json"))
		if hash(b) != final.IntencaoSHA256 {
			continue
		}
		var i struct {
			Pedido       execucao.Pedido
			Backup       recuperacao.Vinculo
			Qualificacao execucao.ConsumoQualificacao
		}
		if json.Unmarshal([]byte(b), &i) != nil || i.Pedido.Acao != execucao.Migrar || i.Pedido.PlanoSHA256 != plano.VinculoQualificacao().PlanoSHA256 ||
			i.Backup.Base != conjunto.Base || i.Backup.ReciboSHA256 != conjunto.ReciboSHA256 || i.Backup.DumpSHA256 != hash(cifrado) ||
			i.Backup.TestemunhoSHA256 != e.Backup.TestemunhoSHA256 || i.Qualificacao.Sequencia != 2 || i.Qualificacao.ManifestoSHA256 != hash(string(prova.Manifesto)) {
			t.Fatal("Plano, qualificação e cópia não estão no mesmo registro.")
		}
		if _, err := os.Lstat(filepath.Join(autorizacao, ent.Name(), "autorizar")); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("Autorização final não revogada.")
		}
		achou = true
	}
	if !achou || ler(t, dump) != cifrado {
		t.Fatal("Intenção ou backup não preservados.")
	}
	t.Log("Age recuperado em cluster distinto; qualificação e backup na mesma intenção; falha conciliada sem reaplicar, sequência não reutilizada.")
}
