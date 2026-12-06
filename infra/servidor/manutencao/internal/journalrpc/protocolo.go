// Protocolo entre o executor e o escritor restrito do journal no lançador.
package journalrpc

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
)

const Versao = 1

var ErrProtocolo = errors.New("protocolo do journal recusado")

type Pedido struct {
	Versao   int    `json:"versao"`
	Acao     string `json:"acao"`
	Operacao string `json:"operacao,omitempty"`
	Dados    []byte `json:"dados,omitempty"`
	Desafio  []byte `json:"desafio,omitempty"`
}

type Resposta struct {
	Versao     int    `json:"versao"`
	OK         bool   `json:"ok"`
	Digest     string `json:"digest,omitempty"`
	Assinatura []byte `json:"assinatura,omitempty"`
}

func Escrever(w io.Writer, v any) error {
	b, err := json.Marshal(v)
	if err != nil || len(b) == 0 || len(b) > 1<<20 {
		return ErrProtocolo
	}
	var h [4]byte
	binary.BigEndian.PutUint32(h[:], uint32(len(b)))
	if _, err := w.Write(h[:]); err != nil {
		return err
	}
	_, err = w.Write(b)
	return err
}

func Ler(r io.Reader, v any) error {
	var h [4]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return err
	}
	n := binary.BigEndian.Uint32(h[:])
	if n == 0 || n > 1<<20 {
		return ErrProtocolo
	}
	b := make([]byte, n)
	if _, err := io.ReadFull(r, b); err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}
