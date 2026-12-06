// Fixa a adoção Dropbox, a credencial privada e a trava cooperativa em Linux.
package espelho

import (
	"context"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

var (
	erroDropboxEscopo      = errors.New("Dropbox: adoção, conta, aplicativo, namespace ou pasta não comprovados.")
	erroDropboxTrava       = errors.New("Dropbox: trava da autoridade ocupada ou divergente.")
	erroDropboxIntencao    = errors.New("Dropbox: intenção de publicação incerta; preserve os objetos e revise o destino.")
	erroDropboxObjeto      = errors.New("Dropbox: metadado ou bytes do conjunto divergentes.")
	padraoContaDropbox     = regexp.MustCompile(`^dbid:[A-Za-z0-9_-]+$`)
	padraoIDDropbox        = regexp.MustCompile(`^id:[A-Za-z0-9_-]+$`)
	padraoNamespaceDropbox = regexp.MustCompile(`^[0-9]+$`)
	padraoRevisaoDropbox   = regexp.MustCompile(`^[a-f0-9]{9,64}$`)
	padraoTokenDropbox     = regexp.MustCompile(`^[!-~]+$`)
)

// AdocaoDropbox vem da configuração administrativa, não do token, do recibo
// nem de respostas remotas. O destino do manifesto deve ser "ns:" + Namespace + Pasta.
type AdocaoDropbox struct {
	Conta, Aplicativo, Namespace, PastaID, Pasta string
	ArquivoToken, Trava                          string
	LimiteBytes                                  int64
	PrazoPedido                                  time.Duration
}

// Destino identifica o namespace e caminho esperados pelo catálogo.
func (a AdocaoDropbox) Destino() string { return "ns:" + a.Namespace + a.Pasta }

// Dropbox publica e verifica uma segunda cópia sob uma autoridade adotada.
// Não implementa retenção e não acessa o catálogo ou o banco.
type Dropbox struct {
	adocao           AdocaoDropbox
	tlsRaizes        *x509.CertPool
	discar           func(context.Context, string, string) (net.Conn, error)
	credencialPinada *credencialDropbox
}

// ConfereAdocao impede trocar o adaptador sem trocar a adoção protegida.
func (d *Dropbox) ConfereAdocao(a AdocaoDropbox) bool {
	return d != nil && d.discar != nil && d.adocao == a
}

// AbrirDropbox valida a configuração sem autenticar, usando o bundle de CAs
// administrado pelo sistema. Não aceita origem, proxy ou CA vindos do ambiente.
func AbrirDropbox(c AdocaoDropbox) (*Dropbox, error) {
	b, err := os.ReadFile("/etc/ssl/certs/ca-certificates.crt")
	ca := x509.NewCertPool()
	if err != nil || !ca.AppendCertsFromPEM(b) {
		return nil, errors.New("Dropbox: bundle de CAs do sistema indisponível.")
	}
	return abrirDropbox(c, ca, (&net.Dialer{}).DialContext)
}

// AbrirDropboxComCredencial usa a credencial já lida de um descritor pinado.
// O adaptador não reabre ArquivoToken depois desta validação.
func AbrirDropboxComCredencial(c AdocaoDropbox, credencial []byte) (*Dropbox, error) {
	d, err := AbrirDropbox(c)
	if err != nil {
		return nil, err
	}
	var cred credencialDropbox
	if len(credencial) > 64<<10 || decodificarDropbox(credencial, &cred) != nil ||
		cred.ClientID != c.Aplicativo || !tokenValidoDropbox(cred.ClientSecret) || !tokenValidoDropbox(cred.RefreshToken) {
		return nil, erroDropboxEscopo
	}
	d.credencialPinada = &cred
	return d, nil
}

func tokenValidoDropbox(valor string) bool {
	return len(valor) <= 8192 && padraoTokenDropbox.MatchString(valor)
}

func abrirDropbox(c AdocaoDropbox, ca *x509.CertPool, discar func(context.Context, string, string) (net.Conn, error)) (*Dropbox, error) {
	if len(c.Conta) > 256 || !padraoContaDropbox.MatchString(c.Conta) || !tokenValidoDropbox(c.Aplicativo) ||
		len(c.Namespace) > 32 || !padraoNamespaceDropbox.MatchString(c.Namespace) || len(c.PastaID) > 256 || !padraoIDDropbox.MatchString(c.PastaID) ||
		len(c.Pasta) > 1024 || c.Pasta == "/" || !path.IsAbs(c.Pasta) || c.Pasta != path.Clean(c.Pasta) || c.Pasta != strings.ToLower(c.Pasta) ||
		!utf8.ValidString(c.Pasta) || strings.ContainsRune(c.Pasta, '\\') || strings.ContainsFunc(c.Pasta, unicode.IsControl) ||
		!absoluto(c.ArquivoToken) || !absoluto(c.Trava) || c.Trava == c.ArquivoToken ||
		c.LimiteBytes < 1 || c.LimiteBytes > limites.Cifra || c.PrazoPedido < 50*time.Millisecond || c.PrazoPedido > prazo || ca == nil || discar == nil {
		return nil, erroDropboxEscopo
	}
	return &Dropbox{adocao: c, tlsRaizes: ca, discar: discar}, nil
}

// Abre cada componente sem seguir symlinks. A raiz privada deve estar em
// filesystem local; ancestrais compartilhados só são seguros com sticky bit.
func abrirDiretorioDropbox(caminho string) (*os.Root, os.FileInfo, error) {
	if !absoluto(caminho) {
		return nil, nil, erroRaiz
	}
	fd, err := syscall.Open("/", syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, nil, erroRaiz
	}
	defer func() { _ = syscall.Close(fd) }()
	var st syscall.Stat_t
	for _, nome := range strings.Split(caminho[1:], "/") {
		filho, err := syscall.Openat(fd, nome, syscall.O_RDONLY|syscall.O_DIRECTORY|syscall.O_CLOEXEC|syscall.O_NOFOLLOW, 0)
		if err != nil {
			return nil, nil, erroRaiz
		}
		_ = syscall.Close(fd)
		fd = filho
		if syscall.Fstat(fd, &st) != nil || !donoDropbox(st.Uid) || (st.Mode&0022 != 0 && st.Mode&syscall.S_ISVTX == 0) {
			return nil, nil, erroRaiz
		}
	}
	if st.Mode&07777 != 0700 || !sistemaLocal(fd) {
		return nil, nil, erroRaiz
	}
	r, err := os.OpenRoot("/proc/self/fd/" + strconv.Itoa(fd))
	if err != nil {
		return nil, nil, erroRaiz
	}
	i, err := r.Stat(".")
	if err != nil {
		_ = r.Close()
		return nil, nil, erroRaiz
	}
	return r, i, nil
}

func donoDropbox(uid uint32) bool { return uid == 0 || uid == uint32(os.Geteuid()) }

func regularDropbox(i os.FileInfo) bool {
	st, ok := i.Sys().(*syscall.Stat_t)
	return ok && i.Mode() == 0600 && donoDropbox(st.Uid) && st.Nlink == 1
}

func abrirArquivoDropbox(r *os.Root, nome string, modo int) (*os.File, os.FileInfo, error) {
	antes, err := r.Lstat(nome)
	if err != nil || !regularDropbox(antes) {
		return nil, nil, erroMembro
	}
	f, err := r.OpenFile(nome, modo|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil, erroMembro
	}
	i, err := f.Stat()
	depois, errNome := r.Lstat(nome)
	if err != nil || errNome != nil || !regularDropbox(i) || !regularDropbox(depois) || !os.SameFile(antes, i) || !os.SameFile(depois, i) {
		_ = f.Close()
		return nil, nil, erroMembro
	}
	return f, i, nil
}

type credencialDropbox struct {
	ClientID     string `json:"clientId"`
	ClientSecret string `json:"clientSecret"`
	RefreshToken string `json:"refreshToken"`
}

func (d *Dropbox) credencial() (credencialDropbox, error) {
	if d.credencialPinada != nil {
		return *d.credencialPinada, nil
	}
	var c credencialDropbox
	r, _, err := abrirDiretorioDropbox(filepath.Dir(d.adocao.ArquivoToken))
	if err != nil {
		return c, erroDropboxEscopo
	}
	defer r.Close()
	f, _, err := abrirArquivoDropbox(r, filepath.Base(d.adocao.ArquivoToken), os.O_RDONLY)
	if err != nil {
		return c, erroDropboxEscopo
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, (64<<10)+1))
	if err != nil || len(b) > 64<<10 || decodificarDropbox(b, &c) != nil || c.ClientID != d.adocao.Aplicativo ||
		!tokenValidoDropbox(c.ClientSecret) || !tokenValidoDropbox(c.RefreshToken) {
		return credencialDropbox{}, erroDropboxEscopo
	}
	return c, nil
}

