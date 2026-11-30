// Exercita a qualificação e a troca em uma pilha sintética sob a trava real.
package atualizacao

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/autoridade"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/runtimecompose"
)

func TestTrocaEmDoisCiclosQualificadosSemReusarSequencia(t *testing.T) {
	e, a := prepararPilha(t)
	trava, err := os.Stat(e.trava)
	if err != nil {
		t.Fatal(err)
	}
	identidade := e.estado.Identidade
	identidade.Redes = maps.Clone(identidade.Redes)
	identidade.Preservados = maps.Clone(identidade.Preservados)
	historico := slices.Clone(e.estado.Historico)
	registros := e.registrosDoJournal()
	idAnterior := e.estado.App.ID
	for _, ciclo := range []struct {
		base, alvo string
		seq        uint64
	}{{"a", "b", 1}, {"b", "c", 2}} {
		p := e.pedido(ciclo.base, ciclo.alvo, ciclo.seq)
		if ciclo.seq == 1 {
			// O ponto de entrada real não aceita um executor só por existir.
			exigir(t, Executar(t.Context(), p, a, runtimecompose.Configuracao{Executor: e}), implantacao.Deferido, "prova_de_configuracao_nao_confirmada")
			invalido := p
			invalido.Troca.Qualificacao.Pacote.Assinatura = nil
			exigir(t, e.tentar(invalido, a, time.Now), implantacao.Deferido, "qualificacao_nao_confirmada")
			e.journal(0, false)
		} else {
			// A base já é b, mas a sequência usada em a -> b não pode autorizar b -> c.
			exigir(t, e.tentar(e.pedido(ciclo.base, ciclo.alvo, 1), a, time.Now), implantacao.Deferido, "qualificacao_ja_consumida")
		}
		if !maps.Equal(registros, e.registrosDoJournal()) {
			t.Fatal("recusa alterou os registros existentes ou reservou outra intenção")
		}
		exigir(t, e.tentar(p, a, time.Now), implantacao.Confirmado, "app_atualizado")
		e.journal(int(ciclo.seq), false)
		app := e.estado.App
		if e.partidas != int(ciclo.seq) || app.ID == idAnterior || !app.Saudavel ||
			app.Revisao != p.Modelos.Alvo || app.RevisaoSaude != p.Modelos.Alvo || app.ImagemID != digest(ciclo.alvo) {
			t.Fatal("a troca não serviu a revisão e a imagem qualificadas")
		}
		if atual, err := os.Stat(e.trava); err != nil || !os.SameFile(trava, atual) {
			t.Fatal("a troca substituiu a trava provisionada")
		}
		if !reflect.DeepEqual(identidade, e.estado.Identidade) || !slices.Equal(historico, e.estado.Historico) {
			t.Fatal("a troca exclusiva alterou a identidade preservada ou o histórico do banco sintético")
		}
		depois := e.registrosDoJournal()
		if len(depois) != len(registros)+2 {
			t.Fatal("o ciclo não acrescentou exatamente uma intenção e um desfecho")
		}
		for nome, conteudo := range registros {
			if depois[nome] != conteudo {
				t.Fatal("o ciclo reescreveu registros anteriores do journal")
			}
		}
		registros, idAnterior = depois, app.ID
	}
	repetido := e.pedido("c", "d", 2)
	appAntesDaRecusa := e.estado.App
	exigir(t, e.tentar(repetido, a, time.Now), implantacao.Deferido, "qualificacao_ja_consumida")
	e.journal(2, false)
	if !maps.Equal(registros, e.registrosDoJournal()) || e.partidas != 2 || e.estado.App != appAntesDaRecusa {
		t.Fatal("repetir a sequência mudou a instalação sintética")
	}
}

