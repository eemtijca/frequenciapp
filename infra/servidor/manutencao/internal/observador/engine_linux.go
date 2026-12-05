// Limita a leitura HTTP à API fixada e ao descritor local do socket autorizado.
package observador

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	api        = "/v1.47"
	limiteJSON = 2 * 1024 * 1024
	oPath      = 0x200000 // O_PATH no Linux: fixa o inode sem abrir o serviço.
)

var (
	errSocket = errors.New("socket do Engine não conferido")
	errHTTP   = errors.New("transporte ou resposta HTTP do Engine não conferido")
	errJSON   = errors.New("JSON do Engine incompleto ou inválido")
)

// SocketEsperado é uma pinagem administrativa, não derivada de uma resposta HTTP.
// O UID deve corresponder ao proprietário do inode e ao peer do socket conectado.
// Caminho é absoluto e canônico, sem symlinks em nenhum componente.
type SocketEsperado struct {
	Caminho            string
	UID                uint32
	Dispositivo, Inode uint64
}

// Conferir verifica o pin no sistema de arquivos sem abrir uma conexão.
func (s SocketEsperado) Conferir() error {
	fd, err := s.abrir()
	if err != nil {
		return err
	}
	return syscall.Close(fd)
}

// Fixar confere o peer no namespace do supervisor e devolve o descritor O_PATH
// do mesmo inode. O chamador deve fechá-lo. A sonda não envia dados ao Engine.
func (s SocketEsperado) Fixar(ctx context.Context, pid int32) (*os.File, error) {
	if ctx == nil || ctx.Err() != nil || pid <= 0 {
		return nil, errSocket
	}
	fd, err := s.abrir()
	if err != nil {
		return nil, err
	}
	c, err := s.discar(ctx, fd, pid)
	if err != nil {
		_ = syscall.Close(fd)
		return nil, err
	}
	_ = c.Close()
	return os.NewFile(uintptr(fd), "socket-engine"), nil
}

func (s SocketEsperado) abrir() (int, error) {
	if !caminhoCanonico(s.Caminho) || s.Inode == 0 {
		return -1, errSocket
	}
	fd, err := syscall.Open("/", oPath|syscall.O_DIRECTORY|syscall.O_CLOEXEC, 0)
	if err != nil {
		return -1, errSocket
	}
	partes := strings.Split(s.Caminho[1:], "/")
	for i, parte := range partes {
		flags := oPath | syscall.O_NOFOLLOW | syscall.O_CLOEXEC
		if i < len(partes)-1 {
			flags |= syscall.O_DIRECTORY
		}
		proximo, err := syscall.Openat(fd, parte, flags, 0)
		_ = syscall.Close(fd)
		if err != nil {
			return -1, errSocket
		}
		fd = proximo
	}
	var st syscall.Stat_t
	if syscall.Fstat(fd, &st) != nil || st.Mode&syscall.S_IFMT != syscall.S_IFSOCK || st.Uid != s.UID || uint64(st.Dev) != s.Dispositivo || uint64(st.Ino) != s.Inode {
		_ = syscall.Close(fd)
		return -1, errSocket
	}
	return fd, nil
}

func (s SocketEsperado) transporte() *http.Transport {
	return &http.Transport{
		DisableKeepAlives: true, DisableCompression: true,
		MaxResponseHeaderBytes: 32 * 1024,
		ResponseHeaderTimeout:  3 * time.Second,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			fd, err := s.abrir()
			if err != nil {
				return nil, err
			}
			defer syscall.Close(fd)
			return s.discar(ctx, fd, 0)
		},
	}
}

func (s SocketEsperado) discar(ctx context.Context, fd int, pid int32) (net.Conn, error) {
	// Não rediscamos pelo caminho original depois de fstat. O descritor
	// mantém a mesma entrada mesmo se o caminho for trocado por rename.
	c, err := (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, "unix", "/proc/self/fd/"+strconv.Itoa(fd))
	if err != nil {
		return nil, errSocket
	}
	raw, err := c.(*net.UnixConn).SyscallConn()
	var cred *syscall.Ucred
	var credErr error
	if err != nil || raw.Control(func(fd uintptr) {
		cred, credErr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	}) != nil || credErr != nil || cred == nil || cred.Uid != s.UID || (pid != 0 && cred.Pid != pid) {
		_ = c.Close()
		return nil, errSocket
	}
	return c, nil
}

func consultar(ctx context.Context, tr *http.Transport, rota string, query url.Values, destino any) error {
	// As rotas só são compostas internamente com identificadores validados.
	u := url.URL{Scheme: "http", Host: "engine", Path: api + rota, RawQuery: query.Encode()}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return errHTTP
	}
	// RoundTrip não segue redirecionamentos. Nenhum proxy é configurado.
	res, err := tr.RoundTrip(req)
	if err != nil {
		if errors.Is(err, errSocket) {
			return errSocket
		}
		return errHTTP
	}
	defer res.Body.Close()
	if len(res.Header.Values("Content-Type")) != 1 || len(res.Header.Values("Content-Encoding")) != 0 {
		return errHTTP
	}
	tipo, _, tipoErr := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if res.StatusCode != http.StatusOK || !versaoAceita(res.Header.Values("API-Version")) || tipoErr != nil || tipo != "application/json" ||
		res.ContentLength > limiteJSON {
		return errHTTP
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, limiteJSON+1))
	if err != nil || len(b) > limiteJSON || !utf8.Valid(b) {
		return errJSON
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	if !jsonIntegro(d, 0) {
		return errJSON
	}
	if _, err := d.Token(); err != io.EOF {
		return errJSON
	}
	if err := json.Unmarshal(b, destino); err != nil {
		return errJSON
	}
	return nil
}

func versaoAceita(headers []string) bool {
	if len(headers) != 1 {
		return false
	}
	maior, menor, ok := strings.Cut(headers[0], ".")
	n, err := strconv.Atoi(menor)
	// O cabeçalho do Engine anuncia o máximo; a rota fixa a versão usada.
	return ok && maior == "1" && err == nil && n >= 47 && menor == strconv.Itoa(n)
}

// A projeção usa structs que ignoram campos alheios ao contrato. Antes dela,
// recusa truncamento, chaves repetidas (inclusive variantes de caixa) e excesso
// de profundidade para não validar um valor que outro leitor interpretaria diferente.
func jsonIntegro(d *json.Decoder, nivel int) bool {
	if nivel > 40 {
		return false
	}
	t, err := d.Token()
	if err != nil {
		return false
	}
	switch t {
	case json.Delim('{'):
		chaves := map[string]bool{}
		for d.More() {
			k, err := d.Token()
			s, ok := k.(string)
			s = strings.Map(dobraJSON, s)
			if err != nil || !ok || chaves[s] || !jsonIntegro(d, nivel+1) {
				return false
			}
			chaves[s] = true
		}
		fim, err := d.Token()
		return err == nil && fim == json.Delim('}')
	case json.Delim('['):
		for d.More() {
			if !jsonIntegro(d, nivel+1) {
				return false
			}
		}
		fim, err := d.Token()
		return err == nil && fim == json.Delim(']')
	default:
		return true
	}
}

// A mesma classe de equivalência de encoding/json e strings.EqualFold.
func dobraJSON(r rune) rune {
	for {
		proximo := unicode.SimpleFold(r)
		if proximo <= r {
			return proximo
		}
		r = proximo
	}
}
