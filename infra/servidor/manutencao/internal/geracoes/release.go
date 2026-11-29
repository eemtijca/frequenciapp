// Autentica releases do motor contra a política local do supervisor.
package geracoes

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
)

const (
	formatoManifesto = 1
	papelMotor       = "motor-manutencao"
	limiteBinario    = 64 << 20
	limiteManifesto  = 1024
)

// ErrRelease indica release não autenticada, incompatível ou com binário divergente.
var ErrRelease = errors.New("release recusada")

var (
	shaValido  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	alvoValido = regexp.MustCompile(`^[a-z0-9]{1,32}/[a-z0-9]{1,32}$`)
)

// Politica é definida pela entrada estável, nunca pelos metadados da release.
// O contrato deve permanecer compatível nos dois sentidos durante a troca.
type Politica struct {
	Alvo     string
	Contrato uint64
	Chave    ed25519.PublicKey
}

// Manifesto é serializado com json.Marshal, sem espaços nem quebra de linha.
// A assinatura Ed25519 abrange esses bytes exatos, inclusive papel e contrato.
type Manifesto struct {
	Formato  uint64 `json:"formato"`
	Papel    string `json:"papel"`
	Alvo     string `json:"alvo"`
	Contrato uint64 `json:"contrato"`
	Versao   uint64 `json:"versao"`
	SHA256   string `json:"sha256"`
}

// Pacote contém o manifesto, a assinatura destacada bruta e o binário.
// O chamador não deve modificar os slices durante a chamada.
type Pacote struct {
	Manifesto  []byte
	Assinatura []byte
	Binario    []byte
}

type registro struct {
	Manifesto  Manifesto `json:"manifesto"`
	Assinatura []byte    `json:"assinatura"`
}

// A volta exata pelo codificador rejeita nomes alternativos, duplicatas,
// campos desconhecidos e formas ambíguas, além de manter um só formato de escrita.
func decodificarCanonico[T any](b []byte, destino *T) bool {
	if err := json.Unmarshal(b, destino); err != nil {
		return false
	}
	canonico, err := json.Marshal(destino)
	return err == nil && bytes.Equal(canonico, b)
}

func digest(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

func (p Politica) valida() bool {
	return alvoValido.MatchString(p.Alvo) && p.Contrato != 0 && len(p.Chave) == ed25519.PublicKeySize
}

func (p Politica) compativel(m Manifesto) bool {
	return m.Formato == formatoManifesto && m.Papel == papelMotor && m.Alvo == p.Alvo &&
		m.Contrato == p.Contrato && m.Versao != 0 && shaValido.MatchString(m.SHA256)
}

func (p Politica) conferirPacote(pacote Pacote) (*registro, []byte, error) {
	var m Manifesto
	if len(pacote.Manifesto) > limiteManifesto || len(pacote.Binario) == 0 || len(pacote.Binario) > limiteBinario ||
		!ed25519.Verify(p.Chave, pacote.Manifesto, pacote.Assinatura) ||
		!decodificarCanonico(pacote.Manifesto, &m) || !p.compativel(m) {
		return nil, nil, ErrRelease
	}
	binario := bytes.Clone(pacote.Binario)
	if digest(binario) != m.SHA256 {
		return nil, nil, ErrRelease
	}
	return &registro{Manifesto: m, Assinatura: bytes.Clone(pacote.Assinatura)}, binario, nil
}

func (p Politica) autentica(r *registro) bool {
	if r == nil || !p.compativel(r.Manifesto) {
		return false
	}
	b, err := json.Marshal(r.Manifesto)
	return err == nil && ed25519.Verify(p.Chave, b, r.Assinatura)
}
