// Exercita a ligação entre a prova assinada, o retrato, a trava e o journal.
package compose

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/retratoapp"
)

func id(c string) string { return strings.Repeat(c, 64) }

const (
	inicio            = "2026-09-12T09:42:37.123456789Z"
	migracaoSintetica = "20260912000000_sintetica"
	sqlSintetico      = "SELECT 1;"
)

func abrirSocketPrivado(t *testing.T, p string) (observador.SocketEsperado, *net.UnixListener) {
	t.Helper()
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: p, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	var st syscall.Stat_t
	if err := syscall.Lstat(p, &st); err != nil {
		t.Fatal(err)
	}
	return observador.SocketEsperado{Caminho: p, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: st.Ino}, l
}

const modoClientePrivado = "cliente-compose-sintetico"

func TestMain(m *testing.M) {
	if os.Args[0] == "/usr/bin/docker" {
		os.Exit(clienteDoExecutor())
	}
	if os.Args[0] == "/usr/libexec/docker/cli-plugins/docker-compose" && len(os.Args) == 1 {
		os.Exit(0)
	}
	if len(os.Args) == 2 && os.Args[1] == modoClientePrivado {
		// O filho conhece apenas o nome relativo no diretório privado do ensaio.
		c, err := net.DialTimeout("unix", "cli.sock", time.Second)
		if err != nil {
			os.Exit(21)
		}
		_, err = io.WriteString(c, modoClientePrivado)
		_ = c.Close()
		if err != nil {
			os.Exit(22)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

type executorPrivado struct {
	pin      observador.SocketEsperado
	apelido  string
	executar func(context.Context, *exec.Cmd) error
}

func (e *executorPrivado) ConferirSocket(_ context.Context, pin observador.SocketEsperado) error {
	var st syscall.Stat_t
	if pin != e.pin || syscall.Stat(e.apelido, &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFSOCK ||
		st.Uid != pin.UID || uint64(st.Dev) != pin.Dispositivo || st.Ino != pin.Inode {
		return errors.New("não é o socket privado do executor sintético")
	}
	return nil
}

func (e *executorPrivado) ExecutarCompose(ctx context.Context, pin observador.SocketEsperado, partida implantacao.Partida) error {
	if err := e.ConferirSocket(ctx, pin); err != nil {
		return err
	}
	cmd, err := partida.ComandoCompose(ctx)
	if err != nil {
		return err
	}
	cmd.Stdout, cmd.Stderr = io.Discard, io.Discard
	return e.executar(ctx, cmd)
}

type ensaio struct {
	p                     implantacao.Pedido
	c                     Configuracao
	prova                 ProvaConfiguracao
	motor                 *execucao.Motor
	cfgMotor              execucao.Configuracao
	journal, trava, alias string
	listener              *net.UnixListener
	observacoes, partidas int
}

func (e *ensaio) assinar(t *testing.T) {
	t.Helper()
	e.assinarComContexto(t, "frequenciapp/configuracao-troca-app/v1")
}

func (e *ensaio) assinarComContexto(t *testing.T, contexto string) {
	t.Helper()
	semente := sha256.Sum256([]byte("chave sintética do ensaio de composição, sem autoridade real"))
	chave := ed25519.NewKeyFromSeed(semente[:])
	b, err := json.Marshal(e.prova)
	if err != nil {
		t.Fatal(err)
	}
	e.c.Chave = chave.Public().(ed25519.PublicKey)
	e.c.Prova = b
	e.c.Assinatura, err = chave.Sign(nil, b, &ed25519.Options{Context: contexto})
	if err != nil {
		t.Fatal(err)
	}
}

func prepararEnsaio(t *testing.T) *ensaio {
	t.Helper()
	dir, err := os.MkdirTemp("", "runtime.")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	pin, listener := abrirSocketPrivado(t, filepath.Join(dir, "e.sock"))
	alias := filepath.Join(dir, "cli.sock")
	if err := os.Symlink(pin.Caminho, alias); err != nil {
		t.Fatal(err)
	}
	travas, journal := filepath.Join(dir, "travas"), filepath.Join(dir, "journal")
	for _, p := range []string{travas, journal} {
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
	}
	local := id("9")
	trava := filepath.Join(travas, "operacoes-"+local+".lock")
	if err := os.WriteFile(trava, nil, 0600); err != nil {
		t.Fatal(err)
	}
	ancora := sha256.Sum256([]byte("âncora privada da instalação sintética"))
	if err := os.WriteFile(filepath.Join(journal, "ancora-qualificacao"), ancora[:], 0600); err != nil {
		t.Fatal(err)
	}
	cfgMotor := execucao.Configuracao{Alvo: local, RaizTrava: travas, RaizJournal: journal,
		AncoraQualificacaoSHA256: fmt.Sprintf("%x", sha256.Sum256(ancora[:])),
		ConferirLegado:           func(context.Context) (string, error) { return local, nil }}
	m, err := execucao.Abrir(cfgMotor)
	if err != nil {
		t.Fatal(err)
	}
	base, alvo := strings.Repeat("a", 40), strings.Repeat("b", 40)
	ref := "registry.example.net/qa/app@sha256:" + id("8")
	modelo := `{"name":"qa","services":{"app":{"image":"%s","command":["./docker/app/entrypoint.sh"],"environment":{"MIGRAR_NA_PARTIDA":"false","MIGRACAO_AUTOMATICA":"false","COMMIT_SHA":"%s","AUTH_SECRET":"segredo-sintetico$X"},"healthcheck":{"test":["CMD","sonda"]},"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"],"networks":{"interna":null}},"db":{},"caddy":{}},"networks":{"interna":{"name":"qa_interna"}}}`
	plano, err := implantacao.Preparar(implantacao.Configuracao{Projeto: "qa", Base: base, Alvo: alvo,
		BaseJSON: fmt.Sprintf(modelo, "qa/app:base", base), AlvoJSON: fmt.Sprintf(modelo, ref, alvo)})
	if err != nil {
		t.Fatal(err)
	}
	evid := implantacao.EvidenciaAtestada{Vinculo: plano.Dados(), ImagemBaseID: "sha256:" + id("4"), ImagemAlvoID: "sha256:" + id("5")}
	instancias := map[string]observador.ServicoEsperado{
		"app":   {ID: id("1"), Inicio: inicio, Redes: []string{"qa_interna"}},
		"db":    {ID: id("2"), Inicio: inicio, Redes: []string{"qa_interna"}},
		"caddy": {ID: id("3"), Inicio: inicio, Redes: []string{"qa_interna"}},
	}
	redes := map[string]string{"qa_interna": id("6")}
	banco := id("7")
	inventario := []lote.Entrada{{Caminho: "prisma/migrations", Modo: "040000"},
		{Caminho: "prisma/migrations/" + migracaoSintetica, Modo: "040000"},
		{Caminho: "prisma/migrations/" + migracaoSintetica + "/migration.sql", Modo: "100644", Conteudo: sqlSintetico}}
	p := implantacao.Pedido{AlvoOperacional: local, Plano: plano,
		Identidade: implantacao.Identidade{Daemon: "engine-qa", Projeto: "qa", Banco: banco, Redes: redes, Preservados: map[string]implantacao.Instancia{
			"db": {ID: id("2"), Inicio: inicio}, "caddy": {ID: id("3"), Inicio: inicio},
		}},
		AppBase: implantacao.App{Instancia: implantacao.Instancia{ID: id("1"), Inicio: inicio}, ImagemID: evid.ImagemBaseID,
			Revisao: base, RevisaoSaude: base, SHA256Modelo: plano.Dados().SHA256ModeloBase, Saudavel: true},
		MigracoesBase: lote.Inventario{Revisao: base, Entradas: inventario}, MigracoesAlvo: lote.Inventario{Revisao: alvo, PrimeiroPai: base, Entradas: inventario}}
	prova := ProvaConfiguracao{Formato: 1, Papel: "configuracao-troca-app", AlvoOperacional: local, Evidencia: evid, ImpressaoBanco: banco,
		Base: retratoapp.Esperado{Engine: observador.Esperado{Socket: pin, Daemon: "engine-qa", Raiz: "/dados-sinteticos", Projeto: "qa",
			RevisaoApp: base, ImagemAppID: evid.ImagemBaseID, ReferenciaCandidata: ref, ImagemCandidataID: evid.ImagemAlvoID,
			Servicos: instancias, Redes: redes, RedeBanco: "qa_interna", VolumeBanco: observador.VolumeBanco{Nome: "qa_db", Origem: "/dados/qa", Destino: "/pgdata"},
			Qualificacao: &observador.ContratoQualificacao{ConfigApp: id("a"), HostConfigApp: id("b"), ConfigDB: id("c"), HostConfigDB: id("d"), ImagemDB: "sha256:" + id("e"), Banco: "qa", UsuarioApp: "app", Schema: "public", PortaDB: 5432}},
			Banco: retratoapp.BancoEsperado{Nome: "qa", Schema: "public", UsuarioLeitura: "leitor", DiretorioDados: "/pgdata", Porta: 5432}},
		Alvo: PinsApp{Config: id("f"), HostConfig: id("0")}}
	e := &ensaio{p: p, prova: prova, motor: m, cfgMotor: cfgMotor, journal: journal, trava: trava, alias: alias, listener: listener}
	e.c.Executor = &executorPrivado{pin: pin, apelido: alias, executar: func(ctx context.Context, cmd *exec.Cmd) error {
		e.partidas++
		e.exigirJournal(t, 1, false)
		if cmd.Path != "/usr/bin/docker" || !reflect.DeepEqual(cmd.Args, []string{"/usr/bin/docker", "--host", "unix:///var/run/docker.sock", "compose", "--project-directory", "/", "--env-file", "/dev/null", "--project-name", "qa", "--file", "-", "up", "-d", "--no-deps", "--no-build", "--pull", "never", "--force-recreate", "--wait", "--wait-timeout", "90", "app"}) ||
			cmd.Dir != "/" || !reflect.DeepEqual(cmd.Env, []string{"PATH=/usr/bin:/bin", "HOME=/nonexistent", "COMPOSE_IGNORE_ORPHANS=true"}) || cmd.Stdout != io.Discard || cmd.Stderr != io.Discard {
			t.Fatal("comando selado alterado ou saída exposta")
		}
		b, err := io.ReadAll(cmd.Stdin)
		_, esperado := plano.Modelos()
		if err != nil || string(b) != esperado || !strings.Contains(string(b), "$"+"$X") {
			t.Fatal("stdin não é a projeção selada")
		}
		exe, err := os.Executable()
		if err != nil {
			t.Fatal("executável do cliente sintético indisponível")
		}
		filho := exec.CommandContext(ctx, exe, modoClientePrivado)
		filho.Dir, filho.Env = dir, []string{}
		if err := filho.Run(); err != nil {
			return err
		}
		if err := listener.SetDeadline(time.Now().Add(time.Second)); err != nil {
			t.Fatal("prazo privado indisponível")
		}
		conn, err := listener.AcceptUnix()
		if err != nil {
			t.Fatal("o cliente não alcançou o inode observado")
		}
		defer conn.Close()
		if err := conn.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
			t.Fatal("prazo da conexão privada indisponível")
		}
		marca, err := io.ReadAll(io.LimitReader(conn, 128))
		if err != nil || string(marca) != modoClientePrivado {
			t.Fatal("partida não alcançou o socket conferido")
		}
		return nil
	}}
	e.assinar(t)
	e.qualificar(t, 2, 7, nil)
	return e
}

func (e *ensaio) exigirJournal(t *testing.T, n int, concluido bool) {
	t.Helper()
	d, err := os.ReadDir(e.journal)
	var tentativas []os.DirEntry
	for _, item := range d {
		if item.Name() != "ancora-qualificacao" {
			tentativas = append(tentativas, item)
		}
	}
	d = tentativas
	if err != nil || len(d) != n {
		t.Fatalf("journal: entradas %d, erro %v", len(d), err)
	}
	if n == 0 {
		return
	}
	i, err := os.ReadFile(filepath.Join(e.journal, d[0].Name(), "intencao.json"))
	if err != nil || !strings.Contains(string(i), `"acao":"atualizar"`) || strings.Contains(string(i), "segredo-sintetico") {
		t.Fatal("intenção durável ausente ou exposta")
	}
	b, err := os.ReadFile(filepath.Join(e.journal, d[0].Name(), "desfecho.json"))
	if !concluido && !os.IsNotExist(err) {
		t.Fatal("não deveria haver desfecho")
	}
	if concluido && (err != nil || !strings.Contains(string(b), fmt.Sprintf("%x", sha256.Sum256(i)))) {
		t.Fatal("desfecho ausente ou desvinculado")
	}
}

func (e *ensaio) observar(t *testing.T, conferir func(retratoapp.Esperado) error) func(context.Context, retratoapp.Esperado) (retratoapp.Retrato, error) {
	return func(_ context.Context, entrada retratoapp.Esperado) (retratoapp.Retrato, error) {
		e.observacoes++
		arq, err := os.Open(e.trava)
		if err != nil {
			t.Fatal(err)
		}
		defer arq.Close()
		if err := syscall.Flock(int(arq.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
			t.Fatal("observação fora da trava")
		}
		esperado := e.prova.Base.Engine
		q := *esperado.Qualificacao
		esperado.Qualificacao = &q
		app := observador.Instancia{ID: id("1"), Inicio: inicio}
		if e.partidas != 0 {
			esperado.RevisaoApp, esperado.ImagemAppID = e.prova.Evidencia.Alvo, e.prova.Evidencia.ImagemAlvoID
			esperado.Servicos = map[string]observador.ServicoEsperado{"app": {Redes: []string{"qa_interna"}}, "db": esperado.Servicos["db"], "caddy": esperado.Servicos["caddy"]}
			q.ConfigApp, q.HostConfigApp = e.prova.Alvo.Config, e.prova.Alvo.HostConfig
			app.ID = id("a")
		}
		if !reflect.DeepEqual(entrada.Engine, esperado) || entrada.Banco != e.prova.Base.Banco {
			t.Fatal("fase ou pins do retrato incorretos")
		}
		if conferir != nil {
			if err := conferir(entrada); err != nil {
				return retratoapp.Retrato{}, err
			}
		}
		return retratoapp.Retrato{Fisico: observador.Retrato{Daemon: "engine-qa", Projeto: "qa", App: app, RevisaoApp: esperado.RevisaoApp,
			ImagemAppID: esperado.ImagemAppID, ImagemCandidataID: esperado.ImagemCandidataID, Redes: esperado.Redes,
			Preservados: map[string]observador.Instancia{"db": {ID: id("2"), Inicio: inicio}, "caddy": {ID: id("3"), Inicio: inicio}}},
			ImpressaoBanco: e.p.Identidade.Banco, RevisaoSaude: esperado.RevisaoApp, Historico: []lote.Registro{
				{Nome: migracaoSintetica, SHA256: fmt.Sprintf("%x", sha256.Sum256([]byte(sqlSintetico))), Completa: true},
			}}, nil
	}
}

func TestTrocaVinculaFasesAssinadasAoRetratoEDiario(t *testing.T) {
	e := prepararEnsaio(t)
	r := implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, nil))
	if r.Estado != implantacao.Confirmado || e.observacoes != 2 || e.partidas != 1 {
		t.Fatalf("resultado %v, observações %d, partidas %d", r, e.observacoes, e.partidas)
	}
	e.exigirJournal(t, 1, true)
}

func TestTrocaRevogaAutoridadeDuranteRetrato(t *testing.T) {
	for _, caso := range []struct {
		nome  string
		final bool
	}{
		{nome: "base"},
		{nome: "final", final: true},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			e := prepararEnsaio(t)
			marcador := filepath.Join(filepath.Dir(e.journal), "autoridade-vigente")
			conceder := func() {
				if err := os.WriteFile(marcador, nil, 0600); err != nil {
					t.Fatal(err)
				}
			}
			conceder()
			var revogou, leuRevogacao bool
			e.cfgMotor.ConferirLegado = func(context.Context) (string, error) {
				arq, err := os.Open(e.trava)
				if err != nil {
					t.Fatal(err)
				}
				defer arq.Close()
				if err := syscall.Flock(int(arq.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
					t.Fatal("Autoridade consultada fora da trava operacional.")
				}
				if _, err := os.Stat(marcador); err != nil {
					leuRevogacao = errors.Is(err, os.ErrNotExist)
					return "", err
				}
				return e.cfgMotor.Alvo, nil
			}
			m, err := execucao.Abrir(e.cfgMotor)
			if err != nil {
				t.Fatal(err)
			}
			ancora := filepath.Join(e.journal, "ancora-qualificacao")
			antes, err := os.ReadFile(ancora)
			if err != nil {
				t.Fatal(err)
			}
			observar := e.observar(t, func(retratoapp.Esperado) error {
				if !revogou && caso.final == (e.partidas != 0) {
					e.exigirJournal(t, e.partidas, false)
					if err := os.Remove(marcador); err != nil {
						t.Fatal(err)
					}
					revogou = true
				}
				return nil // O retrato não diverge; só a autoridade mudou.
			})
			r := implantar(t.Context(), e.p, e.c, m, observar)
			if caso.final {
				if !revogou || !leuRevogacao || r.Estado != implantacao.Inconclusivo || e.partidas != 1 || e.observacoes != 2 {
					t.Fatalf("Deveria preservar a pendência após efeito: %+v, partidas %d.", r, e.partidas)
				}
				e.exigirJournal(t, 1, false)
				conceder()
				if r := implantar(t.Context(), e.p, e.c, m, observar); r.Motivo != "intencao_pendente" || e.partidas != 1 || e.observacoes != 2 {
					t.Fatalf("Repetiu a tentativa pendente: %+v.", r)
				}
				e.exigirJournal(t, 1, false)
				return
			}
			if !revogou || !leuRevogacao || r != (implantacao.Resultado{Estado: implantacao.Deferido, Motivo: "legado_nao_confirmado"}) || e.partidas != 0 || e.observacoes != 1 {
				t.Errorf("Deveria recusar antes da intenção após revogação no retrato base: %+v, partidas %d, observações %d.", r, e.partidas, e.observacoes)
			}
			e.exigirJournal(t, 0, false)
			if depois, err := os.ReadFile(ancora); err != nil || string(depois) != string(antes) {
				t.Fatal("A recusa mudou a âncora do piso de qualificação.")
			}
			conceder()
			if r := implantar(t.Context(), e.p, e.c, m, observar); r.Estado != implantacao.Confirmado || e.partidas != 1 || e.observacoes != 3 {
				t.Fatalf("A mesma prova não pôde ser consumida após restabelecer a autoridade: %+v.", r)
			}
			e.exigirJournal(t, 1, true)
		})
	}
}

func TestProvaDeConfiguracaoSozinhaNaoAutorizaCompose(t *testing.T) {
	e := prepararEnsaio(t)
	e.p.Qualificacao.Pacote = autoridade.Pacote{}
	r := implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, nil))
	if r.Estado != implantacao.Deferido || r.Motivo != "qualificacao_nao_confirmada" || e.partidas != 0 {
		t.Fatalf("a prova de configuração sozinha não pode liberar Compose: %+v, partidas %d", r, e.partidas)
	}
	e.exigirJournal(t, 0, false)
}

