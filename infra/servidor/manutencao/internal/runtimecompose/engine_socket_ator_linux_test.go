// Confere o vínculo físico do PostgreSQL e a sessão do ator descartável.
package runtimecompose

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"

	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migracaooperacional"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/migrador"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

const (
	uidAtorSocketQA         = 1000
	bancoSocketQA           = "qa_socket"
	dirAtorSocketQA         = "/tmp/pg-socket"
	nomeSocketQA            = ".s.PGSQL.5432"
	dirMarcadorDDLQA        = "/tmp/autorizar-ddl"
	marcadorSupervisorDDLQA = adocaoQA + "/autorizar-ddl"
	// Peer não exige material do cliente; somente o SO resolve o dono da sessão.
	hbaSocketQA      = "local all postgres scram-sha-256\nlocal qa_socket ensaio peer map=ator\nlocal all all reject\nhost all all all reject\n"
	sqlPapelSocketQA = `CREATE ROLE ensaio LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT pg_read_all_settings TO ensaio;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO ensaio;`
	// Uma conexão TCP, outro banco ou outro papel não equivale à sessão esperada.
	sqlIdentidadeSocketQA = `SELECT json_build_object(
 'cluster',(SELECT system_identifier::text FROM pg_control_system()), 'banco',current_database(),
 'banco_oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()), 'schema_oid','public'::regnamespace::oid::text,
 'inicio',(extract(epoch FROM pg_postmaster_start_time())*1000000)::bigint::text, 'dados',current_setting('data_directory'),
 'porta',current_setting('port'), 'rede',current_setting('listen_addresses'), 'unix',inet_client_addr() IS NULL AND inet_server_addr() IS NULL,
 'usuario',session_user, 'admin',(SELECT rolsuper FROM pg_roles WHERE rolname=session_user));`
)

type identidadeSocketQA struct {
	Cluster, Banco, Inicio, Dados, Porta, Rede, Usuario string
	BancoOID                                            string `json:"banco_oid"`
	SchemaOID                                           string `json:"schema_oid"`
	Unix, Admin                                         bool
}

func (i identidadeSocketQA) valida(usuario, escuta string) bool {
	return i.Cluster != "" && i.Banco == bancoSocketQA && i.BancoOID != "" && i.SchemaOID != "" && i.Inicio != "" &&
		filepath.IsAbs(i.Dados) && i.Unix && i.Porta == "5432" && i.Rede == escuta && i.Usuario == usuario && i.Admin == (usuario == "postgres")
}

func pinSocketPGQA(caminho string) (observador.SocketEsperado, error) {
	var st syscall.Stat_t
	if err := syscall.Lstat(caminho, &st); err != nil || st.Mode&syscall.S_IFMT != syscall.S_IFSOCK || st.Uid != uidAtorSocketQA {
		return observador.SocketEsperado{}, errors.New("inode do socket PostgreSQL não confirmado")
	}
	return observador.SocketEsperado{Caminho: caminho, UID: st.Uid, Dispositivo: uint64(st.Dev), Inode: st.Ino}, nil
}

func conferirPeerPGQA(ctx context.Context, s observador.SocketEsperado, pid int32) error {
	fd, err := s.Fixar(ctx, pid) // O_PATH, fstat e SO_PEERCRED; não envia SQL.
	if err != nil {
		return err
	}
	return fd.Close()
}

type entradaAtorSocketQA struct {
	Pin        observador.SocketEsperado
	Identidade identidadeSocketQA
	RedePai    string
	MountPai   string
	PIDPai     string
	DDL        *migrador.Pedido `json:",omitempty"`
}