func TestRecusasAntesDaPartida(t *testing.T) {
	for _, caso := range []struct {
		motivo  string
		alterar func(*Pedido, *Adocao, *pilha)
	}{
		{"bloqueada", func(_ *Pedido, a *Adocao, _ *pilha) { a.HistoricoAgenda.Pausada = true }},
		{"compose_fora_da_troca_exclusiva", func(p *Pedido, _ *Adocao, _ *pilha) {
			p.Modelos.AlvoJSON = strings.Replace(p.Modelos.AlvoJSON, `"db":{}`, `"db":{"image":"outro-banco"}`, 1)
		}},
		{"historico_desconhecido", func(p *Pedido, _ *Adocao, _ *pilha) { p.HistoricoBanco = nil }},
		{"primeiro_pai_divergente", func(p *Pedido, _ *Adocao, _ *pilha) { p.Troca.MigracoesAlvo.PrimeiroPai = strings.Repeat("c", 40) }},
		{"autoridade_nao_comprovada", func(_ *Pedido, a *Adocao, _ *pilha) { a.Motor.ConferirLegado = nil }},
		{"historico_ou_migracoes_divergentes", func(_ *Pedido, _ *Adocao, e *pilha) {
			e.estado.Historico = slices.Clone(e.estado.Historico)
			e.estado.Historico[0].Completa = false
		}},
	} {
		t.Run(caso.motivo, func(t *testing.T) {
			e, a := prepararPilha(t)
			p := e.pedido("a", "b", 1)
			caso.alterar(&p, &a, e)
			exigir(t, e.tentar(p, a, time.Now), implantacao.Deferido, caso.motivo)
			e.journal(0, false)
			if e.partidas != 0 || e.estado.App.Revisao != p.Modelos.Base {
				t.Fatal("recusa tentou trocar a revisão servida")
			}
		})
	}
}

func TestJanelaFechaEntreIntencaoEEntregaAoExecutor(t *testing.T) {
	e, a := prepararPilha(t)
	p := e.pedido("a", "b", 1)
	a.Janela = agenda.Politica{InicioMinuto: 240, FimMinuto: 285, Tentativas: 1, Intervalo: time.Minute}
	agora := time.Date(2026, 11, 29, 7, 30, 0, 0, time.UTC)
	e.antesDePartir = func() { agora = agora.Add(15 * time.Minute) }
	exigir(t, e.tentar(p, a, func() time.Time { return agora }), implantacao.Inconclusivo, "fora_da_janela")
	e.journal(0, true)
	if e.partidas != 0 || e.estado.App.Revisao != p.Modelos.Base {
		t.Fatal("a decisão antiga manteve a janela aberta para o executor")
	}
}

func TestDesfechoDaTrocaConfereAutoridadeDepoisDoRetratoFinal(t *testing.T) {
	for _, caso := range []struct {
		nome         string
		fecharJanela bool
		revogar      bool
	}{
		{nome: "revogação com janela aberta", revogar: true},
		{nome: "revogação com janela fechada", fecharJanela: true, revogar: true},
		{nome: "janela fechada com autoridade vigente", fecharJanela: true},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			e, a := prepararPilha(t)
			p := e.pedido("a", "b", 1)
			a.Janela = agenda.Politica{InicioMinuto: 240, FimMinuto: 285, Tentativas: 1, Intervalo: time.Minute}
			agora := time.Date(2026, 11, 29, 7, 30, 0, 0, time.UTC)
			relogio := func() time.Time { return agora }
			var pendente map[string]string
			conferiuDepois := false
			a.Motor.ConferirLegado = func(context.Context) (string, error) {
				e.exigirTrava()
				if pendente != nil {
					conferiuDepois = true
					if caso.revogar {
						return "", execucao.ErrLegado
					}
				}
				return a.Motor.Alvo, nil
			}
			e.aoColherRetratoAlvo = func() {
				e.journal(0, true)
				pendente = e.registrosDoJournal()
				if caso.fecharJanela {
					agora = agora.Add(15 * time.Minute)
				}
			}
			r := e.tentar(p, a, relogio)
			if pendente == nil || e.partidas != 1 || !e.estado.App.Saudavel || e.estado.App.Revisao != p.Modelos.Alvo {
				t.Fatal("a tentativa não produziu um retrato positivo do app alvo após uma partida")
			}
			if !caso.revogar {
				exigir(t, r, implantacao.Confirmado, "app_atualizado")
				e.journal(1, false)
			} else {
				exigir(t, r, implantacao.Inconclusivo, "confirmacao_incerta")
				e.journal(0, true)
				if !maps.Equal(pendente, e.registrosDoJournal()) {
					t.Fatal("a revogação alterou a intenção ou acrescentou desfecho")
				}

				// Com janela aberta e autoridade restabelecida, a pendência é a única barreira.
				a.Motor.ConferirLegado = e.cfg.ConferirLegado
				agora = time.Date(2026, 11, 29, 7, 30, 0, 0, time.UTC)
				for _, candidata := range []Pedido{p, e.pedido("b", "c", 2)} {
					exigir(t, e.tentar(candidata, a, relogio), implantacao.Inconclusivo, "intencao_pendente")
				}
				e.journal(0, true)
				if e.partidas != 1 || !maps.Equal(pendente, e.registrosDoJournal()) {
					t.Fatal("um novo disparo repetiu a partida ou alterou a pendência")
				}
			}
			if !conferiuDepois {
				t.Fatal("a publicação não voltou a conferir a autoridade depois do retrato final")
			}
		})
	}
}