func TestProvaRecusadaNaoAlcancaRetratoNemPartida(t *testing.T) {
	for _, caso := range []struct {
		nome   string
		mudar  func(*testing.T, *ensaio)
		motivo string
	}{
		{"sem supervisor", func(_ *testing.T, e *ensaio) { e.c.Executor = nil }, "runtime_indisponivel"},
		{"assinatura adulterada", func(_ *testing.T, e *ensaio) { e.c.Assinatura[0] ^= 1 }, "prova_de_configuracao_nao_confirmada"},
		{"chave de qualificação usada na configuração", func(_ *testing.T, e *ensaio) {
			e.p.Qualificacao.Politica.ChavePublica = e.c.Chave
		}, "qualificacao_nao_confirmada"},
		{"outra chave", func(_ *testing.T, e *ensaio) { e.c.Chave = make(ed25519.PublicKey, ed25519.PublicKeySize) }, "prova_de_configuracao_nao_confirmada"},
		{"outro contexto de assinatura", func(t *testing.T, e *ensaio) { e.assinarComContexto(t, "outro-recibo") }, "prova_de_configuracao_nao_confirmada"},
		{"outro modelo", func(t *testing.T, e *ensaio) { e.prova.Evidencia.SHA256ModeloAlvo = id("c"); e.assinar(t) }, "prova_de_configuracao_nao_confirmada"},
		{"outro alvo", func(t *testing.T, e *ensaio) { e.prova.AlvoOperacional = id("f"); e.assinar(t) }, "prova_de_configuracao_nao_confirmada"},
		{"pin alvo ausente", func(t *testing.T, e *ensaio) { e.prova.Alvo.HostConfig = ""; e.assinar(t) }, "prova_de_configuracao_nao_confirmada"},
		{"banco divergente", func(t *testing.T, e *ensaio) { e.prova.ImpressaoBanco = id("a"); e.assinar(t) }, "prova_de_configuracao_nao_confirmada"},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			e := prepararEnsaio(t)
			caso.mudar(t, e)
			r := implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, nil))
			if r.Estado != implantacao.Deferido || r.Motivo != caso.motivo || e.observacoes != 0 || e.partidas != 0 {
				t.Fatalf("recusa sem efeito não confirmada: %+v", r)
			}
			e.exigirJournal(t, 0, false)
		})
	}
}

