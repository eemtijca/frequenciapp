// Prova o executor e seus efeitos em um PostgreSQL 17 descartável.

//go:build migrador_pg17

package migrador_test

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
)

const ferramentas = "/usr/lib/postgresql/17/bin/"
const porta = 55432
const baseEsperada = `[["alunos", [["id", "integer", false, "", "", null]]]]`
const alvoEsperado = `[["alunos", [["id", "integer", false, "", "", null], ["nota", "text", false, "", "", null], ["ativo", "boolean", false, "", "", null]]]]`
const nomeOutra = "20261103010000_outra"
const sqlOutra = `ALTER TABLE ONLY "alunos" ADD COLUMN "ativo" BOOLEAN;`

func ler(t *testing.T, nome string) string {
	t.Helper()
	b, e := os.ReadFile(nome)
	if e != nil {
		t.Fatal(e)
	}
	return string(b)
}

func exigirIsolamento(t *testing.T) {
	t.Helper()
	rede, e := os.Readlink("/proc/self/ns/net")
	host := os.Getenv("FA_MIGRADOR_REDE_HOST")
	if e != nil || host == "" || host == rede || os.Getuid() != os.Geteuid() || os.Geteuid() == 0 {
		t.Fatal("Namespace e UID de ensaio não comprovados.")
	}
	status := ler(t, "/proc/self/status")
	if !strings.Contains(status, "\nNoNewPrivs:\t1\n") || !strings.Contains(status, "\nCapEff:\t0000000000000000\n") {
		t.Fatal("Processo de ensaio com privilégios.")
	}
	if !strings.HasPrefix(strings.TrimSpace(ler(t, "/proc/net/dev")), "Inter-") {
		t.Fatal("Não foi possível ler as interfaces.")
	}
	interfaces := strings.Split(strings.TrimSpace(ler(t, "/proc/net/dev")), "\n")
	if len(interfaces) != 3 || !strings.HasPrefix(strings.TrimSpace(interfaces[2]), "lo:") || len(strings.Fields(ler(t, "/proc/net/route"))) != 11 {
		t.Fatal("Interfaces ou rotas não isoladas.")
	}
	for _, nome := range []string{"/proc/net/tcp", "/proc/net/tcp6", "/proc/net/unix"} {
		if len(strings.Split(strings.TrimSpace(ler(t, nome)), "\n")) != 1 {
			t.Fatal("Socket anterior ao ensaio.")
		}
	}
	for _, nome := range []string{"/tmp", "/run", "/dev/shm"} {
		var m syscall.Statfs_t
		if syscall.Statfs(nome, &m) != nil || m.Type != 0x01021994 {
			t.Fatal("Escrita fora de tmpfs.")
		}
	}
	if os.TempDir() != "/tmp" {
		t.Fatal("Diretório temporário diferente do tmpfs.")
	}
	for _, nome := range []string{"/run/docker.sock", "/var/run/docker.sock", "/home/ubuntu", "/opt/frequenciapp"} {
		if _, e := os.Stat(nome); !os.IsNotExist(e) {
			t.Fatal("Recurso externo ao ensaio.")
		}
	}
	for _, nome := range []string{"DIRECT_URL", "DATABASE_URL", "PGHOST", "PGPASSWORD", "PGSERVICE", "PGOPTIONS"} {
		if _, ok := os.LookupEnv(nome); ok {
			t.Fatal("Ambiente de conexão herdado.")
		}
	}
}

func comando(t *testing.T, exe string, args ...string) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, ferramentas+exe, args...)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=/tmp", "LC_ALL=C", "TZ=UTC"}
	b, e := cmd.CombinedOutput()
	if e != nil {
		t.Fatalf("%s: %v: %s", exe, e, b)
	}
	return strings.TrimSpace(string(b))
}

