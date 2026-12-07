// Persiste tentativas, estados local/remoto e pendências de forma atômica.
package manutencao

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/espelho"
)

const (
	versaoEstado        = 1
	tamanhoMaximoEstado = 64 << 10
)

type Estado struct {
	Versao             int                `json:"versao"`
	Perfil             string             `json:"perfil"`
	Tentativa          string             `json:"tentativa"`
	Operacao           string             `json:"operacao,omitempty"`
	Conjunto           string             `json:"conjunto,omitempty"`
	ReciboSHA256       string             `json:"reciboSha256,omitempty"`
	Formato            string             `json:"formato"`
	CapturaIniciadaEm  time.Time          `json:"capturaIniciadaEm"`
	Local              string             `json:"local"`
	Remoto             string             `json:"remoto"`
	RemotoConfirmadoEm *time.Time         `json:"remotoConfirmadoEm,omitempty"`
	Manifesto          *espelho.Manifesto `json:"manifesto,omitempty"`
	Conciliado         bool               `json:"conciliado,omitempty"`
	Efeito             string             `json:"efeito,omitempty"`
	Origem             string             `json:"origem,omitempty"`
	Destino            string             `json:"destino,omitempty"`
	DestinoBanco       string             `json:"destinoBanco,omitempty"`
	DestinoCluster     string             `json:"destinoCluster,omitempty"`
	AtualizadoEm       time.Time          `json:"atualizadoEm"`
	Erro               string             `json:"erro,omitempty"`
}

const (
	estadoAusente      = "ausente"
	estadoPendente     = "pendente"
	estadoConfirmado   = "confirmado"
	estadoIncerto      = "incerto"
	estadoConhecido    = "conhecido"
	estadoDesconhecido = "desconhecido"

	operacaoBackup      = "backup"
	operacaoRestauracao = "restauracao"

	efeitoPendente   = "pendente"
	efeitoConfirmado = "confirmado"
	efeitoIncerto    = "incerto"
	efeitoRecusado   = "recusado"
)

func operacaoDe(e Estado) string {
	if e.Operacao == "" {
		return operacaoBackup
	}
	return e.Operacao
}

// emPendencia cobre tanto uma cópia incompleta ou incerta quanto uma
// restauração que pode ter começado sem confirmação final.
func (e Estado) emPendencia() bool {
	if e.Conciliado {
		return false
	}
	switch operacaoDe(e) {
	case operacaoRestauracao:
		return e.Efeito != efeitoConfirmado && e.Efeito != efeitoRecusado
	default:
		return e.Conjunto == "" || e.Local == estadoPendente || e.Local == estadoIncerto ||
			e.Remoto == estadoPendente || e.Remoto == estadoIncerto
	}
}

func pendenciaBackup(estados []Estado) *Estado {
	for i := range estados {
		e := &estados[i]
		if operacaoDe(*e) == operacaoBackup && e.emPendencia() {
			return e
		}
	}
	return nil
}

func pendenciaRestauracao(estados []Estado, destino, banco, cluster string) *Estado {
	for i := range estados {
		e := &estados[i]
		if operacaoDe(*e) != operacaoRestauracao || !e.emPendencia() {
			continue
		}
		if e.Destino == "" || e.DestinoBanco == "" || e.DestinoCluster == "" ||
			(e.Destino == destino && e.DestinoBanco == banco && e.DestinoCluster == cluster) {
			return e
		}
	}
	return nil
}

