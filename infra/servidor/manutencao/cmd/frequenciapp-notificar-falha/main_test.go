// Exercita o contrato de journal e webhook em um servidor local sintético.
package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestNotificaFalhaComJSONSemExporURL(t *testing.T) {
	const segredo = "token-do-ensaio"
	servidor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" || r.URL.RawQuery != "token="+segredo {
			t.Errorf("requisição inesperada: %s %s", r.Method, r.URL.Path)
		}
		var corpo map[string]string
		if err := json.NewDecoder(r.Body).Decode(&corpo); err != nil {
			t.Errorf("JSON inválido: %v", err)
		}
		if len(corpo) != 4 || corpo["status"] != "falha" || corpo["unidade"] != "agenda_.service" ||
			corpo["mensagem"] != "_"+strings.Repeat("a", 199) || corpo["host"] != "host_teste" {
			t.Errorf("corpo inesperado: %v", corpo)
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer servidor.Close()

	arquivo := filepath.Join(t.TempDir(), "ops.env")
	conteudo := "IGNORAR=$(exit 99)\r\n  NOTIFICAR_URL='" + servidor.URL + "/falha?token=" + segredo + "'\r\nNOTIFICAR_URL=http://[\r\n"
	if err := os.WriteFile(arquivo, []byte(conteudo), 0600); err != nil {
		t.Fatal(err)
	}
	var journal bytes.Buffer
	ambiente := map[string]string{"OPS_ENV_FILE": arquivo}
	executar([]string{"agenda\n.service", `"` + strings.Repeat("a", 210)}, func(chave string) string {
		return ambiente[chave]
	}, func() (string, error) { return "host\tteste", nil }, &journal)

	texto := journal.String()
	if !strings.Contains(texto, "<3>Falha em agenda_.service:") || !strings.Contains(texto, "<6>Notificacao HTTP enviada") || strings.Contains(texto, segredo) {
		t.Fatalf("journal inesperado: %q", texto)
	}
}

func TestFalhaLocalSemWebhookEComURLInvalida(t *testing.T) {
	for _, caso := range []struct{ nome, url, aviso string }{
		{"sem URL", "", ""},
		{"esquema inválido", "file:///segredo-do-ensaio", "NOTIFICAR_URL invalida"},
		{"sem host", "https:///segredo-do-ensaio", "NOTIFICAR_URL invalida"},
		{"quebra de linha", "https://localhost/segredo-do-ensaio\n", "NOTIFICAR_URL invalida"},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			var journal bytes.Buffer
			ambiente := map[string]string{"OPS_ENV_FILE": filepath.Join(t.TempDir(), "ausente"), "NOTIFICAR_URL": caso.url}
			executar(nil, func(chave string) string { return ambiente[chave] }, func() (string, error) {
				t.Fatal("hostname consultado sem webhook válido")
				return "", nil
			}, &journal)
			texto := journal.String()
			const local = "<3>Falha em unidade-desconhecida: falha na execucao.\n"
			if !strings.HasPrefix(texto, local) || strings.Contains(texto, "segredo-do-ensaio") ||
				(caso.aviso == "" && texto != local) || (caso.aviso != "" && !strings.Contains(texto, caso.aviso)) {
				t.Fatalf("journal inesperado: %q", texto)
			}
		})
	}
}

func TestWebhookSemReenvioEmRedirecionamentoOuErro(t *testing.T) {
	var recebidas atomic.Int32
	servidor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		recebidas.Add(1)
		if r.URL.Path == "/redirect" {
			http.Redirect(w, r, "/outro", http.StatusTemporaryRedirect)
			return
		}
		http.Error(w, "segredo-do-corpo", http.StatusServiceUnavailable)
	}))
	defer servidor.Close()

	for _, rota := range []string{"/redirect", "/erro"} {
		var journal bytes.Buffer
		recebidas.Store(0)
		executar([]string{"backup.service"}, func(chave string) string {
			if chave == "NOTIFICAR_URL" {
				return servidor.URL + rota + "?token=segredo-da-url"
			}
			return ""
		}, func() (string, error) { return "host", nil }, &journal)
		texto := journal.String()
		if recebidas.Load() != 1 || !strings.Contains(texto, "<4>Nao foi possivel enviar") || strings.Contains(texto, "segredo-") {
			t.Fatalf("requisições: %d; journal: %q", recebidas.Load(), texto)
		}
	}
}

func TestWebhookRespeitaLimiteTotal(t *testing.T) {
	liberar := make(chan struct{})
	servidor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-liberar:
		}
	}))
	defer func() {
		close(liberar)
		servidor.Close()
	}()

	inicio := time.Now()
	var journal bytes.Buffer
	executar([]string{"backup.service"}, func(chave string) string {
		if chave == "NOTIFICAR_URL" {
			return servidor.URL
		}
		return ""
	}, func() (string, error) { return "host", nil }, &journal)
	decorrido := time.Since(inicio)
	if decorrido < 9*time.Second || decorrido >= 14*time.Second || !strings.Contains(journal.String(), "<4>Nao foi possivel enviar") {
		t.Fatalf("timeout inesperado: %v; journal: %q", decorrido, journal.String())
	}
}
