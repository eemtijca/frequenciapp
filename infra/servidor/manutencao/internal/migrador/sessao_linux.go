// Mantém um único cliente PostgreSQL, sem configuração herdada nem SQL de controle externo.
package migrador

import (
	"bufio"
	"context"
	"encoding/json"

	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

type sessao struct {
	cmd     *exec.Cmd
	entrada io.WriteCloser
	saida   *bufio.Scanner
	socket  *os.File
	alias   string
}

const oPath = 0x200000 // Linux O_PATH: fixa o inode sem conectar.

func mesmoArquivo(a, b os.FileInfo) bool { return os.SameFile(a, b) && a.Mode() == b.Mode() }

func (d Destino) nomeSocket() string { return ".s.PGSQL." + strconv.Itoa(d.Porta) }

// ConferirDestinoAditivo confere o destino físico sem autenticar nem iniciar
// o cliente. ObservarAditiva e ExecutarAditivaVinculada fixam o inode de novo
// para fazer a conexão pelo descritor, não pelo caminho já conferido.
func ConferirDestinoAditivo(d Destino, i Identidade) error {
	if err := destinoAditivo(d, i); err != nil {
		return err
	}
	f, err := d.fixarSocket()
	if err != nil {
		return err
	}
	return f.Close()
}

// destinoAditivo não oferece o fallback de pin local da via histórica. A
// sessão ainda fixa e compara o inode antes de iniciar o cliente.
func destinoAditivo(d Destino, i Identidade) error {
	if d.Banco != i.Banco || d.Usuario != i.Usuario || d.SocketEsperado.Caminho == "" || d.SocketEsperado.Inode == 0 {
		return ErrDestino
	}
	return nil
}

func (d Destino) fixarSocket() (*os.File, error) {
	if !filepath.IsAbs(d.PSQL) || filepath.Clean(d.PSQL) != d.PSQL || !filepath.IsAbs(d.Socket) ||
		filepath.Clean(d.Socket) != d.Socket || d.Socket == "/" || strings.ContainsAny(d.Socket, ",\x00\r\n") ||
		!nomeRE.MatchString(d.Banco) || !nomeRE.MatchString(d.Usuario) || d.Porta < 1 || d.Porta > 65535 {
		return nil, ErrDestino
	}
	uid := uint32(os.Geteuid())
	nome := filepath.Join(d.Socket, d.nomeSocket())
	p := d.SocketEsperado
	pinado := p.Caminho != "" || p.Inode != 0 || p.Dispositivo != 0 || p.UID != 0
	if pinado && (p.Caminho != nome || p.Inode == 0 || p.UID != uid) {
		return nil, ErrDestino
	}
	const flags = oPath | syscall.O_CLOEXEC | syscall.O_NOFOLLOW
	pasta, e := syscall.Open("/", flags|syscall.O_DIRECTORY, 0)
	if e != nil {
		return nil, ErrDestino
	}
	for _, parte := range strings.Split(d.Socket[1:], "/") {
		proxima, e := syscall.Openat(pasta, parte, flags|syscall.O_DIRECTORY, 0)
		_ = syscall.Close(pasta)
		if e != nil {
			return nil, ErrDestino
		}
		pasta = proxima
	}
	defer syscall.Close(pasta)
	var st syscall.Stat_t
	if syscall.Fstat(pasta, &st) != nil || st.Mode != syscall.S_IFDIR|0700 || st.Uid != uid {
		return nil, ErrDestino
	}
	fd, e := syscall.Openat(pasta, d.nomeSocket(), flags, 0)
	if e != nil {
		return nil, ErrDestino
	}
	if syscall.Fstat(fd, &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFSOCK || st.Uid != uid ||
		(pinado && (uint64(st.Dev) != p.Dispositivo || uint64(st.Ino) != p.Inode)) {
		_ = syscall.Close(fd)
		return nil, ErrDestino
	}
	return os.NewFile(uintptr(fd), nome), nil
}

func (s *sessao) socketAtual(d Destino) bool {
	atual, e := d.fixarSocket()
	if e != nil {
		return false
	}
	defer atual.Close()
	a, ea := s.socket.Stat()
	b, eb := atual.Stat()
	return ea == nil && eb == nil && mesmoArquivo(a, b)
}

func conectar(ctx context.Context, d Destino, i Identidade) (*sessao, error) {
	socket, e := d.fixarSocket()
	if e != nil {
		return nil, e
	}
	// libpq sempre acrescenta .s.PGSQL.<porta> ao diretório. A entrada
	// privada aponta para o descritor do inode validado, no próprio filho;
	// o psql conecta diretamente, preservando a autenticação Unix (peer).
	alias, e := os.MkdirTemp("/tmp", "fa-migrador-")
	if e != nil {
		socket.Close()
		return nil, ErrDestino
	}
	var iniciada bool
	defer func() {
		if !iniciada {
			socket.Close()
			_ = os.RemoveAll(alias)
		}
	}()
	fd, e := syscall.Open(alias, oPath|syscall.O_DIRECTORY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	if e != nil {
		return nil, ErrDestino
	}
	pasta := os.NewFile(uintptr(fd), alias)
	defer pasta.Close()
	var st syscall.Stat_t
	if syscall.Fstat(fd, &st) != nil || st.Mode != syscall.S_IFDIR|0700 || st.Uid != uint32(os.Geteuid()) {
		return nil, ErrDestino
	}
	if e = os.Symlink("/proc/self/fd/4", "/proc/self/fd/"+strconv.Itoa(fd)+"/"+d.nomeSocket()); e != nil {
		return nil, ErrDestino
	}
	cmd := exec.CommandContext(ctx, d.PSQL, "-XwqAt", "-v", "ON_ERROR_STOP=1", "-f", "-")
	cmd.ExtraFiles = []*os.File{pasta, socket}
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=/nonexistent", "LC_ALL=C", "TZ=UTC",
		"PGHOST=/proc/self/fd/3", "PGPORT=" + strconv.Itoa(d.Porta), "PGDATABASE=" + d.Banco, "PGUSER=" + d.Usuario,
		"PGCONNECT_TIMEOUT=5", "PGPASSFILE=/dev/null", "PGSSLMODE=disable", "PGCLIENTENCODING=UTF8",
		"PGOPTIONS=-c search_path=pg_catalog -c statement_timeout=5000",
		"PGAPPNAME=frequenciapp-migrador-go"}
	entrada, e := cmd.StdinPipe()
	if e != nil {
		return nil, ErrSessao
	}
	stdout, e := cmd.StdoutPipe()
	if e != nil {
		entrada.Close()
		return nil, ErrSessao
	}
	if cmd.Start() != nil {
		entrada.Close()
		stdout.Close()
		return nil, ErrSessao
	}
	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 4096), 2<<20)
	iniciada = true
	s := &sessao{cmd: cmd, entrada: entrada, saida: scanner, socket: socket, alias: alias}
	if e = s.conferirSessao(d.Porta, i); e != nil {
		s.fechar()
		return nil, e
	}
	return s, nil
}

