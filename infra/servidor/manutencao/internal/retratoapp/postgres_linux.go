// Abre somente uma sessão PostgreSQL 17 local, de leitura e sem credenciais.
package retratoapp

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

// BancoEsperado fixa o socket Unix do mesmo postmaster e volume observados pelo
// Engine. A autoridade fornece esse vínculo e impede a substituição do socket,
// sobretudo entre o pin e a conexão que libpq abre pelo caminho. O papel local
// de leitura tem acesso preexistente a pg_control_system, data_directory e ao
// histórico. O observador não configura ou recebe senhas, certificados ou SQL.
type BancoEsperado struct {
	Socket                                       observador.SocketEsperado
	SHA256Psql                                   string
	Porta                                        uint16
	Nome, Schema, UsuarioLeitura, DiretorioDados string
	Cluster, BancoOID, SchemaOID, InicioMicros   string
}

var (
	hashValido    = regexp.MustCompile(`^[a-f0-9]{64}$`)
	identificador = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]{0,62}$`)
	nomeMigracao  = regexp.MustCompile(`^[0-9]{14}_[a-z0-9_]{1,120}$`)
)

func caminhoAbsoluto(p string) bool {
	return len(p) > 1 && len(p) <= 4096 && filepath.IsAbs(p) && filepath.Clean(p) == p && !strings.ContainsAny(p, "\x00\r\n")
}

func inteiroPositivo(s string, bits int) bool {
	n, err := strconv.ParseUint(s, 10, bits)
	return err == nil && n != 0 && strconv.FormatUint(n, 10) == s
}

func (b BancoEsperado) valido() bool {
	return b.Porta != 0 && caminhoAbsoluto(b.Socket.Caminho) && b.Socket.Inode != 0 &&
		!strings.ContainsRune(b.Socket.Caminho, ',') && filepath.Base(b.Socket.Caminho) == ".s.PGSQL."+strconv.Itoa(int(b.Porta)) &&
		hashValido.MatchString(b.SHA256Psql) && caminhoAbsoluto(b.DiretorioDados) &&
		identificador.MatchString(b.Nome) && identificador.MatchString(b.Schema) && identificador.MatchString(b.UsuarioLeitura) &&
		inteiroPositivo(b.Cluster, 64) && inteiroPositivo(b.BancoOID, 32) && inteiroPositivo(b.SchemaOID, 32) && inteiroPositivo(b.InicioMicros, 63)
}

// O processo usa o descritor comprovado, não reabre o nome do executável.
// A autoridade mantém os bytes do inode e o carregador/bibliotecas protegidos.
func (b BancoEsperado) abrirCliente(caminho string) (*os.File, error) {
	fd, err := syscall.Open(caminho, syscall.O_RDONLY|syscall.O_CLOEXEC|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, errPostgres
	}
	f := os.NewFile(uintptr(fd), caminho)
	var st syscall.Stat_t
	h := sha256.New()
	if syscall.Fstat(fd, &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFREG || st.Mode&0022 != 0 || st.Mode&06000 != 0 ||
		st.Mode&0111 == 0 || (st.Uid != 0 && st.Uid != uint32(os.Geteuid())) || st.Size <= 0 || st.Size > 16<<20 {
		_ = f.Close()
		return nil, errPostgres
	}
	n, err := io.Copy(h, io.LimitReader(f, st.Size+1))
	if err != nil || n != st.Size || hex.EncodeToString(h.Sum(nil)) != b.SHA256Psql {
		_ = f.Close()
		return nil, errPostgres
	}
	return f, nil
}

const (
	maxHistorico = 2048
	psql17       = "/usr/lib/postgresql/17/bin/psql"
)

func (b BancoEsperado) ler(ctx context.Context) (string, []lote.Registro, error) {
	return b.lerComCliente(ctx, psql17)
}

func (b BancoEsperado) lerComCliente(ctx context.Context, caminhoPsql string) (string, []lote.Registro, error) {
	if !b.valido() || b.Socket.Conferir() != nil {
		return "", nil, errPostgres
	}
	exe, err := b.abrirCliente(caminhoPsql)
	if err != nil {
		return "", nil, errPostgres
	}
	defer exe.Close()
	ctx, cancelar := context.WithTimeout(ctx, 8*time.Second)
	defer cancelar()
	porta := strconv.Itoa(int(b.Porta))
	c := exec.CommandContext(ctx, "/proc/self/fd/3", "-XwqAt", "-v", "ON_ERROR_STOP=1",
		"-v", "schema="+b.Schema, "-v", "cluster="+b.Cluster, "-v", "banco_oid="+b.BancoOID,
		"-v", "schema_oid="+b.SchemaOID, "-v", "diretorio="+b.DiretorioDados, "-v", "inicio="+b.InicioMicros,
		"-v", "banco="+b.Nome, "-v", "usuario="+b.UsuarioLeitura, "-v", "porta="+porta,
		"-v", "limite="+strconv.Itoa(maxHistorico+1), "-f", "-")
	c.ExtraFiles = []*os.File{exe}
	c.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C", "TZ=UTC", "HOME=/nonexistent",
		"PGHOST=" + filepath.Dir(b.Socket.Caminho), "PGPORT=" + porta, "PGDATABASE=" + b.Nome, "PGUSER=" + b.UsuarioLeitura,
		"PGREQUIREAUTH=none", "PGPASSFILE=/dev/null", "PGSERVICEFILE=/dev/null", "PGSYSCONFDIR=/nonexistent",
		"PGCONNECT_TIMEOUT=3", "PGSSLMODE=disable", "PGGSSENCMODE=disable", "PGCLIENTENCODING=UTF8",
		"PGOPTIONS=-c default_transaction_read_only=on -c search_path=pg_catalog -c statement_timeout=4000 -c lock_timeout=1000 -c row_security=off"}
	c.Stdin = strings.NewReader(sqlObservacao)
	c.WaitDelay = time.Second
	var saida respostaLimitada
	c.Stdout = &saida
	if c.Run() != nil || ctx.Err() != nil || b.Socket.Conferir() != nil {
		return "", nil, errPostgres
	}
	return b.decodificar(saida.Bytes())
}

const maxResposta = 512 << 10

type respostaLimitada struct{ bytes.Buffer }

func (b *respostaLimitada) Write(p []byte) (int, error) {
	if len(p) > maxResposta-b.Len() {
		return 0, errPostgres
	}
	return b.Buffer.Write(p)
}

type identidadePG struct {
	Cluster, Nome, BancoOID, Schema, SchemaOID, InicioMicros, DiretorioDados string
	Porta                                                                    uint16
}

func (b BancoEsperado) decodificar(saida []byte) (string, []lote.Registro, error) {
	linhas := bytes.Split(saida, []byte{'\n'})
	if len(linhas) != 3 || len(linhas[2]) != 0 {
		return "", nil, errPostgres
	}
	var i identidadePG
	var h []lote.Registro
	esperada := identidadePG{b.Cluster, b.Nome, b.BancoOID, b.Schema, b.SchemaOID, b.InicioMicros, b.DiretorioDados, b.Porta}
	if json.Unmarshal(linhas[0], &i) != nil || i != esperada || json.Unmarshal(linhas[1], &h) != nil || h == nil || len(h) > maxHistorico {
		return "", nil, errPostgres
	}
	for _, item := range h {
		if !nomeMigracao.MatchString(item.Nome) || !hashValido.MatchString(item.SHA256) {
			return "", nil, errPostgres
		}
	}
	canonico, _ := json.Marshal(i)
	soma := sha256.Sum256(canonico)
	return hex.EncodeToString(soma[:]), h, nil
}
