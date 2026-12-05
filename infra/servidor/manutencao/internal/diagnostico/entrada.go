// Lê retratos JSON com limites e rejeita chaves duplicadas.
package diagnostico

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"
	"syscall"
	"unicode/utf8"
)

const limiteRegistro = 1 << 20
const limiteCompose = 8 << 20

var errEntrada = errors.New("entrada inválida")
var padraoHash = regexp.MustCompile(`^[a-f0-9]{64}$`)

// HashValido informa se o texto é um SHA-256 em hexadecimal.
func HashValido(s string) bool { return padraoHash.MatchString(s) }

type abrirArquivo func(string, int, os.FileMode) (*os.File, error)

func ler(abrir abrirArquivo, nome string, limite int64) ([]byte, error) {
	// O_NONBLOCK impede espera em FIFO; O_NOFOLLOW recusa link no arquivo final.
	f, err := abrir(nome, os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > limite {
		return nil, errEntrada
	}
	b, err := io.ReadAll(io.LimitReader(f, limite+1))
	if err != nil || int64(len(b)) > limite || !utf8.Valid(b) {
		return nil, errEntrada
	}
	return b, nil
}

func decodificar(b []byte) (map[string]any, error) {
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	v, err := valorJSON(d, 0)
	if err != nil {
		return nil, errEntrada
	}
	if _, err = d.Token(); err != io.EOF {
		return nil, errEntrada
	}
	m, ok := v.(map[string]any)
	if !ok {
		return nil, errEntrada
	}
	return m, nil
}

func valorJSON(d *json.Decoder, nivel int) (any, error) {
	if nivel >= 64 {
		return nil, errEntrada
	}
	t, e := d.Token()
	if e != nil {
		return nil, e
	}
	switch t {
	case json.Delim('{'):
		m := map[string]any{}
		for d.More() {
			k, e := d.Token()
			s, ok := k.(string)
			if e != nil || !ok {
				return nil, errEntrada
			}
			if _, ok = m[s]; ok {
				return nil, errEntrada
			}
			m[s], e = valorJSON(d, nivel+1)
			if e != nil {
				return nil, e
			}
		}
		fim, e := d.Token()
		if e != nil || fim != json.Delim('}') {
			return nil, errEntrada
		}
		return m, nil
	case json.Delim('['):
		a := []any{}
		for d.More() {
			v, e := valorJSON(d, nivel+1)
			if e != nil {
				return nil, e
			}
			a = append(a, v)
		}
		fim, e := d.Token()
		if e != nil || fim != json.Delim(']') {
			return nil, errEntrada
		}
		return a, nil
	case json.Delim('}'), json.Delim(']'):
		return nil, errEntrada
	default:
		return t, nil
	}
}
