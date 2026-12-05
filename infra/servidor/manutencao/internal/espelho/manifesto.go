// Restringe o transporte aos membros e ao destino autorizado de um conjunto.
package espelho

import (
	"crypto/sha256"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/eemtijca/frequenciapp/infra/servidor/manutencao/internal/limites"
)

const (
	sufixoRecibo = ".confirmado.json"
)

var (
	padraoBase = regexp.MustCompile(`^frequenciapp-([0-9]{8}T[0-9]{6}Z)-[a-f0-9]{8}$`)
	padraoHash = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

// Manifesto é uma projeção do catálogo confiável, independente do espelho.
// O chamador autentica o recibo e seu escopo de backup e fornece o destino
// autorizado, os tamanhos e os hashes. O espelho não emite nem altera recibos.
type Manifesto struct {
	Base, Destino string
	Membros       []Membro
}

// Membro identifica o nome literal, a quantidade de bytes e o SHA-256 esperado.
type Membro struct {
	Nome, SHA256 string
	Bytes        int64
}

// DestinoValido informa se o destino tem a forma aceita pela custódia e pelo
// espelho: não vazio, no máximo 256 bytes e sem espaços nas pontas.
func (m Manifesto) DestinoValido() bool {
	return m.Destino != "" && len(m.Destino) <= 256 && strings.TrimSpace(m.Destino) == m.Destino
}

func (m Manifesto) ordenar() ([]Membro, bool) {
	base := padraoBase.FindStringSubmatch(m.Base)
	if base == nil || (len(m.Membros) != 3 && len(m.Membros) != 5) {
		return nil, false
	}
	if em, err := time.Parse("20060102T150405Z", base[1]); err != nil || em.Year() < 1 {
		return nil, false
	}
	porNome := make(map[string]Membro, len(m.Membros))
	for _, membro := range m.Membros {
		if !padraoHash.MatchString(membro.SHA256) || membro.Bytes < 1 || membro.Bytes > limites.Cifra || porNome[membro.Nome].Bytes != 0 {
			return nil, false
		}
		porNome[membro.Nome] = membro
	}
	dump := m.Base + ".dump."
	cifra := "gpg"
	if porNome[dump+"age"].Bytes != 0 {
		cifra = "age"
	}
	nomes := []string{dump + cifra}
	if len(m.Membros) == 5 {
		nomes = append(nomes, m.Base+"-ambiente.env."+cifra)
	}
	ordem := make([]Membro, 0, len(m.Membros))
	for _, nome := range nomes {
		artefato, sidecar := porNome[nome], porNome[nome+".sha256"]
		limite, ok := limites.DeNome(nome)
		if !ok || artefato.Bytes == 0 || artefato.Bytes > limite {
			return nil, false
		}
		linha := artefato.SHA256 + "  " + nome + "\n"
		if sidecar.Bytes != int64(len(linha)) || sidecar.SHA256 != fmt.Sprintf("%x", sha256.Sum256([]byte(linha))) || sidecar.Bytes > limites.Sidecar {
			return nil, false
		}
		ordem = append(ordem, artefato, sidecar)
	}
	recibo := porNome[m.Base+sufixoRecibo]
	if recibo.Bytes < 1 || recibo.Bytes > limites.Recibo {
		return nil, false
	}
	return append(ordem, recibo), true
}

// Valido informa se o manifesto satisfaz o contrato de membros e limites.
func (m Manifesto) Valido() bool {
	_, ok := m.ordenar()
	return ok
}
