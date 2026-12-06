// Define o enquadramento do helper de prova não-root, sem dados operacionais.
package geracoes

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"path/filepath"
)

// LimiteEnvelopeProva cobre somente dois manifestos e o diretório temporário.
const LimiteEnvelopeProva = 4096

// EntradaProva é a única entrada do helper além do artefato. Nenhum caminho
// administrativo, credencial, socket ou raiz operacional atravessa a fronteira.
type EntradaProva struct {
	Ativa      *Manifesto `json:"ativa"`
	Candidata  *Manifesto `json:"candidata"`
	Temporario string     `json:"temporario"`
	Desafio    [32]byte   `json:"desafio"`
}

// LerEntradaProva consome o cabeçalho e devolve o leitor restante, que contém
// apenas os bytes do artefato. O chamador não deve confiar em campos extras.
func LerEntradaProva(r io.Reader) (EntradaProva, io.Reader, error) {
	var e EntradaProva
	if r == nil {
		return e, nil, errors.New("entrada de prova ausente")
	}
	var cabecalho [4]byte
	if _, err := io.ReadFull(r, cabecalho[:]); err != nil {
		return e, nil, err
	}
	n := binary.BigEndian.Uint32(cabecalho[:])
	if n == 0 || n > LimiteEnvelopeProva {
		return e, nil, errors.New("envelope de prova inválido")
	}
	b := make([]byte, n)
	if _, err := io.ReadFull(r, b); err != nil {
		return e, nil, err
	}
	if err := json.Unmarshal(b, &e); err != nil || e.Candidata == nil ||
		!filepath.IsAbs(e.Temporario) || filepath.Clean(e.Temporario) != e.Temporario {
		return EntradaProva{}, nil, errors.New("envelope de prova inválido")
	}
	return e, r, nil
}