type travaDropbox struct {
	caminho, nome string
	diretorio     *os.Root
	raiz, arquivo os.FileInfo
	fd            *os.File
}

func abrirTravaDropbox(caminho string) (*travaDropbox, error) {
	pai, nome := filepath.Dir(caminho), filepath.Base(caminho)
	r, raiz, err := abrirDiretorioDropbox(pai)
	if err != nil {
		return nil, erroDropboxTrava
	}
	f, i, err := abrirArquivoDropbox(r, nome, os.O_RDWR)
	if err != nil {
		_ = r.Close()
		return nil, erroDropboxTrava
	}
	t := &travaDropbox{pai, nome, r, raiz, i, f}
	if syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil || t.conferir() != nil {
		t.fechar()
		return nil, erroDropboxTrava
	}
	return t, nil
}

func (t *travaDropbox) fechar() { _ = t.fd.Close(); _ = t.diretorio.Close() }

func (t *travaDropbox) conferir() error {
	r, raiz, err := abrirDiretorioDropbox(t.caminho)
	if err != nil {
		return erroDropboxTrava
	}
	defer r.Close()
	i, err := r.Lstat(t.nome)
	if err != nil || !os.SameFile(raiz, t.raiz) || !os.SameFile(i, t.arquivo) || !regularDropbox(i) {
		return erroDropboxTrava
	}
	return nil
}