func (i entradaAtorSocketQA) sondar(ctx context.Context, raiz string) (string, error) {
	escuta := ""
	if i.DDL != nil && i.Identidade.Rede == ipBancoTrocaQA {
		escuta = ipBancoTrocaQA // Só a troca com DDL projeta essa escuta privativa.
	}
	if i.Pin.UID != uidAtorSocketQA || i.Pin.Conferir() != nil {
		return "", errors.New("pin inicial do socket divergente")
	}
	if !i.Identidade.valida("postgres", escuta) {
		return "", errors.New("identidade administrativa inválida")
	}
	e := migracaooperacional.Ensaio{Destino: migrador.Destino{PSQL: clientePGQA, Socket: filepath.Dir(i.Pin.Caminho),
		Porta: 5432, Banco: bancoSocketQA, Usuario: "ensaio", SocketEsperado: i.Pin}, RaizAutorizacao: raiz, RedeDoHost: i.RedePai}
	// O modo composto não monta a origem, mas exige um caminho distinto
	// para ela. O preparo do socket não provisiona nem abre um backup.
	e.Backup.Diretorio = "/tmp/backup-nao-projetado"
	if _, err := os.Lstat(e.Backup.Diretorio); !errors.Is(err, os.ErrNotExist) {
		return "", errors.New("origem de backup inesperada na projeção")
	}
	ambiente := e.AmbienteCompostoSHA256()
	if !hashValido.MatchString(ambiente) {
		return "", errors.New("guarda do ambiente composto recusou o ator")
	}
	got, err := consultarSocketPGQA(ctx, e.Destino.Socket, "ensaio", "", escuta)
	if err != nil {
		return "", err
	}
	want := i.Identidade
	want.Usuario, want.Admin = "ensaio", false
	if got != want {
		return "", errors.New("sessão Unix não corresponde ao postmaster fixado")
	}
	if i.Pin.Conferir() != nil {
		return "", errors.New("pin do socket divergiu após a consulta")
	}
	if e.AmbienteCompostoSHA256() != ambiente {
		return "", errors.New("hash do ambiente composto divergiu após a consulta")
	}
	return ambiente, nil
}

func consultarSocketPGQA(ctx context.Context, dir, usuario, senha, escuta string) (identidadeSocketQA, error) {
	c := clienteSocketPGQA(ctx, dir, usuario, bancoSocketQA, senha, "-c", sqlIdentidadeSocketQA)
	out, err := c.Output()
	if err != nil {
		return identidadeSocketQA{}, erroClienteSocketQA(ctx, err)
	}
	var i identidadeSocketQA
	if json.Unmarshal(out, &i) != nil {
		return identidadeSocketQA{}, errors.New("resposta da consulta de identidade não é JSON válido")
	}
	if !i.valida(usuario, escuta) {
		return identidadeSocketQA{}, errors.New("identidade SQL não atende ao perfil da sessão Unix")
	}
	return i, nil
}

// Não propaga stderr, SQL, caminhos nem credenciais da sessão.
func erroClienteSocketQA(ctx context.Context, err error) error {
	var saida *exec.ExitError
	switch {
	case ctx.Err() != nil:
		return errors.New("sonda psql cancelada ou fora do prazo")
	case errors.Is(err, syscall.EACCES):
		return errors.New("execução do psql recusada por permissão (EACCES)")
	case errors.Is(err, syscall.ENOENT):
		return errors.New("executável do psql ou interpretador ELF indisponível (ENOENT)")
	case !errors.As(err, &saida):
		return errors.New("falha ao iniciar ou aguardar o psql")
	}
	msg := saida.Stderr
	switch {
	case bytes.Contains(msg, []byte("error while loading shared libraries")), bytes.Contains(msg, []byte("symbol lookup error")), bytes.Contains(msg, []byte("version lookup error")),
		bytes.Contains(msg, []byte("version `")) && bytes.Contains(msg, []byte("' not found (required by ")):
		return errors.New("carregador não resolveu as bibliotecas do psql")
	case saida.ExitCode() == 3, bytes.HasPrefix(msg, []byte("ERROR:")):
		return errors.New("consulta psql de identidade recusada pelo PostgreSQL")
	case bytes.Contains(msg, []byte("Permission denied")):
		return errors.New("cliente psql sem permissão de acesso")
	case bytes.Contains(msg, []byte("authentication")), bytes.Contains(msg, []byte("no password supplied")), bytes.Contains(msg, []byte("no pg_hba.conf entry")):
		return errors.New("sessão psql recusada na autenticação")
	case bytes.Contains(msg, []byte("Connection refused")), bytes.Contains(msg, []byte("No such file or directory")):
		return errors.New("cliente psql não alcançou o socket Unix")
	default:
		return errors.New("cliente psql terminou sem confirmar a sessão")
	}
}

