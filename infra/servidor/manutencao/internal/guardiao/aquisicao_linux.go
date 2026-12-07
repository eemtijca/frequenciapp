package guardiao

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

type registroAquisicao struct {
	Versao            int       `json:"versao"`
	Tipo              string    `json:"tipo"`
	Unidade           string    `json:"unidade"`
	Pino              Pino      `json:"pino"`
	Nonce             string    `json:"nonce"`
	AutorizacaoSHA256 string    `json:"autorizacaoSha256"`
	Em                time.Time `json:"em"`
}

func novoNonce() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", ErrGuardiao
	}
	return hex.EncodeToString(b[:]), nil
}

func hashTexto(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

func lerAutorizacao(caminho string) ([]byte, error) {
	f, err := os.OpenFile(caminho, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, ErrGuardiao
	}
	defer f.Close()
	i, err := f.Stat()
	st, ok := i.Sys().(*syscall.Stat_t)
	if err != nil || !ok || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || st.Nlink != 1 ||
		(st.Uid != 0 && st.Uid != uint32(os.Geteuid())) || i.Size() < 1 || i.Size() > 4096 {
		return nil, ErrGuardiao
	}
	b := make([]byte, i.Size())
	if _, err := io.ReadFull(f, b); err != nil {
		return nil, ErrGuardiao
	}
	return b, nil
}

func lerRegistroAquisicao(caminho, tipo, unidade string, pino Pino) (bool, registroAquisicao, error) {
	f, err := os.OpenFile(caminho, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if errors.Is(err, os.ErrNotExist) {
		return false, registroAquisicao{}, nil
	}
	if err != nil {
		return false, registroAquisicao{}, ErrGuardiao
	}
	defer f.Close()
	i, err := f.Stat()
	st, ok := i.Sys().(*syscall.Stat_t)
	if err != nil || !ok || !i.Mode().IsRegular() || i.Mode().Perm() != 0600 || st.Nlink != 1 ||
		(st.Uid != 0 && st.Uid != uint32(os.Geteuid())) || i.Size() < 1 || i.Size() > 4096 {
		return false, registroAquisicao{}, ErrGuardiao
	}
	b := make([]byte, i.Size())
	if _, err := io.ReadFull(f, b); err != nil {
		return false, registroAquisicao{}, ErrGuardiao
	}
	var r registroAquisicao
	if json.Unmarshal(b, &r) != nil || r.Versao != versaoGuardiao || r.Tipo != tipo ||
		r.Unidade != unidade || r.Pino != pino || len(r.Nonce) != 32 || r.Em.IsZero() {
		return false, registroAquisicao{}, ErrGuardiao
	}
	return true, r, nil
}

func lerEstadoAquisicao(sessao, preparacao, unidade string, pino Pino) (bool, bool, error) {
	s, _, err := lerRegistroAquisicao(sessao, "sessao", unidade, pino)
	if err != nil {
		return false, false, err
	}
	p, _, err := lerRegistroAquisicao(preparacao, "preparacao", unidade, pino)
	if err != nil {
		return false, false, err
	}
	return s, p, nil
}

func gravarRegistro(caminho string, r registroAquisicao) error {
	if !caminhoAbsoluto(caminho) || filepath.Dir(caminho) == "/" {
		return ErrGuardiao
	}
	b, err := json.Marshal(r)
	if err != nil {
		return ErrGuardiao
	}
	b = append(b, '\n')
	tmp := caminho + ".tmp-" + r.Nonce
	_ = os.Remove(tmp)
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return ErrGuardiao
	}
	_, err = f.Write(b)
	if err == nil {
		err = f.Chmod(0600)
	}
	if err == nil {
		err = f.Sync()
	}
	err = errors.Join(err, f.Close())
	if err == nil {
		err = os.Rename(tmp, caminho)
	}
	if err != nil {
		_ = os.Remove(tmp)
		return ErrGuardiao
	}
	return sincronizarDiretorio(filepath.Dir(caminho))
}

func sincronizarDiretorio(caminho string) error {
	d, err := os.Open(caminho)
	if err != nil {
		return ErrGuardiao
	}
	defer d.Close()
	if err := d.Sync(); err != nil {
		return ErrGuardiao
	}
	return nil
}

func (s *Servidor) estabelecerSessao() error {
	if s == nil || !s.preparacao {
		return nil
	}
	if err := gravarRegistro(s.cfg.Sessao, registroAquisicao{
		Versao: versaoGuardiao, Tipo: "sessao", Unidade: s.cfg.Unidade, Pino: s.cfg.Pino,
		Nonce: s.nonce, AutorizacaoSHA256: s.autorizacaoSHA256, Em: time.Now().UTC(),
	}); err != nil {
		return ErrGuardiao
	}
	if err := os.Remove(s.cfg.Preparacao); err != nil && !errors.Is(err, os.ErrNotExist) {
		return ErrGuardiao
	}
	// A autorização pode ser root-owned; o registro de sessão já a consumiu.
	_ = os.Remove(s.cfg.Autorizacao)
	if err := sincronizarDiretorio(filepath.Dir(s.cfg.Sessao)); err != nil {
		return ErrGuardiao
	}
	s.preparacao = false
	return nil
}
