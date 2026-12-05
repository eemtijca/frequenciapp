// Decide se uma rotina local pode iniciar no calendário da instalação.
package agenda

import (
	"time"
	_ "time/tzdata" // A decisão usa a mesma base IANA mesmo em uma imagem mínima.
)

var fortaleza, erroFuso = time.LoadLocation("America/Fortaleza")

type Politica struct {
	InicioMinuto, FimMinuto int
	Tentativas              int
	Intervalo               time.Duration
}

type Historico struct {
	Completo, Pausada, Incerto bool
	NoDia                      []Tentativa
}

type Resultado string

const (
	Transitoria Resultado = "transitoria_sem_efeito"
	Recusada    Resultado = "recusada"
	Concluida   Resultado = "concluida"
)

type Tentativa struct {
	Em        time.Time
	Resultado Resultado
}

type Decisao string

const (
	Executar          Decisao = "executar_na_janela"
	Bloqueada         Decisao = "bloqueada"
	ForaDaJanela      Decisao = "fora_da_janela"
	Aguardar          Decisao = "aguardar_intervalo"
	Encerrada         Decisao = "encerrada_no_dia"
	HistoricoInvalido Decisao = "historico_invalido"
	PoliticaInvalida  Decisao = "politica_invalida"
)

// Decidir avalia uma rotina e um dia civil de Fortaleza por vez. A rotina só
// conta como transitória quando o journal prova ausência de efeito. A decisão
// não substitui a conferência repetida sob a trava nem autoriza escrita.
func Decidir(p Politica, agora time.Time, h Historico) Decisao {
	if erroFuso != nil || agora.IsZero() || p.InicioMinuto < 0 || p.FimMinuto > 1440 || p.InicioMinuto >= p.FimMinuto ||
		p.Tentativas < 1 || p.Tentativas > 8 || p.Intervalo < time.Minute || p.Intervalo > 24*time.Hour {
		return PoliticaInvalida
	}
	if h.Pausada || h.Incerto {
		return Bloqueada
	}
	if !h.Completo || len(h.NoDia) > p.Tentativas {
		return HistoricoInvalido
	}
	dia := agora.In(fortaleza)
	var anterior time.Time
	encerrada := false
	for _, t := range h.NoDia {
		local := t.Em.In(fortaleza)
		minuto := local.Hour()*60 + local.Minute()
		if t.Em.IsZero() || t.Em.After(agora) || local.Year() != dia.Year() || local.YearDay() != dia.YearDay() ||
			minuto < p.InicioMinuto || minuto >= p.FimMinuto || encerrada ||
			(!anterior.IsZero() && (!t.Em.After(anterior) || t.Em.Sub(anterior) < p.Intervalo)) {
			return HistoricoInvalido
		}
		switch t.Resultado {
		case Recusada, Concluida:
			encerrada = true
		case Transitoria:
		default:
			return HistoricoInvalido
		}
		anterior = t.Em
	}
	minuto := dia.Hour()*60 + dia.Minute()
	if minuto < p.InicioMinuto || minuto >= p.FimMinuto {
		return ForaDaJanela
	}
	if encerrada || len(h.NoDia) == p.Tentativas {
		return Encerrada
	}
	if !anterior.IsZero() && agora.Sub(anterior) < p.Intervalo {
		return Aguardar
	}
	return Executar
}
