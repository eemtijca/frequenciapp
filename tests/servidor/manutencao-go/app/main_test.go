// Exercita a saúde estrita e o relatório da fixture com leitura sintética, sem SQL.
package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"
)

func TestSaudeERelatorioSinteticos(t *testing.T) {
	const rev = "0123456789012345678901234567890123456789"
	for _, tc := range []struct {
		nome, modo, rota string
		prova, relatorio bool
		codigo           int
	}{
		{"primeiro pai estrito", "primeiro-pai", "/api/saude", true, false, 200},
		{"primeiro pai sem prova", "primeiro-pai", "/api/saude", false, false, 503},
		{"relatório primeiro pai", "primeiro-pai", "/api/qa/postgres", true, true, 200},
		{"relatório sem prova", "primeiro-pai", "/api/qa/postgres", false, false, 503},
		{"saúde histórica", "1", "/api/saude", true, true, 200},
		{"saúde histórica sem prova", "1", "/api/saude", false, false, 503},
		{"relatório histórico", "1", "/api/qa/postgres", true, true, 200},
		{"saúde sem SQL", "", "/api/saude", false, false, 200},
		{"sem relatório fora do modo SQL", "", "/api/qa/postgres", false, false, 404},
	} {
		t.Run(tc.nome, func(t *testing.T) {
			chamadas := 0
			h := rotasApp(rev, tc.modo, func(context.Context, string) *provaSQL {
				chamadas++
				if tc.prova {
					return &provaSQL{Testemunha: "id-sintetico", Migracoes: 2}
				}
				return nil
			})
			w := httptest.NewRecorder()
			h.ServeHTTP(w, httptest.NewRequest("GET", tc.rota, nil))
			if w.Code != tc.codigo {
				t.Fatalf("status = %d, esperado %d", w.Code, tc.codigo)
			}
			if chamadas != map[bool]int{true: 1}[tc.modo != ""] {
				t.Fatal("a rota não preservou a consulta de prontidão")
			}
			if tc.codigo == 404 {
				return
			}
			if w.Header().Get("Content-Type") != "application/json" || w.Header().Get("Cache-Control") != "no-store" {
				t.Fatal("cabeçalhos JSON ou de cache divergentes")
			}
			var corpo map[string]json.RawMessage
			if json.Unmarshal(w.Body.Bytes(), &corpo) != nil || string(corpo["commit"]) != `"`+rev+`"` || string(corpo["versao"]) != `"sintetica"` ||
				string(corpo["ok"]) != map[bool]string{true: "true", false: "false"}[tc.codigo == 200] {
				t.Fatal("campos básicos da saúde divergentes")
			}
			if !tc.relatorio {
				if len(corpo) != 3 {
					t.Fatal("a resposta estrita deve conter apenas ok, commit e versao")
				}
				return
			}
			var prova provaSQL
			if len(corpo) != 4 || json.Unmarshal(corpo["postgres"], &prova) != nil || prova.Testemunha != "id-sintetico" || prova.Migracoes != 2 {
				t.Fatal("relatório PostgreSQL sintético divergente")
			}
		})
	}
}