func TestSaudeDivergenteConservaPendenciaSemRepetirTroca(t *testing.T) {
	e, a := prepararPilha(t)
	exigir(t, e.tentar(e.pedido("a", "b", 1), a, time.Now), implantacao.Confirmado, "app_atualizado")
	e.journal(1, false)
	p := e.pedido("b", "c", 2)
	e.falhaSaude = true
	exigir(t, e.tentar(p, a, time.Now), implantacao.Inconclusivo, "estado_final_nao_confirmado")
	e.journal(1, true)
	pendente := e.registrosDoJournal()
	// Mesmo com saúde recuperada e uma candidata nova, não se reaplica nem avança.
	e.estado.App.Saudavel = true
	bloquear := func(pedido Pedido) {
		t.Helper()
		exigir(t, e.tentar(pedido, a, time.Now), implantacao.Inconclusivo, "intencao_pendente")
		e.journal(1, true)
		if e.partidas != 2 || !maps.Equal(pendente, e.registrosDoJournal()) {
			t.Fatal("pendência não bloqueou uma nova partida ou foi reescrita")
		}
	}
	bloquear(p)
	bloquear(e.pedido("c", "d", 3))
}

func exigir(t *testing.T, r implantacao.Resultado, estado implantacao.Estado, motivo string) {
	t.Helper()
	if r.Estado != estado || r.Motivo != motivo {
		t.Fatalf("resultado %s/%s; esperado %s/%s", r.Estado, r.Motivo, estado, motivo)
	}
}

// O estado só muda ao receber a projeção selada. O motor e a verificação do
// recibo são reais. A fixture não abre socket, saúde HTTP nem PostgreSQL.
type pilha struct {
	t                   *testing.T
	cfg                 execucao.Configuracao
	trava               string
	estado              implantacao.Observacao
	alvo                string
	partidas            int
	falhaSaude          bool
	antesDePartir       func()
	aoColherRetratoAlvo func()
	transporte          runtimecompose.Executor
}

