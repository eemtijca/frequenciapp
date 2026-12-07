// Lê e valida o perfil administrativo fixo e protegido da manutenção.
package manutencao

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/copia"
)

// CaminhoPerfilPadrao é fixo na instalação. Testes podem substituir a variável
// dentro do pacote, mas a CLI normal não aceita caminho de perfil por flag.
const CaminhoPerfilPadrao = "/etc/frequenciapp/manutencao/perfil.json"

// CaminhoPerfil é uma indireção para os ensaios. A CLI não a altera.
var CaminhoPerfil = CaminhoPerfilPadrao

const (
	versaoPerfil        = 1
	tamanhoMaximoPerfil = 64 << 10
)

var (
	errPerfil       = errors.New("perfil de manutenção inválido")
	errConfiguracao = errors.New("configuração de manutenção inválida")
)

type bancoConfig struct {
	Socket  string `json:"socket"`
	Porta   int    `json:"porta"`
	Usuario string `json:"usuario"`
	Nome    string `json:"nome"`
	Cluster string `json:"cluster"`
}

type gpgConfig struct {
	Binario      string `json:"binario"`
	Chaveiro     string `json:"chaveiro"`
	Destinatario string `json:"destinatario"`
}

type espelhoConfig struct {
	Diretorio string `json:"diretorio"`
	Rclone    string `json:"rclone"`
}

// Perfil é a configuração administrativa fixa. O perfil de laboratório é a
// única forma de habilitar escrita neste recorte.
type Perfil struct {
	Versao             int           `json:"versao"`
	Nome               string        `json:"nome"`
	Modo               string        `json:"modo"`
	DestinoPerfil      string        `json:"destinoPerfil"`
	RaizControle       string        `json:"raizControle"`
	RaizCopia          string        `json:"raizCopia"`
	RaizEstagio        string        `json:"raizEstagio"`
	Trava              string        `json:"trava"`
	DiretorioPostgres  string        `json:"diretorioPostgres"`
	Schema             string        `json:"schema"`
	Banco              bancoConfig   `json:"banco"`
	DestinoRestauracao bancoConfig   `json:"destinoRestauracao"`
	GPG                gpgConfig     `json:"gpg"`
	Espelho            espelhoConfig `json:"espelho"`
}

func (p Perfil) banco() copia.Banco {
	return copia.Banco{Socket: p.Banco.Socket, Porta: p.Banco.Porta, Usuario: p.Banco.Usuario,
		Nome: p.Banco.Nome, Cluster: p.Banco.Cluster}
}

func (p Perfil) destino() copia.Banco {
	return copia.Banco{Socket: p.DestinoRestauracao.Socket, Porta: p.DestinoRestauracao.Porta,
		Usuario: p.DestinoRestauracao.Usuario, Nome: p.DestinoRestauracao.Nome, Cluster: p.DestinoRestauracao.Cluster}
}

func (p Perfil) estadoDir() string { return filepath.Join(p.RaizControle, "estado") }

// carregarPerfil lê e valida o perfil fixo. Não aceita caminho de operador.
func carregarPerfil() (Perfil, error) {
	b, err := lerPerfilProtegido()
	if err != nil {
		return Perfil{}, errPerfil
	}
	var p Perfil
	if json.Unmarshal(b, &p) != nil {
		return Perfil{}, errPerfil
	}
	if err := p.validar(); err != nil {
		return Perfil{}, err
	}
	return p, nil
}

