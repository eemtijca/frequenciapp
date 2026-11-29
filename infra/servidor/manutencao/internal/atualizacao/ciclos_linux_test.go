// Exercita a qualificação e a troca em uma pilha sintética sob a trava real.
package atualizacao

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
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
		}
		exigir(t, e.tentar(p, a, time.Now), implantacao.Confirmado, "app_atualizado")
		e.journal(int(ciclo.seq), false)
		if e.partidas != int(ciclo.seq) || e.estado.App.Revisao != p.Modelos.Alvo || e.estado.App.ImagemID != digest(ciclo.alvo) {
			t.Fatal("a troca não serviu a revisão e a imagem qualificadas")
		}
	}
	exigir(t, e.tentar(e.pedido("c", "d", 2), a, time.Now), implantacao.Deferido, "qualificacao_ja_consumida")
	e.journal(2, false)
	if e.partidas != 2 || e.estado.App.Revisao != strings.Repeat("c", 40) {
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

func TestSaudeDivergenteConservaPendenciaSemRepetirTroca(t *testing.T) {
	e, a := prepararPilha(t)
	p := e.pedido("a", "b", 1)
	e.falhaSaude = true
	exigir(t, e.tentar(p, a, time.Now), implantacao.Inconclusivo, "estado_final_nao_confirmado")
	e.journal(0, true)
	exigir(t, e.tentar(p, a, time.Now), implantacao.Inconclusivo, "intencao_pendente")
	if e.partidas != 1 {
		t.Fatal("partida sem confirmação foi repetida")
	}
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
	t             *testing.T
	cfg           execucao.Configuracao
	trava         string
	estado        implantacao.Observacao
	alvo          string
	partidas      int
	falhaSaude    bool
	antesDePartir func()
	transporte    runtimecompose.Executor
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
	return e.estado, nil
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
