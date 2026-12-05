// Fixa o ambiente dos clientes PostgreSQL e confere a identidade pelo socket privado.
package copia

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Banco designa um PostgreSQL 17 provisionado e fixado por autoridade externa.
// O socket e seu diretório não podem ser substituídos pelo operador durante a operação.
type Banco struct {
	Socket                        string
	Porta                         int
	Usuario, Nome, Cluster, Senha string
}

var identificador = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]{0,62}$`)

func (b Banco) valido() bool {
	id, err := strconv.ParseUint(b.Cluster, 10, 64)
	return id != 0 && err == nil && strconv.FormatUint(id, 10) == b.Cluster && b.Porta > 0 && b.Porta <= 65535 &&
		identificador.MatchString(b.Nome) && identificador.MatchString(b.Usuario) && caminhoAbsoluto(b.Socket) &&
		!strings.ContainsAny(b.Socket, ",\r\n\x00") && !strings.ContainsRune(b.Senha, 0)
}

func caminhoAbsoluto(c string) bool { return filepath.IsAbs(c) && filepath.Clean(c) == c && c != "/" }

func donoAtual(i os.FileInfo) bool {
	s, ok := i.Sys().(*syscall.Stat_t)
	return ok && s.Uid == uint32(os.Geteuid())
}

func diretorioPrivado(c string) bool {
	if !caminhoAbsoluto(c) {
		return false
	}
	real, err := filepath.EvalSymlinks(c)
	if err != nil || real != c {
		return false
	}
	i, err := os.Lstat(c)
	return err == nil && i.IsDir() && i.Mode().Perm() == 0700 && donoAtual(i)
}

func (b Banco) infoSocket() (os.FileInfo, error) {
	if !b.valido() || !diretorioPrivado(b.Socket) {
		return nil, errors.New("Diretório do socket PostgreSQL inválido ou não privado.")
	}
	i, err := os.Lstat(filepath.Join(b.Socket, fmt.Sprintf(".s.PGSQL.%d", b.Porta)))
	if err != nil || i.Mode()&os.ModeSocket == 0 || !donoAtual(i) {
		return nil, errors.New("Socket PostgreSQL privado não comprovado.")
	}
	return i, nil
}

func comando(ctx context.Context, caminho string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, caminho, args...)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "LANG=C", "LC_ALL=C", "TZ=UTC"}
	cmd.WaitDelay = 2 * time.Second
	return cmd
}

func (m Motor) postgres(ctx context.Context, b Banco, programa string, args ...string) *exec.Cmd {
	cmd := comando(ctx, filepath.Join(m.DiretorioPostgres, programa), args...)
	cmd.Env = append(cmd.Env, "PGHOST="+b.Socket, "PGPORT="+strconv.Itoa(b.Porta), "PGDATABASE="+b.Nome,
		"PGUSER="+b.Usuario, "PGPASSWORD="+b.Senha, "PGPASSFILE=/dev/null", "PGSERVICEFILE=/dev/null",
		"PGCONNECT_TIMEOUT=5", "PGSSLMODE=disable")
	return cmd
}

type observacao struct {
	Cluster, Banco, Usuario, Inicio string
	Versao                          int
	Socket, Primario, Schema, Vazio bool
}

// Um alvo de restauração nasce de template0: só public pode existir fora dos
// esquemas do sistema e não pode haver objetos de usuário nesse esquema.
const sonda = `
SET search_path = pg_catalog;
SET statement_timeout = '5s';
SELECT json_build_object(
 'cluster', (SELECT system_identifier::text FROM pg_control_system()),
 'banco', current_database(), 'usuario', current_user,
 'versao', current_setting('server_version_num')::int,
 'inicio', pg_postmaster_start_time(),
 'socket', inet_server_addr() IS NULL, 'primario', NOT pg_is_in_recovery(),
 'schema', EXISTS (SELECT FROM pg_namespace WHERE nspname = :'schema'),
 'vazio', NOT EXISTS (SELECT FROM pg_namespace WHERE nspname NOT IN ('pg_catalog','pg_toast','information_schema','public'))
  AND NOT EXISTS (SELECT FROM pg_depend d JOIN pg_namespace n ON n.oid=d.refobjid
    WHERE d.refclassid='pg_namespace'::regclass AND n.nspname='public')
  AND NOT EXISTS (SELECT FROM pg_extension WHERE extname <> 'plpgsql')
  AND NOT EXISTS (SELECT FROM pg_event_trigger)
  AND NOT EXISTS (SELECT FROM pg_foreign_server)
  AND NOT EXISTS (SELECT FROM pg_publication)
  AND NOT EXISTS (SELECT FROM pg_subscription WHERE subdbid = (SELECT oid FROM pg_database WHERE datname = current_database()))
  AND NOT EXISTS (SELECT FROM pg_largeobject_metadata)
);`

// A sonda de origem não precisa consultar catálogos de vazio que exigem privilégios adicionais.
const sondaOrigem = `
SET search_path = pg_catalog;
SET statement_timeout = '5s';
SELECT json_build_object(
 'cluster', (SELECT system_identifier::text FROM pg_control_system()),
 'banco', current_database(), 'usuario', current_user,
 'versao', current_setting('server_version_num')::int,
 'inicio', pg_postmaster_start_time(), 'socket', inet_server_addr() IS NULL,
 'primario', NOT pg_is_in_recovery(), 'schema', EXISTS (SELECT FROM pg_namespace WHERE nspname = :'schema')
);`

func (m Motor) observar(ctx context.Context, b Banco, schema string, destino bool) (observacao, os.FileInfo, error) {
	var o observacao
	i, err := b.infoSocket()
	if err != nil {
		return o, nil, err
	}
	sql := sondaOrigem
	if destino {
		sql = sonda
	}
	cmd := m.postgres(ctx, b, "psql", "-XwqAt", "-v", "ON_ERROR_STOP=1", "-v", "schema="+schema, "-f", "-")
	cmd.Stdin = strings.NewReader(sql)
	var resposta bytes.Buffer
	cmd.Stdout = &escritaLimitada{w: &resposta, restante: 4096}
	if cmd.Run() != nil || json.Unmarshal(resposta.Bytes(), &o) != nil || o.Cluster != b.Cluster || o.Banco != b.Nome || o.Usuario != b.Usuario ||
		o.Versao < 170000 || o.Versao >= 180000 || !o.Socket || !o.Primario || o.Inicio == "" {
		return o, nil, errors.New("Identidade esperada do PostgreSQL 17 não comprovada.")
	}
	depois, err := b.infoSocket()
	if err != nil || !os.SameFile(i, depois) {
		return o, nil, errors.New("Socket PostgreSQL mudou durante a conferência.")
	}
	return o, i, nil
}
