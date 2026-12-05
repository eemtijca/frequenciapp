// Exercita a admissão one-shot da transição composta sem tocar no banco ou no Engine.
package atualizacao

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/execucao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/runtimecompose"
)

func TestDecisaoCompostaNaoCaiNaTrocaDoApp(t *testing.T) {
	for _, caso := range []struct {
		motivo             string
		comDDL, transicao  bool
		primeiroPaiDiverge bool
	}{
		{motivo: "migracao_sem_troca_integrada", comDDL: true},
		{motivo: "prova_da_transicao_nao_confirmada", comDDL: true, transicao: true},
		{motivo: "primeiro_pai_divergente", comDDL: true, transicao: true, primeiroPaiDiverge: true},
		{motivo: "transicao_sem_migracoes", transicao: true},
	} {
		t.Run(caso.motivo, func(t *testing.T) {
			e, a := prepararPilha(t)
			p := e.pedido("a", "b", 1)
			if caso.comDDL {
				p.Troca.MigracoesAlvo.Entradas = append(p.Troca.MigracoesAlvo.Entradas, entradas("20261102000000_nova", "ALTER TABLE ensaio ADD COLUMN nota integer;")...)
			}
			if caso.primeiroPaiDiverge {
				p.Troca.MigracoesAlvo.PrimeiroPai = p.Modelos.Alvo
			}
			if caso.transicao {
				p.Transicao = &implantacao.Transicao{}
				p.Transicao.Plano.Vinculo.AlvoOperacional = p.Troca.AlvoOperacional
			}
			a.Motor.ConferirLegado = func(context.Context) (string, error) {
				t.Fatal("recusa de admissão alcançou a autoridade operacional")
				return "", nil
			}
			exigir(t, Executar(t.Context(), p, a, runtimecompose.Configuracao{Executor: e}), implantacao.Deferido, caso.motivo)
			e.journal(0, false)
			if e.partidas != 0 || e.estado.App.Revisao != p.Modelos.Base {
				t.Fatal("recusa da transição alterou o app")
			}
		})
	}
}

func TestJanelaCompostaLimitaEfeitosSemImpedirDesfechoObservado(t *testing.T) {
	for _, caso := range []struct {
		nome               string
		fechadaAntes       bool
		falhaPartida       bool
		partidas           int
		permiteConferencia bool
	}{
		{nome: "fechada antes dos efeitos", fechadaAntes: true},
		{nome: "partida incerta", falhaPartida: true, partidas: 1},
		{nome: "partida concluída", partidas: 1, permiteConferencia: true},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			agora := time.Date(2026, 11, 29, 7, 30, 0, 0, time.UTC)
			a := agendaAberta()
			a.Janela.InicioMinuto, a.Janela.FimMinuto = 240, 285
			alvo := hex64("9")
			legado := alvo
			partidas := 0
			g := &partidaConferida{
				alvo:           alvo,
				decidir:        func() agenda.Decisao { return agenda.Decidir(a.Janela, agora, a.HistoricoAgenda) },
				conferirLegado: func(context.Context) (string, error) { return legado, nil },
				Executor: partidaSintetica{aplicar: func() error {
					partidas++
					agora = agora.Add(15 * time.Minute)
					if caso.falhaPartida {
						return execucao.ErrIncerta
					}
					return nil
				}},
			}
			ctx := t.Context()
			if caso.fechadaAntes {
				agora = agora.Add(15 * time.Minute)
			}
			if _, err := g.conferir(ctx); (err != nil) != caso.fechadaAntes {
				t.Fatalf("conferência antes dos efeitos: %v", err)
			}
			partir := func() error { return g.ExecutarCompose(ctx, observador.SocketEsperado{}, implantacao.Partida{}) }
			if err := partir(); (err != nil) != (caso.fechadaAntes || caso.falhaPartida) || partidas != caso.partidas {
				t.Fatalf("entrega ao executor: partidas=%d, erro=%v", partidas, err)
			}
			got, err := g.conferir(ctx)
			if (err == nil && got == alvo) != caso.permiteConferencia {
				t.Fatalf("conferência fora da janela após tentativa: %v", err)
			}
			legado = ""
			if _, err := g.conferir(ctx); !errors.Is(err, execucao.ErrLegado) {
				t.Fatal("a conferência final dispensou a autoridade de legado")
			}
			legado = alvo
			if err := partir(); err == nil || partidas != caso.partidas {
				t.Fatal("a guarda entregou outra partida fora da janela")
			}
		})
	}
}

type partidaSintetica struct {
	runtimecompose.Executor
	aplicar func() error
}

func (p partidaSintetica) ExecutarCompose(context.Context, observador.SocketEsperado, implantacao.Partida) error {
	return p.aplicar()
}
