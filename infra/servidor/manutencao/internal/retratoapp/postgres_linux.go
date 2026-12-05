// Abre somente uma sessão PostgreSQL 17 local, de leitura e sem credenciais.
package retratoapp

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/lote"
	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/observador"
)

// BancoEsperado fixa o socket Unix do mesmo postmaster e volume observados pelo
// Engine. A autoridade comprova esse vínculo; a primeira conexão usa o inode
// conferido, sem reabrir o nome original do socket. O papel local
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

const (
	maxHistorico = 2048
	psql17       = "/usr/lib/postgresql/17/bin/psql"
)

func (b BancoEsperado) ler(ctx context.Context) (string, []lote.Registro, error) {
	return b.lerComCliente(ctx, psql17)
}

func (b BancoEsperado) lerComCliente(ctx context.Context, caminhoPsql string) (string, []lote.Registro, error) {
	if !b.valido() || ctx == nil || ctx.Err() != nil {
		return "", nil, errPostgres
	}
	ctx, cancelar := context.WithTimeout(ctx, 8*time.Second)
	defer cancelar()
	porta := strconv.Itoa(int(b.Porta))
	c, fechar, err := PrepararClienteLocal(ctx, b.Socket, b.Porta, caminhoPsql, b.SHA256Psql, "-XwqAt", "-v", "ON_ERROR_STOP=1",
		"-v", "schema="+b.Schema, "-v", "cluster="+b.Cluster, "-v", "banco_oid="+b.BancoOID,
		"-v", "schema_oid="+b.SchemaOID, "-v", "diretorio="+b.DiretorioDados, "-v", "inicio="+b.InicioMicros,
		"-v", "banco="+b.Nome, "-v", "usuario="+b.UsuarioLeitura, "-v", "porta="+porta,
		"-v", "limite="+strconv.Itoa(maxHistorico+1), "-f", "-")
	if err != nil {
		return "", nil, errPostgres
	}
	defer fechar()
	c.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C", "TZ=UTC", "HOME=/nonexistent",
		"PGHOST=" + DiretorioSocketLocal, "PGPORT=" + porta, "PGDATABASE=" + b.Nome, "PGUSER=" + b.UsuarioLeitura,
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
