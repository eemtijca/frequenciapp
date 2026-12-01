// Verifica a observação privada com leituras sintéticas, sem Engine ou PostgreSQL.
package runtimecompose

import (
	"context"
	"encoding/json"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/implantacao"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

func TestDDLPrimeiroPaiObservacaoRestrita(t *testing.T) {
	if os.Geteuid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA {
		t.Skip("canal de teste exige UID e GID 1000")
	}
	for _, nome := range []string{"base relida depois do DDL", "digest de outra prova", "cancelamento", "alvo antes da partida", "pedido com modelo"} {
		t.Run(nome, func(t *testing.T) {
			e := prepararEnsaio(t)
			d := e.p.Plano.Dados()
			pin := e.prova.Base.Engine.Socket
			ctx, encerrar := context.WithTimeout(t.Context(), 5*time.Second)
			defer encerrar()
			pedido, cancelar := context.WithCancel(ctx)
			defer cancelar()
			var leituras, efeitos int
			sha := id("a")
			base := []lote.Registro{{Nome: historicaPrimeiroPaiQA, SHA256: id("1"), Completa: true}}
			aditivo := lote.Registro{Nome: aditivaPrimeiroPaiQA, SHA256: id("2"), Completa: true}
			historicos := [][]lote.Registro{base, slices.Concat(base, []lote.Registro{aditivo})}
			s := supervisorPartidaPrimeiroPaiQA{engine: pin, modelo: d.SHA256ModeloAlvo,
				conferirSocket:  func(_ context.Context, p observador.SocketEsperado) error { return p.Conferir() },
				fixar:           func(context.Context, int32, string, string) error { efeitos++; return errAtorPrimeiroPaiQA },
				conferirPartida: func(context.Context, int32, string, string) error { efeitos++; return errAtorPrimeiroPaiQA },
				partir:          func(context.Context) error { efeitos++; return errAtorPrimeiroPaiQA },
				observar: func(ctx context.Context, f FaseAditiva) (RetratoAditivo, error) {
					leituras++
					if f != ObservarAppBase || leituras > len(historicos) {
						return RetratoAditivo{}, errObservacaoPrimeiroPaiQA
					}
					digest := sha
					if nome == "digest de outra prova" {
						digest = id("b")
					}
					if nome == "cancelamento" {
						cancelar()
						<-ctx.Done()
						return RetratoAditivo{}, ctx.Err()
					}
					r := implantacao.Observacao{Identidade: e.p.Identidade, App: e.p.AppBase,
						ImagemCandidataID: e.prova.Evidencia.ImagemAlvoID, Historico: historicos[leituras-1]}
					return RetratoAditivo{Fase: f, ProvaSHA256: digest, Estado: r}, nil
				},
			}
			pai, filho, err := parAtorPrimeiroPaiQA()
			if err != nil {
				t.Fatal(err)
			}
			defer pai.Close()
			c, err := abrirCanalAtorQA(filho)
			_ = filho.Close()
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			fim := make(chan error, 1)
			go func() { fim <- s.servir(ctx, pai) }()
			a := &executorAtorPrimeiroPaiQA{canal: c, engine: pin, manifesto: s.modelo}
			r := runtime{prova: e.prova, executor: a, observarAditiva: a.observar, provaAditivaSHA256: sha}
			esperadas := 0
			switch nome {
			case "base relida depois do DDL":
				esperadas = 2
				for _, h := range historicos {
					estado, err := r.Observar(pedido, e.p.Plano)
					if err != nil || !slices.Equal(estado.Historico, h) || estado.App != e.p.AppBase {
						t.Fatal("a mesma instância precisa devolver o histórico recém-lido")
					}
				}
			case "digest de outra prova", "cancelamento":
				esperadas = 1
				if _, err := r.Observar(pedido, e.p.Plano); err == nil || r.AplicarApp(ctx, implantacao.Partida{}) == nil {
					t.Fatal("retrato sem vínculo ou cancelado autorizou a partida")
				}
			case "alvo antes da partida":
				if _, err := a.observar(ctx, ObservarAppAlvo); err == nil {
					t.Fatal("alvo consultado antes da partida")
				}
			case "pedido com modelo":
				b, err := json.Marshal(quadroAtorPrimeiroPaiQA{Acao: "observar", Fase: ObservarAppBase, ModeloSHA256: d.SHA256ModeloBase})
				if err != nil {
					t.Fatal(err)
				}
				if _, err := c.Write(b); err != nil {
					t.Fatal(err)
				}
				if n, _ := c.Read(make([]byte, 1)); n != 0 {
					t.Fatal("pedido com campo da partida retornou evidência")
				}
			}
			_ = c.Close()
			encerrar()
			if err := <-fim; err == nil || efeitos != 0 || leituras != esperadas {
				t.Fatalf("leituras=%d efeitos=%d erro=%v", leituras, efeitos, err)
			}
			e.exigirJournal(t, 0, false)
		})
	}
}
