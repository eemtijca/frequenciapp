// Serve a revisão compilada e, na troca com DDL, lê o PostgreSQL descartável.
package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"time"
)

var revisao string  // Fixada na compilação, não herdada do Compose.
var postgres string // Seleciona a receita SQL compilada da fixture hospedada.

type provaSQL struct {
	Banco, OID, Inicio, Usuario, Servidor, Cliente, Testemunha string
	Migracoes                                                  int
}

func consultarPostgres(ctx context.Context, dsn string) *provaSQL {
	banco := "qa_socket"
	if postgres == "primeiro-pai" {
		banco = "qa_primeiro_pai"
	}
	u, err := url.Parse(dsn)
	if err != nil || u.Scheme != "postgresql" || u.User == nil || u.User.Username() != "qa_app" ||
		u.EscapedPath() != "/"+banco || u.Port() != "5432" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return nil
	}
	// A qualificação Compose exige o alias db; o cliente real usa somente
	// o endereço fixo do banco verificado pelo provisionador, sem abrir DNS.
	host := u.Hostname()
	if postgres == "primeiro-pai" {
		if host != "db" {
			return nil
		}
		host = "172.31.123.2"
	}
	ip, err := netip.ParseAddr(host)
	senha, _ := u.User.Password()
	if err != nil || !ip.Is4() || (!ip.IsPrivate() && !ip.IsLoopback()) || len(senha) != 48 {
		return nil
	}
	if _, err := hex.DecodeString(senha); err != nil {
		return nil
	}
	ctx, cancelar := context.WithTimeout(ctx, 800*time.Millisecond)
	defer cancelar()
	const sql = `SELECT json_build_object('Banco',current_database(),'OID',(SELECT oid::text FROM pg_database WHERE datname=current_database()),
	 'Inicio',(extract(epoch FROM pg_postmaster_start_time())*1000000)::bigint::text,'Usuario',session_user,
	 'Servidor',host(inet_server_addr()),'Cliente',host(inet_client_addr()),'Testemunha',id,
	 'Migracoes',(SELECT count(*) FROM public._prisma_migrations))
	 FROM public.series WHERE nome='QA testemunha Go' AND ordem=1;`
	c := exec.CommandContext(ctx, "/usr/lib/postgresql/17/bin/psql", "-XwqAt", "-v", "ON_ERROR_STOP=1", "-c", "BEGIN READ ONLY;", "-c", sql, "-c", "ROLLBACK;")
	// Sem credencial nos argumentos, resolução de nomes, configuração herdada ou fallback de autenticação.
	c.Env = []string{"LC_ALL=C", "HOME=/nonexistent", "PGHOSTADDR=" + ip.String(), "PGPORT=5432", "PGDATABASE=" + banco,
		"PGUSER=qa_app", "PGPASSWORD=" + senha, "PGPASSFILE=/dev/null", "PGREQUIREAUTH=scram-sha-256", "PGSSLMODE=disable",
		"PGGSSENCMODE=disable", "PGOPTIONS=-c statement_timeout=600 -c search_path=pg_catalog"}
	var prova provaSQL
	b, err := c.Output()
	if err != nil || len(b) > 4096 || json.Unmarshal(b, &prova) != nil || prova.Banco != banco || prova.Usuario != "qa_app" ||
		prova.Servidor != ip.String() || prova.Cliente == "" || prova.OID == "" || prova.Inicio == "" || prova.Testemunha == "" || prova.Migracoes <= 0 {
		return nil
	}
	return &prova
}

func main() {
	if len(revisao) != 40 {
		os.Exit(1)
	}
	if len(os.Args) == 2 && os.Args[1] == "sondar" {
		ctx, cancelar := context.WithTimeout(context.Background(), time.Second)
		defer cancelar()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://127.0.0.1:3000/api/saude", nil)
		if err != nil {
			os.Exit(1)
		}
		cliente := http.Client{Transport: &http.Transport{}}
		r, err := cliente.Do(req)
		if err != nil {
			os.Exit(1)
		}
		_ = r.Body.Close()
		if r.StatusCode != http.StatusOK {
			os.Exit(1)
		}
		return
	}
	s := http.Server{Addr: "0.0.0.0:3000", Handler: rotasApp(revisao, postgres, consultarPostgres), ReadHeaderTimeout: time.Second}
	if s.ListenAndServe() != nil {
		os.Exit(1)
	}
}

func rotasApp(revisao, postgres string, consultar func(context.Context, string) *provaSQL) http.Handler {
	h := http.NewServeMux()
	usaSQL := postgres == "1" || postgres == "primeiro-pai"
	responder := func(relatorio bool) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "no-store")
			dados := map[string]any{"ok": true, "versao": "sintetica", "commit": revisao}
			if usaSQL {
				prova := consultar(r.Context(), os.Getenv("DATABASE_URL"))
				if prova == nil {
					dados["ok"] = false
					w.WriteHeader(http.StatusServiceUnavailable)
				} else if relatorio {
					dados["postgres"] = prova
				}
			}
			_ = json.NewEncoder(w).Encode(dados)
		}
	}
	// Só o modo histórico mantém o relatório também na resposta de saúde.
	h.HandleFunc("GET /api/saude", responder(postgres == "1"))
	if usaSQL {
		h.HandleFunc("GET /api/qa/postgres", responder(true))
	}
	return h
}
