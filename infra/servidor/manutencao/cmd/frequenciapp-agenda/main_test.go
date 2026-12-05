// Confere a janela de indicadores quando a rodada cruza o limite de cinco minutos.
package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestAgendaConservaJanelaEntreRequisicoes(t *testing.T) {
	var notificacoesExecutadas atomic.Bool
	servidor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/notificacoes/agenda":
			notificacoesExecutadas.Store(true)
		case "/api/indicadores/agenda":
			if !notificacoesExecutadas.Load() || r.URL.RawQuery != "janela=2026-12-02T02%3A55%3A00.000Z" {
				t.Errorf("ordem ou janela divergente: %q", r.URL.RawQuery)
				w.WriteHeader(http.StatusBadRequest)
			}
		default:
			t.Errorf("rota não esperada: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer servidor.Close()

	local := time.FixedZone("Fortaleza", -3*60*60)
	inicio := time.Date(2026, 12, 1, 23, 59, 59, 999_000_000, local)
	relogio := func() time.Time {
		if notificacoesExecutadas.Load() {
			return inicio.Add(time.Millisecond)
		}
		return inicio
	}
	ambiente := map[string]string{
		"AGENDA_URL": servidor.URL, "AGENDA_PLANILHAS": "false", "CRON_SECRET": "sintetico",
	}
	if status := executar(func(nome string) (string, bool) {
		valor, presente := ambiente[nome]
		return valor, presente
	}, relogio, io.Discard, io.Discard); status != 0 {
		t.Fatalf("status = %d", status)
	}
}
