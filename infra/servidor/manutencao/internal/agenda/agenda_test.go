// Verifica elegibilidade por janela, histórico conclusivo e limite de tentativas.
package agenda_test

import (
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/agenda"
)

func TestJanelaFortalezaNaoRepeteConclusaoNemAtrasaParaForaDaJanela(t *testing.T) {
	p := agenda.Politica{InicioMinuto: 150, FimMinuto: 210, Tentativas: 2, Intervalo: 15 * time.Minute}
	instante := func(hora, minuto int) time.Time { return time.Date(2026, 11, 29, hora, minuto, 0, 0, time.UTC) }
	casos := []struct {
		nome   string
		agora  time.Time
		h      agenda.Historico
		motivo agenda.Decisao
	}{
		{"antes", instante(5, 29), agenda.Historico{Completo: true}, agenda.ForaDaJanela},
		{"inicio", instante(5, 30), agenda.Historico{Completo: true}, agenda.Executar},
		{"fim", instante(6, 30), agenda.Historico{Completo: true}, agenda.ForaDaJanela},
		{"ausente", instante(5, 30), agenda.Historico{}, agenda.HistoricoInvalido},
		{"incerto", instante(5, 30), agenda.Historico{Completo: true, Incerto: true}, agenda.Bloqueada},
		{"pausada", instante(5, 30), agenda.Historico{Completo: true, Pausada: true}, agenda.Bloqueada},
		{"espera", instante(5, 44), agenda.Historico{Completo: true, NoDia: []agenda.Tentativa{{Em: instante(5, 30), Resultado: agenda.Transitoria}}}, agenda.Aguardar},
		{"retenta", instante(5, 45), agenda.Historico{Completo: true, NoDia: []agenda.Tentativa{{Em: instante(5, 30), Resultado: agenda.Transitoria}}}, agenda.Executar},
		{"concluida", instante(5, 45), agenda.Historico{Completo: true, NoDia: []agenda.Tentativa{{Em: instante(5, 30), Resultado: agenda.Concluida}}}, agenda.Encerrada},
		{"recusada", instante(5, 45), agenda.Historico{Completo: true, NoDia: []agenda.Tentativa{{Em: instante(5, 30), Resultado: agenda.Recusada}}}, agenda.Encerrada},
		{"limite", instante(6, 10), agenda.Historico{Completo: true, NoDia: []agenda.Tentativa{{Em: instante(5, 30), Resultado: agenda.Transitoria}, {Em: instante(5, 45), Resultado: agenda.Transitoria}}}, agenda.Encerrada},
		{"futuro", instante(5, 45), agenda.Historico{Completo: true, NoDia: []agenda.Tentativa{{Em: instante(5, 46), Resultado: agenda.Transitoria}}}, agenda.HistoricoInvalido},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			if got := agenda.Decidir(p, caso.agora, caso.h); got != caso.motivo {
				t.Fatalf("decisão=%q, esperada=%q", got, caso.motivo)
			}
		})
	}
}