func clienteSocketPGQA(ctx context.Context, dir, usuario, banco, senha string, args ...string) *exec.Cmd {
	c := exec.CommandContext(ctx, clientePGQA, append([]string{"-XwqAt", "-v", "ON_ERROR_STOP=1", "-h", dir, "-p", "5432", "-U", usuario, "-d", banco}, args...)...)
	c.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C", "HOME=/nonexistent", "PGCONNECT_TIMEOUT=3", "PGPASSFILE=/dev/null",
		"PGSSLMODE=disable", "PGGSSENCMODE=disable"}
	if senha == "" {
		c.Env = append(c.Env, "PGREQUIREAUTH=none", "PGOPTIONS=-c statement_timeout=4000 -c default_transaction_read_only=on")
	} else {
		c.Env = append(c.Env, "PGPASSWORD="+senha, "PGOPTIONS=-c statement_timeout=4000")
	}
	return c
}

func perimetroAtorSocketQA(redePai string) bool {
	rede, err := os.Readlink("/proc/self/ns/net")
	if err != nil || redePai == "" || rede == redePai || os.Getuid() != uidAtorSocketQA || os.Geteuid() != uidAtorSocketQA ||
		os.Getgid() != uidAtorSocketQA || os.Getegid() != uidAtorSocketQA {
		return false
	}
	status, err := os.ReadFile("/proc/self/status")
	if err != nil || !bytes.Contains(status, []byte("\nNoNewPrivs:\t1\n")) || !bytes.Contains(status, []byte("\nCapEff:\t0000000000000000\n")) {
		return false
	}
	ifaces, err := net.Interfaces()
	if err != nil || len(ifaces) != 1 || ifaces[0].Name != "lo" {
		return false
	}
	for _, p := range []string{"/run/docker.sock", "/var/run/docker.sock", raizQA, ferramentasQA, "/home", "/opt/frequenciapp", pgDadosQA} {
		if _, err := os.Lstat(p); !errors.Is(err, os.ErrNotExist) {
			return false
		}
	}
	return true
}