func (t *travaDropbox) nomeIntencao() string { return t.nome + ".upload.json" }

func (t *travaDropbox) semIntencao() error {
	if _, err := t.diretorio.Lstat(t.nomeIntencao()); !errors.Is(err, os.ErrNotExist) {
		return erroDropboxIntencao
	}
	r, err := t.diretorio.Open(".")
	if err != nil {
		return erroDropboxIntencao
	}
	defer r.Close()
	// Qualquer temporário de publicação do produtor legado também bloqueia.
	for {
		nomes, err := r.Readdirnames(128)
		for _, nome := range nomes {
			if strings.HasPrefix(nome, t.nomeIntencao()+".") && strings.HasSuffix(nome, ".tmp") {
				return erroDropboxIntencao
			}
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return erroDropboxIntencao
		}
	}
}

func (t *travaDropbox) iniciar(base, intencao string) error {
	if t.conferir() != nil {
		return erroDropboxTrava
	}
	f, err := t.diretorio.OpenFile(t.nomeIntencao(), os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return erroDropboxIntencao
	}
	_, err = fmt.Fprintf(f, "{\"versao\":1,\"produtor\":\"go\",\"base\":%q,\"intencaoSha256\":%q}\n", base, intencao)
	if errors.Join(err, f.Sync(), f.Close(), sincronizar(t.diretorio)) != nil {
		return erroDropboxIntencao
	}
	return nil
}

func (t *travaDropbox) concluir() error {
	if t.conferir() != nil || t.diretorio.Remove(t.nomeIntencao()) != nil || sincronizar(t.diretorio) != nil {
		return erroDropboxIntencao
	}
	return nil
}