func prepararPilha(t *testing.T) (*pilha, Adocao) {
	t.Helper()
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	a := agendaAberta()
	e := &pilha{t: t}
	a.Motor = execucao.Configuracao{Alvo: hex64("9"), RaizTrava: filepath.Join(dir, "travas"), RaizJournal: filepath.Join(dir, "journal"),
		ConferirLegado: func(context.Context) (string, error) { e.exigirTrava(); return hex64("9"), nil }}
	for _, p := range []string{a.Motor.RaizTrava, a.Motor.RaizJournal} {
		if err := os.Mkdir(p, 0700); err != nil {
			t.Fatal(err)
		}
	}
	e.trava = filepath.Join(a.Motor.RaizTrava, "operacoes-"+a.Motor.Alvo+".lock")
	ancora := sha256.Sum256([]byte("âncora sintética da atualização"))
	a.Motor.AncoraQualificacaoSHA256 = soma(string(ancora[:]))
	for path, conteudo := range map[string][]byte{e.trava: nil, filepath.Join(a.Motor.RaizJournal, "ancora-qualificacao"): ancora[:]} {
		if err := os.WriteFile(path, conteudo, 0600); err != nil {
			t.Fatal(err)
		}
	}
	e.cfg = a.Motor
	p := pedidoSintetico("a", "b")
	const inicio = "2026-11-29T07:00:00Z"
	e.estado = implantacao.Observacao{
		Identidade: implantacao.Identidade{Daemon: "engine-sintetico", Projeto: "qa", Banco: hex64("7"),
			Redes: map[string]string{"qa_interna": hex64("6")}, Preservados: map[string]implantacao.Instancia{"db": {ID: hex64("8"), Inicio: inicio}}},
		App:       implantacao.App{Instancia: implantacao.Instancia{ID: hex64("a"), Inicio: inicio}, ImagemID: digest("a"), Revisao: p.Modelos.Base, RevisaoSaude: p.Modelos.Base, Saudavel: true},
		Historico: p.HistoricoBanco,
	}
	return e, a
}

func (e *pilha) pedido(b, a string, seq uint64) Pedido {
	e.t.Helper()
	p := pedidoSintetico(b, a)
	plano, err := implantacao.Preparar(p.Modelos)
	if err != nil || e.estado.App.Revisao != p.Modelos.Base || e.estado.App.ImagemID != digest(b) {
		e.t.Fatal("base sintética não corresponde à revisão servida")
	}
	v := plano.Dados()
	e.estado.App.SHA256Modelo, e.estado.ImagemCandidataID, e.alvo = v.SHA256ModeloBase, digest(a), p.Modelos.Alvo
	p.Troca.Identidade, p.Troca.AppBase = e.estado.Identidade, e.estado.App
	p.Troca.Evidencia = implantacao.EvidenciaAtestada{Vinculo: v, ImagemBaseID: digest(b), ImagemAlvoID: digest(a)}
	seed := sha256.Sum256([]byte("assinatura de qualificação somente da fixture"))
	chave := ed25519.NewKeyFromSeed(seed[:])
	imagem := autoridade.Imagem{Referencia: imagemRef(a), Manifesto: digest(a), Config: digest(a), ID: digest(a)}
	agora := time.Now().Unix()
	m := autoridade.Manifesto{Formato: autoridade.Formato, Papel: autoridade.Papel, Aplicativo: autoridade.Aplicativo,
		Epoca: 1, Sequencia: seq, EmitidaEm: agora - 1, ExpiraEm: agora + 120,
		Vinculo: autoridade.Vinculo{AlvoOperacional: e.cfg.Alvo, Base: v.Base, Alvo: v.Alvo, ImagemBaseID: digest(b), ImagemAlvo: imagem,
			ModeloBaseSHA256: v.SHA256ModeloBase, ModeloAlvoSHA256: v.SHA256ModeloAlvo, PerfilSHA256: hex64("5")},
		Lote:    autoridade.Lote{Anteriores: []autoridade.Migracao{{Nome: mig, SHA256: soma(sql)}}, Novas: []autoridade.Migracao{}},
		Ensaios: autoridade.Ensaios{App: true}}
	dados, err := json.Marshal(m)
	if err != nil {
		e.t.Fatal(err)
	}
	sig, err := chave.Sign(nil, dados, &ed25519.Options{Context: autoridade.ContextoAssinatura})
	if err != nil {
		e.t.Fatal(err)
	}
	p.Troca.Qualificacao = implantacao.Qualificacao{Politica: autoridade.Politica{ChavePublica: chave.Public().(ed25519.PublicKey), Epoca: 1, ValidadeMaxima: 3 * time.Minute},
		Pacote: autoridade.Pacote{Manifesto: dados, Assinatura: sig}, ImagemAlvo: imagem, PerfilSHA256: hex64("5")}
	return p
}