func TestAtorSocketPostgresHospedado(t *testing.T) {
	if os.Getenv("FA_QA_ATOR_SOCKET") != "1" {
		t.Skip("filho da fixture PostgreSQL hospedada")
	}
	var i entradaAtorSocketQA
	d := json.NewDecoder(io.LimitReader(os.Stdin, 256<<10))
	d.DisallowUnknownFields()
	if d.Decode(&i) != nil || d.Decode(new(any)) != io.EOF || !perimetroAtorSocketQA(i.RedePai) || i.Pin.Caminho != dirAtorSocketQA+"/"+nomeSocketQA {
		t.Fatal("perímetro do ator não confirmado")
	}
	for _, ns := range []struct{ nome, pai string }{{"mnt", i.MountPai}, {"pid", i.PIDPai}} {
		if atual, err := os.Readlink("/proc/self/ns/" + ns.nome); err != nil || ns.pai == "" || atual == ns.pai {
			t.Fatal("namespace do ator coincide com o supervisor:", ns.nome)
		}
	}
	grupos, err := os.Getgroups()
	status, e := os.ReadFile("/proc/self/status")
	if err != nil || len(grupos) != 0 || e != nil || !slices.Contains(strings.Split(string(status), "\n"), "CapBnd:\t0000000000000000") {
		t.Fatal("o ator ainda tem grupos suplementares ou capacidades no limite")
	}
	var fs syscall.Statfs_t
	if syscall.Statfs(dirAtorSocketQA, &fs) != nil || fs.Type != 0x01021994 || fs.Flags&1 == 0 { // ST_RDONLY
		t.Fatal("a projeção do socket não é tmpfs somente leitura")
	}
	if err := os.WriteFile(dirAtorSocketQA+"/sonda-inerte", nil, 0600); !errors.Is(err, syscall.EROFS) {
		t.Fatal("a tentativa de escrita na projeção não foi recusada pelo mount")
	}
	raiz, err := os.MkdirTemp("/tmp", "autorizacao-")
	if err != nil {
		t.Fatal("raiz da autorização indisponível")
	}
	ctx, cancelar := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancelar()
	if _, err := i.sondar(ctx, raiz); err != nil {
		t.Fatal(err)
	}
	// A recusa precisa vir da autenticação, não de um socket inacessível.
	out, err := clienteSocketPGQA(ctx, dirAtorSocketQA, "postgres", bancoSocketQA, "", "-c", "SELECT 1").CombinedOutput()
	if err == nil || (!bytes.Contains(out, []byte("authentication method")) && !bytes.Contains(out, []byte("no password supplied"))) {
		t.Fatal("a sessão administrativa sem credencial não foi recusada na autenticação")
	}
	t.Log("ator sem privilégios, socket somente leitura e sessão Unix do postmaster confirmados")
	if i.DDL != nil {
		var fs syscall.Statfs_t
		if syscall.Statfs(dirMarcadorDDLQA+"/autorizar", &fs) != nil || fs.Flags&1 == 0 {
			t.Fatal("marcador descartável não está em montagem somente leitura")
		}
		aplicarDDLQA(t, ctx, i, *i.DDL, raiz, dirMarcadorDDLQA)
	}
}

func executarAtorSocketQA(t *testing.T, ctx context.Context, origem string, i entradaAtorSocketQA) {
	t.Helper()
	if filepath.Dir(i.Pin.Caminho) != origem || filepath.Base(i.Pin.Caminho) != nomeSocketQA || i.Pin.Conferir() != nil {
		t.Fatal("origem do bind não corresponde ao socket fixado")
	}
	i.Pin.Caminho = dirAtorSocketQA + "/" + nomeSocketQA
	for _, ns := range []struct {
		nome string
		pai  *string
	}{{"net", &i.RedePai}, {"mnt", &i.MountPai}, {"pid", &i.PIDPai}} {
		valor, err := os.Readlink("/proc/self/ns/" + ns.nome)
		if err != nil || valor == "" {
			t.Fatal("namespace do supervisor indisponível:", ns.nome)
		}
		*ns.pai = valor
	}
	// O executável compilado pelo runner pode estar inacessível ao UID 1000.
	// A cópia fica na raiz privada do supervisor e só este arquivo é montado.
	exe := adocaoQA + "/ator-socket"
	b, err := os.ReadFile(ferramentasQA + "/ensaio")
	if err != nil || os.WriteFile(exe, b, 0500) != nil || os.Chmod(exe, 0555) != nil {
		t.Fatal("programa do ator não projetado")
	}
	args := argsSandboxSocketQA(exe, origem)
	if i.DDL != nil {
		marcador := marcadorSupervisorDDLQA
		if err := os.WriteFile(marcador, []byte(i.DDL.Marcador()), 0444); err != nil || os.Chmod(marcador, 0444) != nil {
			t.Fatal("marcador descartável não projetado")
		}
		defer func() {
			if err := os.Remove(marcador); err != nil {
				t.Error("marcador descartável não retirado")
			}
		}()
		args = append(args, "--perms", "0755", "--dir", dirMarcadorDDLQA, "--ro-bind", marcador, dirMarcadorDDLQA+"/autorizar")
	}
	args = append(args, "--setenv", "FA_QA_ATOR_SOCKET", "1", "--chdir", "/")
	args = append(args, argsUIDSocketQA()...)
	args = append(args, "/ator", "-test.run=^TestAtorSocketPostgresHospedado$", "-test.v", "-test.timeout=45s")
	cmd := exec.CommandContext(ctx, "/usr/bin/bwrap", args...)
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
	cmd.Stdin = bytes.NewReader(jsonQA(t, i))
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr, cmd.WaitDelay = limiteQA{&out}, limiteQA{&out}, time.Second
	if err := cmd.Run(); err != nil || !bytes.Contains(out.Bytes(), []byte("--- PASS: TestAtorSocketPostgresHospedado")) {
		t.Fatalf("ator descartável não confirmado: %v\n%s", err, out.String())
	}
	t.Log(strings.TrimSpace(out.String()))
}