func novaTentativa() (string, error) {
	var b [16]byte
	if _, err := io.ReadFull(rand.Reader, b[:]); err != nil {
		return "", err
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	s := hex.EncodeToString(b[:])
	return s[:8] + "-" + s[8:12] + "-" + s[12:16] + "-" + s[16:20] + "-" + s[20:], nil
}

func prepararEstadoDir(p Perfil) (string, error) {
	d := p.estadoDir()
	if err := os.MkdirAll(d, 0700); err != nil {
		return "", errConfiguracao
	}
	i, err := os.Lstat(d)
	if err != nil || !i.IsDir() || i.Mode().Perm() != 0700 {
		return "", errConfiguracao
	}
	st, ok := i.Sys().(*syscall.Stat_t)
	if !ok || st.Uid != uint32(os.Geteuid()) {
		return "", errConfiguracao
	}
	if err := sincronizarDiretorio(p.RaizControle); err != nil {
		return "", errConfiguracao
	}
	return d, nil
}

func gravarEstado(p Perfil, e Estado) error {
	d, err := prepararEstadoDir(p)
	if err != nil {
		return err
	}
	e.Versao = versaoEstado
	e.Perfil = p.Nome
	if e.Operacao == "" {
		e.Operacao = operacaoBackup
	}
	if e.Formato == "" {
		e.Formato = "go"
	}
	e.AtualizadoEm = time.Now().UTC()
	b, err := json.Marshal(e)
	if err != nil {
		return errConfiguracao
	}
	b = append(b, '\n')
	tmp, err := os.CreateTemp(d, ".estado-*")
	if err != nil {
		return errConfiguracao
	}
	nome := tmp.Name()
	defer os.Remove(nome)
	if err := tmp.Chmod(0600); err != nil {
		_ = tmp.Close()
		return errConfiguracao
	}
	if _, err := tmp.Write(b); err != nil {
		_ = tmp.Close()
		return errConfiguracao
	}
	if err := errors.Join(tmp.Sync(), tmp.Close()); err != nil {
		return errConfiguracao
	}
	final := filepath.Join(d, e.Tentativa+".json")
	if err := os.Rename(nome, final); err != nil {
		return errConfiguracao
	}
	return sincronizarDiretorio(d)
}

func sincronizarDiretorio(p string) error {
	f, err := os.Open(p)
	if err != nil {
		return err
	}
	return errors.Join(f.Sync(), f.Close())
}

func lerEstados(p Perfil) ([]Estado, string, error) {
	d := p.estadoDir()
	i, err := os.Lstat(d)
	if errors.Is(err, os.ErrNotExist) {
		return nil, estadoDesconhecido, nil
	}
	if err != nil || !i.IsDir() || i.Mode().Perm() != 0700 {
		return nil, estadoDesconhecido, errConfiguracao
	}
	entradas, err := os.ReadDir(d)
	if err != nil {
		return nil, estadoDesconhecido, errConfiguracao
	}
	var estados []Estado
	for _, entrada := range entradas {
		if entrada.IsDir() || !strings.HasSuffix(entrada.Name(), ".json") || strings.HasPrefix(entrada.Name(), ".") {
			continue
		}
		caminho := filepath.Join(d, entrada.Name())
		i, err := os.Lstat(caminho)
		if err != nil || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || !donoEstado(i) {
			return nil, estadoDesconhecido, errConfiguracao
		}
		f, err := os.OpenFile(caminho, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
		if err != nil {
			return nil, estadoDesconhecido, errConfiguracao
		}
		fi, err := f.Stat()
		if err != nil || !os.SameFile(i, fi) {
			_ = f.Close()
			return nil, estadoDesconhecido, errConfiguracao
		}
		b, err := io.ReadAll(io.LimitReader(f, tamanhoMaximoEstado+1))
		_ = f.Close()
		if err != nil || len(b) > tamanhoMaximoEstado {
			return nil, estadoDesconhecido, errConfiguracao
		}
		var e Estado
		if json.Unmarshal(b, &e) != nil || e.Versao != versaoEstado || e.Perfil != p.Nome || e.Tentativa == "" {
			return nil, estadoDesconhecido, errConfiguracao
		}
		estados = append(estados, e)
	}
	sort.Slice(estados, func(i, j int) bool {
		if estados[i].CapturaIniciadaEm.Equal(estados[j].CapturaIniciadaEm) {
			return estados[i].Tentativa > estados[j].Tentativa
		}
		return estados[i].CapturaIniciadaEm.After(estados[j].CapturaIniciadaEm)
	})
	return estados, estadoConhecido, nil
}

func ultimoConfirmado(estados []Estado, destino string) *Estado {
	var melhor *Estado
	for i := range estados {
		e := &estados[i]
		if operacaoDe(*e) != operacaoBackup {
			continue
		}
		ok := false
		switch destino {
		case "local":
			ok = e.Local == estadoConfirmado && e.Conjunto != ""
		case "remoto":
			ok = e.Remoto == estadoConfirmado && e.Conjunto != "" && e.RemotoConfirmadoEm != nil
		}
		if !ok {
			continue
		}
		if melhor == nil || e.CapturaIniciadaEm.After(melhor.CapturaIniciadaEm) ||
			(e.CapturaIniciadaEm.Equal(melhor.CapturaIniciadaEm) && e.Tentativa > melhor.Tentativa) {
			melhor = e
		}
	}
	return melhor
}

func donoEstado(i os.FileInfo) bool {
	st, ok := i.Sys().(*syscall.Stat_t)
	return ok && st.Uid == uint32(os.Geteuid()) && st.Nlink == 1
}

func buscarConjunto(estados []Estado, conjunto string) (Estado, bool) {
	for _, e := range estados {
		if operacaoDe(e) == operacaoBackup && e.Conjunto == conjunto {
			return e, true
		}
	}
	return Estado{}, false
}