func TestExecutorPostgres17(t *testing.T) {
	exigirIsolamento(t)
	dir := t.TempDir()
	data, socket, auth := filepath.Join(dir, "data"), filepath.Join(dir, "socket"), filepath.Join(dir, "autorizacao")
	for _, p := range []string{socket, auth} {
		if e := os.Mkdir(p, 0700); e != nil {
			t.Fatal(e)
		}
	}
	comando(t, "initdb", "-D", data, "-U", "ensaio", "--encoding=UTF8", "--locale=C", "--auth-local=peer", "--auth-host=trust")
	fecharBanco := false
	t.Cleanup(func() {
		if !fecharBanco {
			return
		}
		comando(t, "pg_ctl", "-D", data, "-w", "-t", "8", "stop", "-m", "fast")
		cmd := exec.Command(ferramentas+"pg_ctl", "-D", data, "status")
		if e := cmd.Run(); e == nil || cmd.ProcessState.ExitCode() != 3 {
			t.Fatal("Postmaster não comprovado como parado.")
		}
		for _, p := range []string{filepath.Join(data, "postmaster.pid"), filepath.Join(socket, ".s.PGSQL."+strconv.Itoa(porta))} {
			if _, e := os.Lstat(p); !os.IsNotExist(e) {
				t.Fatal("PID ou socket após parada.")
			}
		}
		t.Log("Postmaster recolhido; pidfile e socket ausentes.")
	})
	fecharBanco = true
	comando(t, "pg_ctl", "-D", data, "-w", "-t", "8", "-l", filepath.Join(dir, "postgres.log"), "-o", fmt.Sprintf("-p %d -k %s -c listen_addresses='' -c unix_socket_permissions=0700 -c shared_buffers=12MB", porta, socket), "start")
	sql := func(banco, query string) string {
		t.Helper()
		return comando(t, "psql", "-XwqAt", "-v", "ON_ERROR_STOP=1", "-h", socket, "-p", strconv.Itoa(porta), "-U", "ensaio", "-d", banco, "-c", query)
	}
	identidade := sql("postgres", `SELECT current_setting('server_version_num'),current_user,inet_server_addr() IS NULL,current_setting('data_directory'),current_setting('listen_addresses')=''`)
	if !strings.HasPrefix(identidade, "17") || !strings.HasSuffix(identidade, "|ensaio|t|"+data+"|t") {
		t.Fatalf("Identidade de ensaio divergente: %q", identidade)
	}
	pid := strings.SplitN(ler(t, filepath.Join(data, "postmaster.pid")), "\n", 2)[0]
	processo, e := os.Readlink("/proc/" + pid + "/exe")
	if e != nil || processo != ferramentas+"postgres" {
		t.Fatalf("Postmaster não comprovado: %s, %v", processo, e)
	}
	t.Logf("PostgreSQL %s, socket privado em tmpfs.", strings.SplitN(identidade, "|", 2)[0])
	sql("postgres", `CREATE DATABASE qa TEMPLATE template0`)
	c := migrador.Destino{PSQL: ferramentas + "psql", Socket: socket, Porta: porta, Banco: "qa", Usuario: "ensaio"}
	raiz, e := os.OpenRoot(auth)
	if e != nil {
		t.Fatal(e)
	}
	defer raiz.Close()
	t.Run("transicao_real", func(t *testing.T) { testarTransicaoReal(t, c, raiz, sql) })
	p := pedido()
	p.Autorizacao = raiz
	p.Aprovacao.ImpressaoBase = hash(baseEsperada)
	p.Aprovacao.ImpressaoAlvo = hash(alvoEsperado)
	p.Aprovacao.Novas = append(p.Aprovacao.Novas, migrador.Migracao{Nome: nomeOutra, SHA256: hash(sqlOutra)})
	p.Arquivos = append(p.Arquivos, migrador.Arquivo{Nome: nomeOutra, SQL: sqlOutra})
	if e = json.Unmarshal([]byte(sql("qa", `SELECT json_build_object('Cluster',(SELECT system_identifier::text FROM pg_control_system()), 'Banco',current_database(), 'BancoOID',(SELECT oid::text FROM pg_database WHERE datname=current_database()), 'Schema','public','SchemaOID','public'::regnamespace::oid::text,'Usuario',current_user)`)), &p.Aprovacao.Identidade); e != nil {
		t.Fatal(e)
	}
	sql("qa", sqlBase+`INSERT INTO alunos VALUES (42);
  CREATE TABLE _prisma_migrations (
   id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz,
   migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz,
   started_at timestamptz NOT NULL, applied_steps_count integer NOT NULL);
  INSERT INTO _prisma_migrations VALUES ('base','`+hash(sqlBase)+`','2026-11-01Z','`+nomeBase+`',NULL,NULL,'2026-11-01Z',1);`)
	marcador := filepath.Join(auth, "autorizar")
	publicar := func(a migrador.Aprovacao) {
		t.Helper()
		if e := os.WriteFile(marcador, []byte(a.Marcador()), 0600); e != nil {
			t.Fatal(e)
		}
	}
	revogar := func() {
		t.Helper()
		if e := os.Remove(marcador); e != nil {
			t.Fatal(e)
		}
	}
	estado := func() string {
		return sql("qa", `SELECT count(*), (SELECT count(*) FROM pg_attribute WHERE attrelid='public.alunos'::regclass AND attnum>0 AND NOT attisdropped), (SELECT id FROM public.alunos) FROM public._prisma_migrations;`)
	}
	recusar := func(t *testing.T, p migrador.Pedido, erro error) {
		t.Helper()
		r, e := migrador.Executar(context.Background(), c, p)
		if !errors.Is(e, erro) || r.Estado != migrador.SemCommit {
			t.Fatalf("resultado=%+v, erro=%v, esperado=%v", r, e, erro)
		}
		if observado := estado(); observado != "1|1|42" {
			t.Fatalf("DDL, histórico ou registro anterior mudaram: %s", observado)
		}
	}
	t.Run("base_exata_marcador_ausente", func(t *testing.T) { recusar(t, p, migrador.ErrAutorizacao) })
	t.Run("marcador_de_outro_lote", func(t *testing.T) {
		outro := p.Aprovacao
		outro.ImpressaoAlvo = hash("outro")
		publicar(outro)
		recusar(t, p, migrador.ErrAutorizacao)
		revogar()
	})
	t.Run("marcador_symlink", func(t *testing.T) {
		outro := filepath.Join(auth, "outro")
		if e := os.WriteFile(outro, []byte(p.Aprovacao.Marcador()), 0600); e != nil {
			t.Fatal(e)
		}
		if e := os.Symlink("outro", marcador); e != nil {
			t.Fatal(e)
		}
		recusar(t, p, migrador.ErrAutorizacao)
		revogar()
	})
	t.Run("bytes_trocados", func(t *testing.T) {
		publicar(p.Aprovacao)
		outro := p
		outro.Arquivos = append([]migrador.Arquivo{}, p.Arquivos...)
		outro.Arquivos[1].SQL += "\n"
		recusar(t, outro, migrador.ErrLote)
	})
	t.Run("banco_oid_divergente", func(t *testing.T) {
		outro := p
		outro.Aprovacao.Identidade.BancoOID = "1"
		publicar(outro.Aprovacao)
		recusar(t, outro, migrador.ErrDestino)
	})
	t.Run("checksum_real_divergente", func(t *testing.T) {
		publicar(p.Aprovacao)
		sql("qa", `UPDATE _prisma_migrations SET checksum=repeat('0',64);`)
		recusar(t, p, migrador.ErrHistorico)
		sql("qa", `UPDATE _prisma_migrations SET checksum='`+hash(sqlBase)+`';`)
	})
	t.Run("historico_real_incompleto_ou_revertido", func(t *testing.T) {
		sql("qa", `UPDATE _prisma_migrations SET finished_at=NULL;`)
		recusar(t, p, migrador.ErrHistorico)
		sql("qa", `UPDATE _prisma_migrations SET finished_at=started_at, rolled_back_at=started_at;`)
		recusar(t, p, migrador.ErrHistorico)
		sql("qa", `UPDATE _prisma_migrations SET rolled_back_at=NULL;`)
	})
	t.Run("historico_com_coluna_extra_incompativel", func(t *testing.T) {
		sql("qa", `ALTER TABLE _prisma_migrations ADD COLUMN extra TEXT;`)
		defer sql("qa", `ALTER TABLE _prisma_migrations DROP COLUMN extra;`)
		recusar(t, p, migrador.ErrHistorico)
	})
	t.Run("historico_com_trigger_incompativel", func(t *testing.T) {
		// A flag relhastriggers pode permanecer marcada após DROP TRIGGER.
		sql("qa", `ALTER TABLE _prisma_migrations RENAME TO historico_valido;
CREATE TABLE _prisma_migrations (LIKE historico_valido INCLUDING ALL);
INSERT INTO _prisma_migrations SELECT * FROM historico_valido;
CREATE FUNCTION guarda_hist() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NEW; END$$;
CREATE TRIGGER guarda_hist BEFORE INSERT ON _prisma_migrations FOR EACH ROW EXECUTE FUNCTION guarda_hist();`)
		defer sql("qa", `DROP TABLE _prisma_migrations; DROP FUNCTION guarda_hist(); ALTER TABLE historico_valido RENAME TO _prisma_migrations;`)
		recusar(t, p, migrador.ErrHistorico)
	})
	t.Run("impressao_da_base_divergente", func(t *testing.T) {
		outro := p
		outro.Aprovacao.ImpressaoBase = hash("divergente")
		publicar(outro.Aprovacao)
		recusar(t, outro, migrador.ErrImpressao)
	})
	t.Run("gatilho_em_transacao_anterior_aparece_no_snapshot_fresco", func(t *testing.T) {
		publicar(p.Aprovacao)
		sql("qa", `CREATE FUNCTION guarda_evento() RETURNS event_trigger LANGUAGE plpgsql AS $$BEGIN NULL; END$$;`)
		defer sql("qa", `DROP EVENT TRIGGER IF EXISTS guarda_evento; DROP FUNCTION guarda_evento();`)
		ctx, cancelar := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancelar()
		cmd := exec.CommandContext(ctx, ferramentas+"psql", "-XwqAt", "-v", "ON_ERROR_STOP=1", "-h", socket, "-p", strconv.Itoa(porta), "-U", "ensaio", "-d", "qa", "-f", "-")
		cmd.Env = []string{"LC_ALL=C", "HOME=/tmp", "PGAPPNAME=qa-escrita-catalogo"}
		in, e := cmd.StdinPipe()
		if e != nil {
			t.Fatal(e)
		}
		out, e := cmd.StdoutPipe()
		if e != nil {
			t.Fatal(e)
		}
		if e = cmd.Start(); e != nil {
			t.Fatal(e)
		}
		defer func() { cancelar(); in.Close(); cmd.Wait() }()
		canal := bufio.NewScanner(out)
		if _, e := fmt.Fprintln(in, `BEGIN;
CREATE EVENT TRIGGER guarda_evento ON ddl_command_start EXECUTE FUNCTION guarda_evento();
SELECT 'pendente';`); e != nil || !canal.Scan() || canal.Text() != "pendente" {
			t.Fatal("Criação não confirmada na transação concorrente.")
		}
		resultado := make(chan error, 1)
		go func() {
			r, e := migrador.Executar(ctx, c, p)
			if r.Estado != migrador.SemCommit {
				e = fmt.Errorf("estado inesperado: %s", r.Estado)
			}
			resultado <- e
		}()
		// Observar a espera pelos XIDs, não apenas presumir que um sleep
		// cruzou a leitura do catálogo com o commit da outra sessão.
		for prazo := time.Now().Add(3 * time.Second); ; {
			if sql("qa", `SELECT EXISTS (SELECT FROM pg_stat_activity WHERE application_name='frequenciapp-migrador-go' AND query LIKE '%FROM pg_catalog.pg_locks%' AND query LIKE '%transactionid::text IN%');`) == "t" {
				break
			}
			if time.Now().After(prazo) {
				t.Fatal("Espera pela transação anterior não observada.")
			}
			time.Sleep(25 * time.Millisecond)
		}
		if _, e := fmt.Fprintln(in, "COMMIT; SELECT 'confirmado';"); e != nil || !canal.Scan() || canal.Text() != "confirmado" {
			t.Fatal("Commit da criação do gatilho não confirmado.")
		}
		select {
		case e := <-resultado:
			if !errors.Is(e, migrador.ErrDestino) || estado() != "1|1|42" {
				t.Fatalf("Gatilho habilitado deveria impedir o lote sem escrita: %v", e)
			}
		case <-ctx.Done():
			t.Fatal("Prazo do cenário concorrente expirado.")
		}
	})
	t.Run("segundo_ddl_falha_e_todo_lote_reverte", func(t *testing.T) {
		outro := p
		outro.Arquivos = append([]migrador.Arquivo{}, p.Arquivos...)
		outro.Aprovacao.Novas = append([]migrador.Migracao{}, p.Aprovacao.Novas...)
		outro.Arquivos[2].SQL = `ALTER TABLE "alunos" ADD COLUMN "id" INTEGER;`
		outro.Aprovacao.Novas[1].SHA256 = hash(outro.Arquivos[2].SQL)
		publicar(outro.Aprovacao)
		recusar(t, outro, migrador.ErrSessao)
	})
	t.Run("impressao_final_divergente_reverte_ddl_e_historico", func(t *testing.T) {
		outro := p
		outro.Aprovacao.ImpressaoAlvo = hash("final divergente")
		publicar(outro.Aprovacao)
		recusar(t, outro, migrador.ErrImpressao)
	})
	t.Run("aplica_duas_e_confirma_com_marcador_revogado", func(t *testing.T) {
		publicar(p.Aprovacao)
		r, e := migrador.Executar(context.Background(), c, p)
		if e != nil || r != (migrador.Resultado{Estado: migrador.Aplicado, Aplicadas: 2}) {
			t.Fatalf("resultado=%+v erro=%v", r, e)
		}
		antes := sql("qa", `SELECT migration_name,checksum,finished_at=started_at,rolled_back_at IS NULL,applied_steps_count FROM _prisma_migrations ORDER BY started_at;`)
		esperado := nomeBase + "|" + hash(sqlBase) + "|t|t|1\n" + nomeNova + "|" + hash(sqlNova) + "|t|t|1\n" + nomeOutra + "|" + hash(sqlOutra) + "|t|t|1"
		if antes != esperado || estado() != "3|3|42" || sql("qa", `SELECT nota IS NULL AND ativo IS NULL FROM alunos WHERE id=42;`) != "t" {
			t.Fatal("DDL, histórico ou dado anterior não confirmados.")
		}
		revogar()
		r, e = migrador.Executar(context.Background(), c, p)
		if e != nil || r != (migrador.Resultado{Estado: migrador.JaAplicado}) {
			t.Fatalf("resultado=%+v erro=%v", r, e)
		}
		if sql("qa", `SELECT migration_name,checksum,finished_at=started_at,rolled_back_at IS NULL,applied_steps_count FROM _prisma_migrations ORDER BY started_at;`) != antes {
			t.Fatal("Repetição alterou o histórico.")
		}
		sql("qa", `ALTER TABLE alunos DROP COLUMN nota, DROP COLUMN ativo; DELETE FROM _prisma_migrations WHERE id <> 'base';`)
		recusar(t, p, migrador.ErrAutorizacao)
	})
}