func argsSandboxSocketQA(exe, origem string) []string {
	return argsSandboxSocketComClienteQA(exe, origem, clientePGQA)
}

func argsSandboxSocketComClienteQA(exe, origem, cliente string) []string {
	// Só setpriv recebe as capacidades para trocar a identidade e zerar o
	// limite. O tmpfs privado é necessário para o alias do migrador.
	args := []string{"--unshare-net", "--unshare-pid", "--unshare-ipc", "--unshare-uts",
		"--clearenv", "--die-with-parent", "--new-session", "--cap-drop", "ALL", "--cap-add", "CAP_SETUID", "--cap-add", "CAP_SETGID", "--cap-add", "CAP_SETPCAP",
		"--proc", "/proc", "--dev", "/dev", "--size", "8388608", "--perms", "01777", "--tmpfs", "/tmp"}
	// O UID 1000 precisa atravessar os pais do cliente e do carregador.
	for _, dir := range []string{"/usr", "/usr/lib", "/usr/lib/postgresql", "/usr/lib/postgresql/17", "/usr/lib/postgresql/17/bin"} {
		args = append(args, "--perms", "0755", "--dir", dir)
	}
	return append(args,
		"--ro-bind", "/usr/lib/x86_64-linux-gnu", "/usr/lib/x86_64-linux-gnu", "--ro-bind", "/usr/lib64", "/usr/lib64",
		"--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
		"--ro-bind", cliente, clientePGQA, "--ro-bind", "/usr/bin/setpriv", "/setpriv",
		"--ro-bind", exe, "/ator", "--ro-bind", origem, dirAtorSocketQA)
}

func argsUIDSocketQA() []string {
	return []string{"/setpriv", "--reuid=1000", "--regid=1000", "--clear-groups", "--bounding-set=-all", "--inh-caps=-all", "--ambient-caps=-all", "--no-new-privs"}
}

func dadosSocketQA(t *testing.T, caminho string) {
	t.Helper()
	var st syscall.Stat_t
	var fs syscall.Statfs_t
	if syscall.Lstat(caminho, &st) != nil || st.Mode != syscall.S_IFDIR|0700 || st.Uid != uidAtorSocketQA ||
		syscall.Statfs(caminho, &fs) != nil || fs.Type != 0x01021994 {
		t.Fatalf("diretório do socket não corresponde a tmpfs privado do UID %d", uidAtorSocketQA)
	}
}

func exigirControlesPeerQA(t *testing.T, ctx context.Context, pin observador.SocketEsperado, pid int32) {
	t.Helper()
	if err := conferirPeerPGQA(ctx, pin, pid); err != nil {
		t.Fatal("peer não coincide com o postmaster observado:", err)
	}
	if err := conferirPeerPGQA(ctx, pin, int32(os.Getpid())); err == nil {
		t.Fatal("pin correto aceitou PID de outro processo")
	}
	for _, alterar := range []func(*observador.SocketEsperado){
		func(s *observador.SocketEsperado) { s.Inode ^= 1 },
		func(s *observador.SocketEsperado) { s.Dispositivo ^= 1 },
		func(s *observador.SocketEsperado) { s.UID = 0 },
	} {
		outro := pin
		alterar(&outro)
		if err := conferirPeerPGQA(ctx, outro, pid); err == nil {
			t.Fatal("pin alterado aceito para o mesmo postmaster")
		}
	}
}