func (s *sessao) fechar() {
	s.entrada.Close()
	// Também fecha a sessão se a saída excedeu o limite ou o processo aguarda SQL.
	s.cmd.Process.Kill()
	s.cmd.Wait()
	_ = s.socket.Close()
	_ = os.RemoveAll(s.alias)
}

func (s *sessao) conferirSessao(porta int, i Identidade) error {
	var o struct {
		Identidade
		Versao, Porta                      int
		Primario, Socket, UTF8, MesmoPapel bool
	}
	// Só leitura, antes de iniciar transação gravável ou obter travas.
	// A conferência de catálogo posterior ainda ocorre sob as travas.
	sql := `SELECT coalesce((SELECT json_build_object(
 'Cluster',(SELECT system_identifier::text FROM pg_control_system()),
 'Banco',current_database(), 'BancoOID',(SELECT oid::text FROM pg_database WHERE datname=current_database()),
 'Schema',nspname,'SchemaOID',oid::text,'Usuario',current_user,'MesmoPapel',session_user=current_user,
 'Versao',current_setting('server_version_num')::int,'Porta',current_setting('port')::int,
 'UTF8',current_setting('server_encoding')='UTF8','Primario',NOT pg_is_in_recovery(),'Socket',inet_server_addr() IS NULL)
 FROM pg_namespace WHERE nspname=` + literal(i.Schema) + `),'{}');`
	if e := s.consulta(sql, &o); e != nil {
		return e
	}
	if o.Identidade != i || o.Versao < 170000 || o.Versao >= 180000 || o.Porta != porta ||
		!o.Primario || !o.Socket || !o.UTF8 || !o.MesmoPapel {
		return ErrDestino
	}
	return nil
}

func (s *sessao) consulta(sql string, dest any) error {
	if _, e := io.WriteString(s.entrada, sql+"\n"); e != nil || !s.saida.Scan() || json.Unmarshal(s.saida.Bytes(), dest) != nil {
		return ErrSessao
	}
	return nil
}

func (s *sessao) confirmar(sql string) error {
	var ok bool
	if s.consulta(sql+"\nSELECT 'true';", &ok) != nil || !ok {
		return ErrSessao
	}
	return nil
}