func TestSocketDivergenteDoExecutorNaoChegaAoRetrato(t *testing.T) {
	e := prepararEnsaio(t)
	trocarApelido(t, e)
	r := implantar(t.Context(), e.p, e.c, e.motor, e.observar(t, nil))
	if r.Estado != implantacao.Deferido || r.Motivo != "base_divergente" || e.observacoes != 0 || e.partidas != 0 {
		t.Fatalf("socket diferente não conteve o runtime: %+v", r)
	}
	e.exigirJournal(t, 0, false)
}

func trocarApelido(t *testing.T, e *ensaio) {
	t.Helper()
	outro, _ := abrirSocketPrivado(t, filepath.Join(filepath.Dir(e.alias), "outro.sock"))
	if err := os.Remove(e.alias); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outro.Caminho, e.alias); err != nil {
		t.Fatal(err)
	}
}

func TestTrocaInconclusivaPreservaIntencaoSemRepetir(t *testing.T) {
	for _, caso := range []struct {
		nome, motivo          string
		observacoes, partidas int
	}{
		{"socket trocado entre retrato e partida", "partida_nao_confirmada", 1, 0},
		{"cliente sem confirmação", "partida_nao_confirmada", 1, 1},
		{"configuração final não conferida", "estado_final_nao_confirmado", 2, 1},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			e := prepararEnsaio(t)
			if caso.nome == "cliente sem confirmação" {
				e.c.Executor.(*executorPrivado).executar = func(context.Context, *exec.Cmd) error {
					e.partidas++
					e.exigirJournal(t, 1, false)
					return errors.New("saída privada do cliente")
				}
			}
			observar := e.observar(t, func(retratoapp.Esperado) error {
				if caso.nome == "socket trocado entre retrato e partida" {
					trocarApelido(t, e)
				}
				if caso.nome == "configuração final não conferida" && e.partidas != 0 {
					return errors.New("observação recusou o pin de configuração")
				}
				return nil
			})
			if r := implantar(t.Context(), e.p, e.c, e.motor, observar); r.Estado != implantacao.Inconclusivo || r.Motivo != caso.motivo {
				t.Fatalf("tentativa mal classificada: %+v", r)
			}
			e.exigirJournal(t, 1, false)
			if r := implantar(t.Context(), e.p, e.c, e.motor, observar); r.Estado != implantacao.Inconclusivo || r.Motivo != "intencao_pendente" ||
				e.observacoes != caso.observacoes || e.partidas != caso.partidas {
				t.Fatalf("retomada indevida: %+v, observações %d, partidas %d", r, e.observacoes, e.partidas)
			}
			e.exigirJournal(t, 1, false)
		})
	}
}