func (e *pilha) tentar(p Pedido, a Adocao, agora func() time.Time) implantacao.Resultado {
	return executar(e.t.Context(), p, a, runtimecompose.Configuracao{Executor: e}, agora,
		func(ctx context.Context, p implantacao.Pedido, c runtimecompose.Configuracao, m *execucao.Motor) implantacao.Resultado {
			e.transporte = c.Executor
			return implantacao.Implantar(ctx, p, e, m)
		})
}

func (e *pilha) Observar(context.Context, implantacao.Plano) (implantacao.Observacao, error) {
	e.exigirTrava()
	retrato := e.estado
	if e.aoColherRetratoAlvo != nil && retrato.App.Revisao == e.alvo {
		e.aoColherRetratoAlvo()
	}
	return retrato, nil
}

func (e *pilha) AplicarApp(ctx context.Context, p implantacao.Partida) error {
	if e.antesDePartir != nil {
		e.antesDePartir()
	}
	return e.transporte.ExecutarCompose(ctx, observador.SocketEsperado{}, p)
}

func (*pilha) ConferirSocket(context.Context, observador.SocketEsperado) error {
	return errors.New("a fixture não tem socket Docker")
}

func (e *pilha) ExecutarCompose(ctx context.Context, _ observador.SocketEsperado, p implantacao.Partida) error {
	e.exigirTrava()
	e.journal(e.partidas, true)
	cmd, err := p.ComandoCompose(ctx)
	if err != nil {
		return err
	}
	modelo, err := io.ReadAll(cmd.Stdin)
	if err != nil || !strings.Contains(string(modelo), `"COMMIT_SHA":"`+e.alvo+`"`) ||
		!strings.Contains(string(modelo), `"image":"`+imagemRef(e.alvo[:1])+`"`) || strings.Contains(string(modelo), `"db":`) ||
		!strings.Contains(string(modelo), `"MIGRAR_NA_PARTIDA":"false"`) {
		e.t.Fatal("partida não é a projeção exclusiva do app qualificado")
	}
	e.partidas++
	e.estado.App = implantacao.App{Instancia: implantacao.Instancia{ID: hex64(e.alvo[:1]), Inicio: "2026-11-29T07:30:00Z"},
		ImagemID: e.estado.ImagemCandidataID, Revisao: e.alvo, RevisaoSaude: e.alvo, SHA256Modelo: soma(string(modelo)), Saudavel: !e.falhaSaude}
	return nil
}

func (e *pilha) exigirTrava() {
	e.t.Helper()
	f, err := os.Open(e.trava)
	if err != nil {
		e.t.Fatal(err)
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); !errors.Is(err, syscall.EWOULDBLOCK) {
		e.t.Fatal("transição não ocorreu sob a trava provisionada")
	}
}

func (e *pilha) journal(n int, pendente bool) {
	e.t.Helper()
	a := e.cfg
	j, err := execucao.InspecionarRetrato(a.RaizJournal, a.Alvo, a.AncoraQualificacaoSHA256)
	if err != nil || j.Encerradas != n || (j.Pendente != "") != pendente {
		e.t.Fatalf("journal: encerradas=%d, pendente=%t, erro=%v", j.Encerradas, j.Pendente != "", err)
	}
}

// Compara os bytes observáveis, sem reimplementar o leitor do journal.
func (e *pilha) registrosDoJournal() map[string]string {
	e.t.Helper()
	registros := make(map[string]string)
	raiz := os.DirFS(e.cfg.RaizJournal)
	err := fs.WalkDir(raiz, ".", func(nome string, entrada fs.DirEntry, err error) error {
		if err != nil || entrada.IsDir() {
			return err
		}
		b, err := fs.ReadFile(raiz, nome)
		if err == nil {
			registros[nome] = string(b)
		}
		return err
	})
	if err != nil {
		e.t.Fatal(err)
	}
	return registros
}