// lerPerfilProtegido recusa symlink, arquivo comum de outro dono e modo aberto.
// A releitura pelo descritor aberto evita aceitar um caminho trocado no meio.
func lerPerfilProtegido() ([]byte, error) {
	i, err := os.Lstat(CaminhoPerfil)
	if err != nil || !i.Mode().IsRegular() || !arquivoProtegido(i) {
		return nil, errPerfil
	}
	f, err := os.OpenFile(CaminhoPerfil, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, errPerfil
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !os.SameFile(i, fi) || !fi.Mode().IsRegular() || !arquivoProtegido(fi) {
		return nil, errPerfil
	}
	b, err := io.ReadAll(io.LimitReader(f, tamanhoMaximoPerfil+1))
	if err != nil || len(b) > tamanhoMaximoPerfil {
		return nil, errPerfil
	}
	return b, nil
}

func arquivoProtegido(i os.FileInfo) bool {
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || st.Uid != uint32(os.Geteuid()) {
		return false
	}
	return i.Mode().Perm() == 0600 || i.Mode().Perm() == 0640
}

var (
	identificador = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,62}$`)
	fingerprint   = regexp.MustCompile(`^(?:[A-F0-9]{40}|[A-F0-9]{64})$`)
)

func (p Perfil) validar() error {
	if p.Versao != versaoPerfil || p.Modo != "laboratorio" || p.Nome == "" || p.DestinoPerfil == "" {
		return errPerfil
	}
	trava := filepath.Join(p.RaizCopia, ".copia.lock")
	if !caminhoAbsoluto(p.RaizControle) || !caminhoAbsoluto(p.RaizCopia) || !caminhoAbsoluto(p.RaizEstagio) ||
		!caminhoAbsoluto(p.Trava) || p.Trava != trava || !caminhoAbsoluto(p.DiretorioPostgres) ||
		!identificador.MatchString(p.Schema) || !diretorioPrivado(p.RaizControle) ||
		!diretorioPrivado(p.RaizCopia) || !diretorioPrivado(p.RaizEstagio) ||
		!diretorioPrivado(filepath.Dir(p.Trava)) || !arquivoTrava(p.Trava) ||
		!dirOuRaizPostgres(p.DiretorioPostgres) || !arquivoExecutavel(p.GPG.Binario) ||
		!diretorioPrivado(p.GPG.Chaveiro) || !fingerprint.MatchString(p.GPG.Destinatario) ||
		!diretorioPrivado(p.Espelho.Diretorio) || !arquivoExecutavel(p.Espelho.Rclone) ||
		!p.Banco.valido() || !p.DestinoRestauracao.valido() || p.Banco.Cluster == p.DestinoRestauracao.Cluster {
		return errPerfil
	}
	raizes := []string{p.RaizControle, p.RaizCopia, p.Espelho.Diretorio, p.GPG.Chaveiro}
	for i, a := range raizes {
		for _, b := range raizes[:i] {
			if sobreposto(a, b) {
				return errPerfil
			}
		}
	}
	if p.RaizEstagio == p.RaizControle || !strings.HasPrefix(p.RaizEstagio+"/", p.RaizControle+"/") {
		return errPerfil
	}
	for _, outra := range []string{p.RaizCopia, p.Espelho.Diretorio, p.GPG.Chaveiro} {
		if sobreposto(p.RaizEstagio, outra) {
			return errPerfil
		}
	}
	return nil
}

func (b bancoConfig) valido() bool {
	id, err := strconv.ParseUint(b.Cluster, 10, 64)
	return err == nil && id != 0 && strconv.FormatUint(id, 10) == b.Cluster &&
		b.Porta > 0 && b.Porta < 65536 && identificador.MatchString(b.Usuario) &&
		identificador.MatchString(b.Nome) && caminhoAbsoluto(b.Socket) && diretorioPrivado(b.Socket)
}

func caminhoAbsoluto(p string) bool {
	return filepath.IsAbs(p) && filepath.Clean(p) == p && p != "/"
}

func sobreposto(a, b string) bool {
	return strings.HasPrefix(a+"/", b+"/") || strings.HasPrefix(b+"/", a+"/")
}

func diretorioPrivado(p string) bool {
	if !caminhoAbsoluto(p) {
		return false
	}
	i, err := os.Lstat(p)
	if err != nil || !i.IsDir() || i.Mode().Perm() != 0700 {
		return false
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	return ok && st.Uid == uint32(os.Geteuid())
}

func arquivoTrava(p string) bool {
	i, err := os.Lstat(p)
	if err != nil || !i.Mode().IsRegular() || (i.Mode().Perm() != 0600 && i.Mode().Perm() != 0640) {
		return false
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	return ok && st.Uid == uint32(os.Geteuid())
}

// arquivoExecutavel exige arquivo regular sem symlink, dono atual ou root e
// diretório pai sem escrita para grupo ou outros. Isso vale para os clientes
// PostgreSQL, GPG e rclone usados como subprocessos.
func arquivoExecutavel(p string) bool {
	if !caminhoAbsoluto(p) {
		return false
	}
	i, err := os.Lstat(p)
	if err != nil || !i.Mode().IsRegular() || i.Mode().Perm()&0111 == 0 || i.Mode().Perm()&0022 != 0 {
		return false
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || (st.Uid != uint32(os.Geteuid()) && st.Uid != 0) {
		return false
	}
	pai, err := os.Lstat(filepath.Dir(p))
	if err != nil || !pai.IsDir() || pai.Mode().Perm()&0022 != 0 {
		return false
	}
	pst, ok := pai.Sys().(*syscall.Stat_t)
	return ok && (pst.Uid == uint32(os.Geteuid()) || pst.Uid == 0)
}

func dirOuRaizPostgres(p string) bool {
	if !caminhoAbsoluto(p) {
		return false
	}
	i, err := os.Lstat(p)
	if err != nil || !i.IsDir() || i.Mode().Perm()&0022 != 0 {
		return false
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	return ok && (st.Uid == uint32(os.Geteuid()) || st.Uid == 0)
}

func (p Perfil) String() string { return fmt.Sprintf("perfil %s", p.Nome) }
