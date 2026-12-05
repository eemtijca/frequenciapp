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
var postgres string // Só a variante --troca-ddl exige SQL na saúde.

type provaSQL struct {
	Banco, OID, Inicio, Usuario, Servidor, Cliente, Testemunha string
	Migracoes                                                  int
}

func consultarPostgres(ctx context.Context, dsn string) *provaSQL {
	u, err := url.Parse(dsn)
	if err != nil || u.Scheme != "postgresql" || u.User == nil || u.User.Username() != "qa_app" ||
		u.EscapedPath() != "/qa_socket" || u.Port() != "5432" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return nil
	}
	ip, err := netip.ParseAddr(u.Hostname())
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
	c.Env = []string{"LC_ALL=C", "HOME=/nonexistent", "PGHOSTADDR=" + ip.String(), "PGPORT=5432", "PGDATABASE=qa_socket",
		"PGUSER=qa_app", "PGPASSWORD=" + senha, "PGPASSFILE=/dev/null", "PGREQUIREAUTH=scram-sha-256", "PGSSLMODE=disable",
		"PGGSSENCMODE=disable", "PGOPTIONS=-c statement_timeout=600 -c search_path=pg_catalog"}
	var prova provaSQL
	b, err := c.Output()
	if err != nil || len(b) > 4096 || json.Unmarshal(b, &prova) != nil || prova.Banco != "qa_socket" || prova.Usuario != "qa_app" ||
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
	h := http.NewServeMux()
	h.HandleFunc("GET /api/saude", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		dados := map[string]any{"ok": true, "versao": "sintetica", "commit": revisao}
		if postgres == "1" {
			prova := consultarPostgres(r.Context(), os.Getenv("DATABASE_URL"))
			if prova == nil {
				dados["ok"] = false
				w.WriteHeader(http.StatusServiceUnavailable)
			} else {
				dados["postgres"] = prova
			}
		}
		_ = json.NewEncoder(w).Encode(dados)
	})
	s := http.Server{Addr: "0.0.0.0:3000", Handler: h, ReadHeaderTimeout: time.Second}
	if s.ListenAndServe() != nil {
		os.Exit(1)
	}
}
